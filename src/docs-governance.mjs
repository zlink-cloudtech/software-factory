import { execFileSync } from 'node:child_process'
import { checkDocs, checkDocChanges } from './doc-check.mjs'
import { checkReferences } from './doc-references.mjs'
import { checkNotes } from './note-check.mjs'
import { checkArchive, noteHead } from './note-archive.mjs'

function changedPages(root,policy,base) {
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:16*1024*1024})
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base) ||
      git('rev-parse','--verify',base + '^{commit}').trim() !== base) throw Error('需指定完整 Git 提交 SHA')
  const paths = git('diff','--no-ext-diff','--no-renames','--name-only','-z',base,'--').split('\0').filter(p => /\.md$/i.test(p))
  return checkDocChanges(root,policy,paths,{
    readPrevious(path) {
      const entry = git('ls-tree','-z',base,'--',':(literal)' + path)
      const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry)?.[1]
      if (blob && Number(git('cat-file','-s',blob)) <= 1024*1024) return git('cat-file','blob',blob)
    }
  })
}

// Workers have already passed the immutable Git blob pairing check. They run
// this second pass inside the clean, isolated inspection or integration tree.
export function checkGovernance(root,policy,{base,paired} = {}) {
  const documents = paired ?? checkDocs(root,policy)
  const baseline = {base:base ?? noteHead(root)}
  const notes = checkNotes(root,policy,baseline)
  const archive = checkArchive(root,policy,baseline)
  const references = checkReferences(root,policy)
  const issues = [documents,notes,archive,references].flatMap(result => result.issues)
  if (!paired && base !== undefined && !issues.length) issues.push(...changedPages(root,policy,base).issues)
  return {ok:!issues.length,files:documents.files,notes:notes.files,archives:archive.files,references:references.files,issues}
}
