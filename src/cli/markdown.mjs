import { posix } from 'node:path'

function columns(line) {
  const row = line.trim().replaceAll('\\|','')
  if (!row.includes('|')) return
  return row.replace(/^\||\|$/g,'').split('|')
}

// Compare Markdown structure, not prose. Language choice, translation quality,
// terminology and translated anchors still require independent review.
export function structure(text, language) {
  const shape = { headings:[], blocks:[], code:[], links:[], urls:[], lists:[], tables:[] }
  let block, table, previous
  const definitions = new Map(), references = []
  const keyOf = label => label.trim().replace(/\s+/g,' ').toLowerCase()
  function link(target, kind) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) {
      shape.urls.push(kind + ':' + target)
      return
    }
    const [path] = target.split(/[?#]/,1)
    const query = target.slice(path.length).split('#',1)[0]
    const anchor = /#.+/.test(target) ? '#' : ''
    const tail = '.' + language + '.md'
    const source = path.endsWith(tail) ? path.slice(0,-tail.length) + '.md' : path
    shape.links.push(kind + ':' + (source ? posix.normalize(source) : '') + query + anchor)
  }
  for (const line of text.replaceAll('\r\n','\n').split('\n')) {
    if (block) {
      if (block.end.test(line)) block = undefined
      else block.lines.push(line)
      continue
    }
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      const [, marker, info] = fence
      block = {end:new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}\\s*$'), lines:[info.trim()]}
      table = previous = undefined
      shape.blocks.push(block.lines)
      continue
    }
    const heading = /^ {0,3}(#{1,6})(?:\s|$)/.exec(line)
    if (heading) shape.headings.push(heading[1].length)
    const prose = line.replace(/(?<![\\`])(`+)(?!`)(.+?)\1(?!`)/g, (_, ticks, raw) => {
      shape.code.push(raw)
      return 'CODE'
    })
    const item = /^\s*([-+*]|\d{1,9}[.)])(?:\s|$)/.exec(prose)
    if (item) shape.lists.push(item[1].length === 1 ? 'ul' : 'ol')
    const cells = columns(prose)
    if (!cells) table = undefined
    else if (table) table.push(cells.length)
    else if (previous && cells.every(cell => /^:?-+:?$/.test(cell.trim()))) {
      table = [previous.length,cells.length]
      shape.tables.push(table)
    }
    previous = cells

    const ref = /^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/.exec(prose)
    if (ref) {
      const address = ref[2] ?? ref[3]
      link(address,'definition')
      const key = keyOf(ref[1])
      if (!definitions.has(key)) definitions.set(key,address)
      continue
    }
    const inline = /(!?)\[[^[\]]*\]\(\s*(?:<([^>]+)>|((?:[^\s()]|\([^()]*\))+))(?:\s+"[^"]*")?\s*\)/g
    const capture = (_, image, bracketed, url) => {
      link(bracketed ?? url,image ? 'image' : 'link')
      return 'LINK'
    }
    // A linked inline image leaves a second outer link to resolve.
    const plain = prose.replace(inline,capture).replace(inline,capture)
    for (const match of plain.matchAll(/(!?)\[([^[\]]*)\](?:\[([^[\]]*)\])?/g)) {
      references.push([keyOf(match[3] || match[2]),match[1] ? 'image' : 'link'])
    }
    for (const match of plain.matchAll(/https?:\/\/[^\s<>"'，。；、！？）]+/gi)) {
      link(match[0].replace(/[.,;:!?)]+$/, ''),'url')
    }
  }
  // Definitions may follow their uses. Count each use, including shortcut and
  // collapsed references, so leaving a definition behind cannot hide a loss.
  for (const [key,kind] of references) {
    if (definitions.has(key)) link(definitions.get(key),kind)
  }
  shape.urls.sort()
  shape.code.sort()
  shape.links.sort()
  return shape
}
