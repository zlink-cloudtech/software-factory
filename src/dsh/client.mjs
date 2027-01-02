// DSH serves this browser entry directly. React and the model catalog are
// provided by the host, so the package needs no separate frontend build.
window.__ModuleLoader__.load({
  id: '@zlink-cloudtech/software-factory-dsh',
  factory(require) {
    const { createElement: h, useState, useEffect } = require('react')
    const en = {
      summary: 'Set the model each Factory role uses in this Web profile.',
      product: 'Product manager', architect: 'Architect', build: 'Implementation', review: 'Review', repair: 'Repair',
      global: 'Global', inherit: 'Inherit', session: 'Main session', empty: 'Unset', loading: 'Loading models…',
      failure: 'Cannot load Factory settings. Check factory doctor.', retry: 'Reload',
      stale: 'These settings changed elsewhere. Reload before saving.',
      partial: 'Some models could not be loaded. Saved selections are preserved.',
      missing: 'Outside catalog', save: 'Save', saved: 'Saved for the next dispatch.', saving: 'Saving…',
      saveFailed: 'Could not save. Check permissions and try again.'
    }
    const zh = {
      summary: '为当前 Web 配置中的 Factory 岗位选择模型。',
      product: '产品经理', architect: '技术架构师', build: '实现', review: '评审', repair: '修复',
      global: '全局', inherit: '继承', session: '主会话模型', empty: '未设置', loading: '正在加载模型…',
      failure: '无法读取配置，请用 factory doctor 检查。', retry: '重新加载',
      stale: '配置已在别处修改，请重新加载后再保存。', partial: '部分模型未能加载，已保留原选择。',
      missing: '目录外', save: '保存', saved: '已保存，下次派发时生效。', saving: '正在保存…',
      saveFailed: '保存失败，请检查文件权限后重试。'
    }
    const endpoint = 'api/software-factory/models'
    const subdued = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, overflowWrap: 'anywhere' }
    const control = {
      background: 'var(--dsw-alias-bg-layer-3)', color: 'inherit', font: 'inherit', padding: '8px 12px',
      border: '1px solid var(--dsw-alias-border-l4)', borderRadius: 8, cursor: 'pointer', minWidth: 0
    }

    function ModelSettings({ t, catalog }) {
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState({})
      const [state, setState] = useState('loading')
      const [refresh, setRefresh] = useState(0)
      useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        async function load() {
          setState('loading')
          const response = await fetch(endpoint, { signal })
          if (!response.ok) throw Error()
          const settings = await response.json()
          const result = await catalog()
          if (signal.aborted) return
          setData({ ...settings, ...result })
          setDraft(settings.local.roles)
          setState('ready')
        }
        load().catch(() => { if (!signal.aborted) setState('failure') })
        return () => controller.abort()
      }, [refresh])

      async function save() {
        setState('saving')
        try {
          const response = await fetch(endpoint, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ revision: data.revision, local: { version: 1, roles: draft } })
          })
          if (!response.ok) return setState(response.status === 409 ? 'stale' : 'saveFailed')
          const saved = await response.json()
          setData({ ...data, ...saved })
          setState('saved')
        } catch { setState('saveFailed') }
      }

      const reload = h('button', { type: 'button', style: control, disabled: state === 'saving',
        onClick: () => setRefresh(refresh + 1) }, t('retry'))
      if (state === 'loading') return h('p', { role: 'status' }, t('loading'))
      if (state === 'failure') return h('div', { role: 'alert' }, h('p', null, t(state)), reload)
      const rows = data.roles.map(role => {
        const selected = draft[role]?.model ?? ''
        const shared = data.global.roles[role]?.model
        const inCatalog = data.groups.some(g => g.models.some(m => g.id + '/' + m.id === selected))
        function change(event) {
          const next = { ...draft }
          if (event.target.value) next[role] = { model: event.target.value }
          else delete next[role]
          setDraft(next)
          setState('ready')
        }
        return h('label', { key: role, style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
          gap: 14, alignItems: 'center', paddingBlock: 16, borderBottom: '1px solid var(--dsw-alias-border-l3)' } },
          h('div', null, h('strong', null, t(role)), h('div', { style: subdued }, t('global') + ' · ' + (shared ?? t('empty')))),
          h('select', { style: control, value: selected, onChange: change, 'aria-label': t(role),
            disabled: state === 'saving' || state === 'stale' },
            h('option', { value: '' }, t('inherit') + ' · ' + (shared ?? t('session'))),
            h('option', { value: '<session>' }, t('session')),
            selected && selected !== '<session>' && !inCatalog
              ? h('option', { value: selected }, t('missing') + ' · ' + selected) : null,
            data.groups.map(group => h('optgroup', { key: group.id, label: group.name },
              group.models.map(model => h('option', { key: model.id, value: group.id + '/' + model.id },
                group.id + '/' + model.id))))))
      })
      return h('section', { style: { fontSize: 14, lineHeight: 1.6 } },
        data.partial && h('p', { role: 'status' }, t('partial')), rows,
        h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBlock: 18 } },
          h('button', { type: 'button', style: { ...control, background: 'var(--dsw-alias-label-primary)',
            color: 'var(--dsw-alias-bg-layer-1)', opacity: state === 'saving' ? 0.6 : 1 },
            disabled: state === 'saving' || state === 'stale', onClick: save }, t(state === 'saving' ? 'saving' : 'save')),
          reload, ['stale', 'saved', 'saveFailed'].includes(state) && h('span', { role: 'status' }, t(state))))
    }

    function Card(props) {
      return props.view === 'summary' ? props.t('summary') : h(ModelSettings, props)
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.models'],
      apply(ctx) {
        const locale = 'settings.software-factory'
        async function catalog() {
          const result = await ctx.remote.models.catalog().catch(() => null)
          if (!result?.ok) return { groups: [], partial: true }
          // The first slash separates the provider from the model in saved settings.
          const { groups, failures } = result.value
          const visible = groups.filter(group => !group.id.includes('/'))
          return { groups: visible, partial: failures.length > 0 || visible.length !== groups.length }
        }
        ctx.effect(() => ctx.locale.register(locale, { en, zh }), 'software-factory: translations')
        ctx.effect(() => ctx.slots.inject('plugins.item', () => ctx.slots.register({
          name: 'plugins.item', id: 'software-factory', order: 12, label: () => 'Factory', locale,
          inject: () => ({ catalog })
        }, Card)), 'software-factory: models')
      }
    }
  }
})
