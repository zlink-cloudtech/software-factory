// Keep the policy independent of the operator's UI language and target platform.
function language(value) {
  if (typeof value !== 'string' || value.length > 63 ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value)) {
    throw Error('docs 语言标识无效，请使用 en、zh 或 zh-Hant 等语言标签')
  }
  return value.toLowerCase()
}

export function docPolicy(config = {}) {
  if (!Object.hasOwn(config, 'docs')) return { languages: ['en'], primary: 'en' }
  const docs = config.docs
  if (!docs || !Array.isArray(docs.languages) || !docs.languages.length ||
      !Object.hasOwn(docs, 'primary') || Object.keys(docs).some(k => !['languages', 'primary'].includes(k))) {
    throw Error('docs 必须包含非空 languages 列表和 primary 主语言')
  }
  const languages = Array.from(docs.languages, language)
  const primary = language(docs.primary)
  if (new Set(languages).size !== languages.length) throw Error('docs.languages 不可重复')
  if (!languages.includes(primary)) throw Error('docs.primary 必须在 docs.languages 中')
  return { languages, primary }
}

export function docPrompt(config) {
  const { languages, primary } = docPolicy(config)
  const translations = languages.filter(tag => tag !== primary)
  return [
    '按 factory-docs 核对文档。README、docs/ 和现行决策笔记的主语言为 ' + primary + '，主文用 X.md。',
    translations.length
      ? '先写主文，由主文同步翻译为同目录的 ' + translations.map(tag => 'X.' + tag + '.md').join('、') +
        '。核对每份译文与主文语义、标题层级、代码和链接一致，缺译或过期不得通过。'
      : '只写主语言，不新增译本。'
  ].join('')
}
