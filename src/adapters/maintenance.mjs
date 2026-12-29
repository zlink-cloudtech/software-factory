// A maintenance proposal can only be opened on one pre-existing source
// revision by trusted project policy. No wildcard or directory grants.
import {isDeepStrictEqual} from 'node:util'

const eligible = new Set([
  'src/worker.mjs','teams/standard.json',
  'src/pipelines.mjs','src/pull-request.mjs','src/adapters/gitlab-pr.mjs','src/repair.mjs',
  'skills/factory-spec/SKILL.md','skills/factory-spec/references/checker.md',
  'skills/factory-spec/references/clarifier.md','skills/factory-spec/references/drafter.md',
  'skills/factory-spec/references/types.md'
])

export function proposalFor(config,number) {
  const p = config.pipelines
  const m = p?.delivery?.maintenanceProposal
  if (p?.provider!=='gh' || !Number.isSafeInteger(number) || number<=0 || m?.number!==number ||
      !Number.isSafeInteger(m.issue) || m.issue<=0 || !/^[a-f0-9]{40}$/.test(m.head) ||
      typeof m.owner!=='string' || !p.operators?.includes(m.owner) ||
      p.delivery.reviewEvidence!==true || p.delivery.ownerSelfReview!==true ||
      !Array.isArray(m.paths) || !m.paths.length || !m.paths.every(file=>eligible.has(file))) return
  return m
}

function protectedPath(pattern) {
  const value = pattern.normalize('NFC').replace(/^\.\//,'').replace(/^\//,'').replace(/\/+$/,'')
  const escaped = value.split(/(\*\*\/|\*\*|\*)/).map(part=>
    part==='**/'?'(?:.*/)?':part==='**'?'.*':part==='*'?'[^/]*':
      part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('')
  return new RegExp('^'+escaped+'(?:/|$)','iu')
}

export function restrictedFiles(config,files) {
  const rules = ['.factory','.gitmodules',...(config.protectedPaths??[])].map(protectedPath)
  return files.filter(f=>rules.some(r=>r.test(f.normalize('NFC'))))
}

export function descriptionsOnly(original,proposed) {
  const copy=structuredClone(proposed)
  for (const name of ['spec','tech']) {
    const description=copy?.roles?.[name]?.description
    if (typeof description!=='string' || !description.trim() || description.length>400 ||
        /[\r\n\0]/.test(description) || typeof original?.roles?.[name]?.description!=='string') return false
    copy.roles[name].description=original.roles[name].description
  }
  return isDeepStrictEqual(original,copy)
}
