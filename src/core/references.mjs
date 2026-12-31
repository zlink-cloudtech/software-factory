const codexSkills = Object.freeze({
  id: 'official:codex-skills',
  url: 'https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills',
  discoveryMethod: 'codex-skill-discovery',
  discoveryApi: 'https://learn.chatgpt.com/docs/app-server',
  text: 'Codex documents repository skill discovery under .agents/skills and user skill discovery under $HOME/.agents/skills. The built-in installer may use a Codex-home skills directory. Treat any legacy or custom location as version-specific and require a real discovery check for the supported host.'
})
const codexProjectSkills = Object.freeze({ ...codexSkills, discoveryPath: '.agents/skills' })
const codexUserSkills = Object.freeze({ ...codexSkills, discoveryPath: '$HOME/.agents/skills' })

export function referencesFor(request) {
  const skillInstallation = /skill|技能|安装.{0,12}支持|支持.{0,12}安装|\binstall(?:ation)?\s+support\b/i
  if (!/\bcodex\b/i.test(request) || !skillInstallation.test(request)) return []
  const excludesGlobalOnly = /\bnot\s+only\b[^.!?;\n]{0,24}\bglobal\b|不(?:只|仅).{0,15}全局/i
  const globalOnly = /(?:仅|只)(?:需(?:要)?|做|支持|处理|实现|考虑)?\s*(?:Codex\s*)?全局|全局.{0,8}(?:即可|就行)|\b(?:only|just)\b[^.!?;\n]{0,24}\bglobal\b|\bglobal[- ]only\b|\bglobal\b(?:\s+(?:skill|installation|install|support)){0,3}\s+only\b/i
  return [globalOnly.test(request) && !excludesGlobalOnly.test(request) ? codexUserSkills : codexProjectSkills]
}

export function usesOutOfScopeCodexProjectPath(reference, text) {
  // The documented path is the target for new project support. Legacy
  // compatibility belongs in source notes and non-goals.
  const repositoryPath = reference.discoveryPath === codexUserSkills.discoveryPath
    ? /\.(?:codex|agents)[\\/]+skills(?=$|[^\w.-])/gi
    : /\.codex[\\/]+skills(?=$|[^\w.-])/gi
  for (const match of text.matchAll(repositoryPath)) {
    const prefix = text.slice(0, match.index)
    if (!/(?:^|[^\w.\\/$~{}-])(?:~|\$HOME|\$\{HOME\})[\\/]$/i.test(prefix)) return true
  }
  return false
}
