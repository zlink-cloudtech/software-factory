// Reviewers provide evidence, not approval. The engine decides whether
// coverage is complete and whether another repair is required.
export const reviewRequired = config => config.pipelines?.delivery?.reviewEvidence === true

function ids(body) {
  return [...new Set(String(body ?? '').match(/AC[1-9]\d*/g) ?? [])]
}

export function reviewPrompt({ticket,head}) {
  return [
    '仅返回一个 JSON 对象，不要 Markdown 或合并指令。独立核查完整工单（含补充）以及本轮返修要求。',
    '格式 {"head":"'+head+'","coverage":[{"id":"AC1","status":"verified","evidence":"具体代码位置、测试或复现证据"}],"findings":[{"severity":"high","detail":"可定位的缺陷、预期和实际"}]}。',
    '逐项核对以下标识。缺实现或实际验证失败填 missing，确需真人环境且已有实现但无法实测填 manual，并说明依据与缺口。总检查通过不能证明每项验收。此报告仅用于复核和返修，交付门禁核对独立验收记录。',
    JSON.stringify(ids(ticket.body)), '没有编号时也要核对全部需求，用 id 为 scope 的一项。发现分 high、medium、low，无缺陷时 findings 为空。'
  ].join('\n')
}

export function reviewProblems(text, head, body) {
  const invalid = ['评审证据格式不完整、提交不匹配或验收标识不全，请重新核对。']
  let row
  const fenced = typeof text === 'string' && /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text.trim())
  try { row = JSON.parse(fenced ? fenced[1] : text) } catch { return invalid }
  const present = x => typeof x==='string' && x.trim().length > 0 && x.length <= 4000
  const expected = new Set(ids(body))
  if (!expected.size) expected.add('scope')
  if (row?.head !== head || !Array.isArray(row.coverage) || !Array.isArray(row.findings) ||
      !row.coverage.every(c => expected.delete(c?.id) && present(c.evidence) &&
        ['verified','manual','missing'].includes(c.status)) || expected.size ||
      !row.findings.every(f => ['high','medium','low'].includes(f?.severity) && present(f.detail))) return invalid
  return [
    ...row.coverage.filter(c=>c.status==='missing').map(c=>c.id+' '+c.evidence),
    ...row.findings.filter(f=>f.severity!=='low').map(f=>f.severity+' '+f.detail)
  ]
}
