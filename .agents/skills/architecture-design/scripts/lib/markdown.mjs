import { enumerate, escapeRegex, fold } from "./findings.mjs";

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LIST_ITEM = /^( *)(?:[-+*]|[0-9]{1,9}[.)]) +\S/;
const QUOTE = /^(?: {0,3}>[ \t]?)+/;
const CODE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
const RAW_HTML = /^ {0,3}<(a|article|aside|div|figure|main|section|table)(?:[ \t]+[\w:-]+\s*=[^<>]*)?>\s*$/i;
const THUMBNAIL = /<a\b[^>]*>.*?<img\b[^>]*>.*?<\/a\s*>/i;
const PARAGRAPH_BOUNDARY = /^ {0,3}(?:#{1,6}[ \t]|[|>]|(?:[-*+]|[0-9]+[.)])[ \t]+|`{3,}|~{3,}|([-*_])(?:[ \t]*\1){2,}[ \t]*$|[-=]+\s*$|\[[^\]]+\]:)/;
const SETEXT = /^ {0,3}(?:=+|-+)\s*$/;
const ATX = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?\s*$/;
export const UNSUPPORTED_BLOCK = "\0raw-html-block\0";
const masked = (text, content = text, scope = null) => ({ text, content, scope });
export const lineText = line => typeof line === "string" ? line : line.text;
export const lineContent = line => typeof line === "string" ? line : line.content;
export const lineScope = line => typeof line === "string" ? null : line.scope;
export const maskInlineCode = text => text.replace(CODE, value => " ".repeat(value.length));
function expandTabs(text) {
  if (!text.includes("\t")) return text;
  let result = "";
  for (const char of text) result += char === "\t" ? " ".repeat(4 - result.length % 4) : char;
  return result;
}
function maskComments(line, inComment) {
  const visible = maskInlineCode(line);
  let start = inComment ? 0 : visible.indexOf("<!--");
  while (start !== -1) {
    let end = line.indexOf("-->", inComment ? start : start + 4);
    if (end === -1) return [line.slice(0, start), true];
    end += 3;
    line = line.slice(0, start) + " ".repeat(end - start) + line.slice(end);
    inComment = false;
    start = visible.indexOf("<!--", end);
  }
  return [line, false];
}
const paragraphLine = line => Boolean(line.trim()) && !line.includes(UNSUPPORTED_BLOCK) && !PARAGRAPH_BOUNDARY.test(line);
function* maskBlocks(lines, start, warn) {
  let fence = null, fenceDepth = 0, fenceIndent = 0, inComment = false, rawHTML = null;
  const items = [];
  let quoteDepth = 0, paragraph = false, indentedCode = false;
  for (let index = start; index < lines.length; index++) {
    const number = index + 1;
    let line = lines[index];
    if (rawHTML) {
      if (new RegExp(`</${rawHTML}\\s*>`, "i").test(line)) rawHTML = null;
      yield [number, ""];
      continue;
    }
    const quote = QUOTE.exec(line)?.[0] ?? "";
    const depth = quote.split(">").length - 1;
    if (depth !== quoteDepth) {
      items.length = 0;
      paragraph = indentedCode = false;
      quoteDepth = depth;
    }
    const expanded = expandTabs(line.slice(quote.length));
    const indent = expanded.match(/^ */)[0].length;
    if (fence && (depth < fenceDepth || (expanded.trim() && indent < fenceIndent))) fence = null;
    if (expanded.trim() && !fence && !inComment) {
      while (items.length && indent < items.at(-1)[0]) items.pop();
    }
    let container = fence ? fenceIndent : (items.at(-1)?.[0] ?? 0);
    const item = !fence && !inComment && indent - container < 4 ? LIST_ITEM.exec(expanded) : null;
    if (item) {
      container = item[0].length - 1;
      items.push([container, number]);
    }
    const scope = depth || items.length ? `${depth}:${items.map(([, id]) => id).join(",")}` : null;
    let content = expanded.slice(container);
    const match = FENCE.exec(content);
    if (fence) {
      if (depth === fenceDepth && match && match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = null;
      yield [number, masked("", "", scope)];
    } else if (depth > 1 && !inComment) {
      warn(number, "Nested blockquote skipped; review it manually.");
      yield [number, masked(UNSUPPORTED_BLOCK, UNSUPPORTED_BLOCK, scope)];
    } else if (match && !inComment) {
      fence = match[1];
      fenceDepth = depth;
      fenceIndent = container;
      paragraph = indentedCode = false;
      yield [number, masked(fence, fence, scope)];
    } else if (indent - container >= 4 && (indentedCode || !paragraph) && !inComment) {
      indentedCode = true;
      paragraph = false;
      yield [number, masked(line.trim() ? "`code`" : "", "", scope)];
    } else {
      indentedCode = indentedCode && !expanded.trim();
      [line, inComment] = maskComments(line, inComment);
      content = expandTabs(line.slice(quote.length)).slice(container);
      const block = RAW_HTML.exec(content);
      if (THUMBNAIL.test(maskInlineCode(content)) || block) {
        if (block) rawHTML = block[1];
        warn(number, block ? "Raw HTML block skipped; review its content manually." : "Raw HTML thumbnail skipped; review its destinations manually.");
        yield [number, masked(UNSUPPORTED_BLOCK, UNSUPPORTED_BLOCK, scope)];
        paragraph = false;
        continue;
      }
      if (/^\s*\[\^[^\]]+\]:/.test(content)) {
        warn(number, "Footnote definition skipped; review it manually.");
        yield [number, masked("", "", scope)];
        continue;
      }
      paragraph = paragraphLine(content);
      yield [number, masked(line, content, scope)];
    }
  }
}

const continuation = (line, scope) => lineScope(line) === scope && paragraphLine(lineContent(line));
const brackets = text => [...text.matchAll(/\\.|[\[\]]/g)].filter(match => match[0] === "[" || match[0] === "]");
function multilineOpening(text) {
  const visible = maskInlineCode(text);
  const ticks = /(?<![\\`])`+/.exec(visible);
  if (ticks) return ["code", ticks.index, ticks[0]];
  const stack = [];
  let lastOpen;
  for (const token of brackets(visible)) {
    if (token[0] === "[") stack.push(token.index);
    else if (stack.length) lastOpen = stack.pop();
  }
  if (/(?<!\\)\]\([^)]*$/.test(visible) && lastOpen !== undefined) return ["destination", lastOpen, ")"];
  return stack.length ? ["label", stack[0], "]"] : null;
}
function multilineClosing(kind, delimiter, content) {
  if (kind === "code") return new RegExp("(?<![\\\\`])" + escapeRegex(delimiter) + "(?!`)").exec(content);
  if (kind === "destination") return /(?<!\\)[)\[]/.exec(content);
  return brackets(content)[0];
}
function unsupportedInline(line) {
  const text = maskInlineCode(line);
  for (const tag of text.matchAll(HTML_TAG)) {
    if ([...tag[0].matchAll(/(["'])(.*?)\1/g)].some(([, , value]) => /(?:href|src)\s*=|\[[^\]]+\]\(/i.test(value))) {
      return "Link syntax inside an HTML attribute was skipped.";
    }
  }
  if (/\]\((?!<)[^\s<>]*\([^\s<>]*\(/.test(text)) return "Use angle brackets or percent encoding for link destinations with nested parentheses.";
  if (REFERENCE_DEF.exec(line.trim())?.[1].includes("`")) return "Reference definitions with code in the label were skipped; use plain text labels.";
  return null;
}
export function markdownLines(lines, start = 0, warn = () => {}) {
  const body = Array.from(maskBlocks(lines, start, warn));
  for (let index = 0; index < body.length; index++) {
    const [number, line] = body[index];
    const unsupported = unsupportedInline(lineContent(line));
    if (!unsupported) continue;
    warn(number, unsupported);
    body[index][1] = masked(UNSUPPORTED_BLOCK, UNSUPPORTED_BLOCK, lineScope(line));
  }
  for (let index = 2; index < body.length; index++) {
    const [, line] = body[index];
    if (!SETEXT.test(lineContent(line))) continue;
    let first = index;
    while (first > 0 && continuation(body[first - 1][1], lineScope(line))) first--;
    if (index - first <= 1) continue;
    warn(body[first][0], "Multiline Setext heading skipped; keep the title on one line.");
    body[first][1] = masked(UNSUPPORTED_BLOCK, UNSUPPORTED_BLOCK, lineScope(line));
    for (let offset = first + 1; offset <= index; offset++) body[offset][1] = "";
  }
  for (let index = 0; index + 1 < body.length; index++) {
    const [number, line] = body[index];
    const scope = lineScope(line), text = lineContent(line);
    const opening = paragraphLine(text) ? multilineOpening(text) : null;
    if (!opening) continue;
    const [kind, offset, delimiter] = opening;
    for (let end = index + 1; end < body.length; end++) {
      const [, closing] = body[end];
      if (!continuation(closing, scope)) break;
      const content = lineContent(closing);
      const close = multilineClosing(kind, delimiter, content);
      if (!close) continue;
      if (close[0] !== delimiter) break;
      warn(number, "Multiline inline syntax skipped; keep links, images and code spans on one line.");
      const prefix = text.slice(0, offset) + UNSUPPORTED_BLOCK;
      body[index][1] = masked(prefix, prefix, scope);
      for (let inner = index + 1; inner < end; inner++) body[inner][1] = "";
      const suffix = content.slice(close.index + close[0].length);
      body[end][1] = masked(suffix, suffix, scope);
      index = end - 1;
      break;
    }
  }
  return body;
}

export function headings(body, { containers = false } = {}) {
  const result = [];
  let previous;
  for (const [number, line] of body) {
    const scope = lineScope(line), text = lineContent(line);
    if (containers || scope === null) {
      const match = ATX.exec(text);
      if (match) result.push([number, match[1].length, match[2].trim()]);
      else if (previous && previous[0] === number - 1 && previous[1] === scope && SETEXT.test(text) && paragraphLine(previous[2])) {
        result.push([previous[0], text.trimStart().startsWith("=") ? 1 : 2, previous[2].trim()]);
      }
    }
    previous = [number, scope, text];
  }
  return result;
}

const HTML_BOOLEAN = String.raw`(?:allowfullscreen|autofocus|autoplay|checked|controls|disabled|hidden|loop|multiple|muted|open|readonly|required|reversed|selected)(?=[ \t/>])`;
const ATTR_VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'\x60=<>]+)`;
const HTML_ATTR = `(?:[ \t]+(?:[A-Za-z_:][\\w:.-]*[ \t]*=[ \t]*${ATTR_VALUE}|${HTML_BOOLEAN}))+`;
const TAGS = "a|abbr|b|big|blockquote|br|caption|center|cite|code|col|colgroup|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|font|h[1-6]|hr|i|img|input|ins|kbd|li|mark|ol|p|picture|pre|q|s|samp|small|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|tt|u|ul|var|wbr";
export const HTML_TAG = new RegExp(`</?(?:${TAGS})(?:${HTML_ATTR})?[ \t]*/?>|<source(?:${HTML_ATTR}[ \t]*/?|[ \t]*/)>`, "gi");
const HTML_LINK = /<(a|img)\b[^<>]*?\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const DEST = String.raw`<([^>\n]*)>|((?:\\.|[^\s()<>]|\((?:\\.|[^\s()<>])*\))+?)`;
const LINK_TITLE = String.raw`[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))`;
const INLINE_TARGET = new RegExp(String.raw`^\(\s*(?:${DEST})?(?:${LINK_TITLE})?\s*\)`);
export const DEF_TARGET = new RegExp(String.raw`^(?:${DEST})(?:${LINK_TITLE})?\s*$`);
export const REFERENCE_DEF = /^ {0,3}\[((?:\\.|[^\[\]\\])+)\]:[ \t]*(.*)$/;
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "\x27", nbsp: "\xa0", mdash: "—", ndash: "–", laquo: "«", raquo: "»", copy: "©", rarr: "→", larr: "←" };
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (original, value) => {
    if (!value.startsWith("#")) return entities[value] ?? entities[value.toLowerCase()] ?? original;
    const code = /^#x/i.test(value) ? parseInt(value.slice(2), 16) : Number(value.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "�";
  });
}
const unescapeDestination = text => decodeEntities(text.replace(/\\([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])/g, "$1"));
const referenceKey = label => fold(unescapeDestination(label)).trim().replace(/\s+/g, " ");
function bracketEnd(text, start) {
  let depth = 1;
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === "\\") index++;
    else if (text[index] === "[") depth++;
    else if (text[index] === "]" && --depth === 0) return index;
  }
  return -1;
}
export function* linkTokens(text, definitions) {
  for (let start = 0; start < text.length;) {
    if (text[start] === "\\") { start += 2; continue; }
    const image = text.startsWith("![", start);
    const opening = start + Number(image);
    if (text[opening] !== "[") { start++; continue; }
    const close = bracketEnd(text, opening);
    if (close === -1) { start = opening + 1; continue; }
    const label = text.slice(opening + 1, close);
    let end = close + 1, target;
    const inline = INLINE_TARGET.exec(text.slice(end));
    const last = text[end] === "[" ? bracketEnd(text, end) : -1;
    if (inline) {
      target = inline[1] ?? inline[2] ?? "";
      end += inline[0].length;
    } else if (last !== -1) {
      target = definitions ? definitions.get(referenceKey(text.slice(end + 1, last) || label)) : "";
      end = last + 1;
    } else {
      target = definitions?.get(referenceKey(label));
    }
    if (target === undefined) { start = opening + 1; continue; }
    yield [start, end, image, label, target];
    start = end;
  }
}
export function referenceDefinitions(body) {
  const definitions = new Map(), uses = [];
  const lines = body.map(([number, line]) => [number, lineScope(line), lineContent(line)]);
  let inParagraph = false, previous = null;
  for (let index = 0; index < lines.length; index++) {
    const [number, scope, content] = lines[index];
    if (!previous || previous[0] !== number - 1 || (scope !== null && previous[1] !== scope)) inParagraph = false;
    previous = [number, scope];
    const text = maskInlineCode(content), definition = REFERENCE_DEF.exec(text);
    if (definition && !inParagraph) {
      const raw = definition[2].trim();
      let target = raw ? DEF_TARGET.exec(raw) : null;
      const following = lines[index + 1];
      if (!raw && following?.[0] === number + 1 && following[1] === scope) {
        const next = maskInlineCode(following[2]);
        if (next && !/^[#\[>]/.test(next)) {
          target = DEF_TARGET.exec(next.trim());
          if (target) { index++; previous = [number + 1, scope]; }
        }
      }
      if (target) {
        const label = referenceKey(definition[1]);
        if (!definitions.has(label)) definitions.set(label, target[1] ?? target[2]);
        continue;
      }
    }
    uses.push([number, text]);
    inParagraph = Boolean(definition) || paragraphLine(content);
  }
  return { definitions, uses };
}
export function* markdownReferences(body, { withLabels = false } = {}) {
  const {definitions, uses} = referenceDefinitions(body);
  for (const [number, text] of uses) {
    const targets = [];
    for (const [start, , image, label, raw] of linkTokens(text, definitions)) {
      const target = unescapeDestination(raw);
      const inner = [...linkTokens(label, definitions)].filter(([, , img]) => img).map(token => unescapeDestination(token[4]));
      targets.push(...inner.map(value => [start, "image", value, ""]));
      if (!inner.includes(target)) targets.push([start, image ? "image" : "link", target, label]);
    }
    for (const match of text.matchAll(HTML_LINK)) {
      const raw = match[2] ?? match[3] ?? match[4];
      const kind = fold(match[1]) === "img" ? "image" : "link";
      let label = "";
      if (kind === "link") {
        const end = text.indexOf(">", match.index + match[0].length);
        const tail = end === -1 ? "" : text.slice(end + 1);
        const close = /<\/a\s*>/i.exec(tail);
        if (close) label = tail.slice(0, close.index);
      }
      targets.push([match.index, kind, unescapeDestination(raw), label]);
    }
    targets.sort((a, b) => a[0] - b[0]);
    for (const [, kind, target, label] of targets) yield withLabels ? [number, kind, target, label] : [number, kind, target];
  }
}
const EMPHASIS = [/(?<![\\*])(\*{1,3})(?![\s*])(.+?)(?<![\\\s])\1(?!\*)/g, /(?<![\w\\])(_{1,3})(?![\s_])(.+?)(?<![\\\s])\1(?!\w)/g];
export function visibleText(text, { collapseSpaces = true, definitions } = {}) {
  const code = [];
  text = text.replace(CODE, (_, delim, value) => `\0${code.push(value) - 1}\0`);
  for (const [start, end, , label] of [...linkTokens(text, definitions)].reverse()) text = text.slice(0, start) + label + text.slice(end);
  text = text.replace(HTML_TAG, "");
  let previous;
  do {
    previous = text;
    for (const pattern of EMPHASIS) text = text.replace(pattern, "$2");
  } while (text !== previous);
  text = unescapeDestination(text);
  if (code.length) text = text.replace(/\0([0-9]+)\0/g, (_, index) => code[Number(index)] ?? "");
  return collapseSpaces ? text.trim().replace(/\s+/g, " ") : text.trim();
}
export function slug(title, definitions) {
  return visibleText(title, { collapseSpaces: false, definitions }).toLowerCase().replace(/[^ \p{L}\p{M}\p{N}_-]/gu, "").replaceAll(" ", "-");
}
export function tableCells(line) {
  line = lineContent(line).trim();
  if (!line.includes("|")) return [];
  if (line.startsWith("|")) line = line.slice(1);
  if (line.endsWith("|") && !line.endsWith("\\|")) line = line.slice(0, -1);
  return line.split(/(?<!\\)\|/).map(value => value.trim());
}
export function* matchingTables(lines, columns, definitions) {
  const required = columns.map(value => fold(visibleText(value)));
  const render = cell => visibleText(cell, { definitions });
  for (let index = 0; index + 1 < lines.length; index++) {
    const scope = lineScope(lines[index]);
    if (lineScope(lines[index + 1]) !== scope) continue;
    const cells = tableCells(lines[index]).map(render).map(fold);
    const separators = tableCells(lines[index + 1]);
    if (!required.every(column => cells.includes(column)) || cells.length !== separators.length || !separators.every(cell => /^:?-+:?$/.test(cell))) continue;
    const rows = [];
    for (let offset = index + 2; offset < lines.length; offset++) {
      const values = tableCells(lines[offset]);
      if (!values.length || lineScope(lines[offset]) !== scope) break;
      rows.push([offset, cells.map((_, col) => render(values[col] ?? ""))]);
    }
    yield [cells, rows];
  }
}
export function namedRows([headers, rows], nameColumn) {
  const column = headers.indexOf(fold(visibleText(nameColumn)));
  return rows.filter(([, cells]) => cells[column]).length;
}
export const containsUnsupported = lines => lines.some(line => lineText(line).includes(UNSUPPORTED_BLOCK));
