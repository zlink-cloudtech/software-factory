// Static Orca sidebar panel. No host calls, no network, no clipboard.
const ROLE_LABELS = {
  coordinator: '协调',
  spec: '产品规划',
  tech: '技术规划',
  build: '实现',
  review: '评审',
  repair: '修复',
  approve: '证据整理（手动）'
};

const STAGES = {
  spec:'起草需求',clarify:'逐轮澄清','needs-clarification':'等待答复','spec-check':'独立规格检查','spec-fix':'修订规格','spec-gate':'规格门禁',issue:'登记 Issue',
  queued: '等待依赖', start: '准备工作区', check: '候选版本检查',
  policy: '机器策略', 'needs-human': '等待人审', 'merge-queued': '排队合并', rejected: '拒绝或关闭',
  integrate: '串行集成', 'integration-check': '集成检查', 'fast-forward': '快进基线',
  'pr-ready': '待创建 PR', 'pr-open': '已创建 PR',
  merged: '已合入', held: '人工处理', failed: '执行失败', retro: '复盘'
}

const TEAM_LABELS = {
  standard: '标准团队'
};

const COMMANDS = ['factory status', 'factory run --watch', 'factory web'];

const PANEL_CSS = `
:root{color-scheme:light dark;--fg:var(--orca-foreground,light-dark(#1f2328,#e6e8ec));--bg:var(--orca-background,light-dark(#ffffff,#14171c))}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{padding:12px;font:12.5px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;color:var(--fg);background:var(--bg);-webkit-font-smoothing:antialiased}
.wrap{display:grid;gap:10px;min-width:0}
header{display:grid;gap:6px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--fg) 14%,transparent);border-radius:10px;background:color-mix(in srgb,var(--fg) 4%,var(--bg))}
header h1{margin:0;font-size:14px;font-weight:650;letter-spacing:.2px;display:flex;align-items:center;gap:6px}
header h1::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--orca-accent,#3b82f6);box-shadow:0 0 0 3px color-mix(in srgb,var(--orca-accent,#3b82f6) 22%,transparent)}
.meta{margin:0;display:flex;flex-wrap:wrap;gap:6px;align-items:center;color:color-mix(in srgb,var(--fg) 68%,transparent);font-size:12px}
.tag{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;border:1px solid color-mix(in srgb,var(--fg) 18%,transparent);font-weight:550;color:var(--fg)}
section{min-width:0}
h2{margin:0 0 6px;font-size:11.5px;font-weight:650;letter-spacing:.6px;color:color-mix(in srgb,var(--fg) 62%,transparent)}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.item{min-width:0;padding:7px 9px;border-radius:8px;border:1px solid color-mix(in srgb,var(--fg) 12%,transparent);background:color-mix(in srgb,var(--fg) 3%,var(--bg))}
.item .k{display:block;font-size:11px;color:color-mix(in srgb,var(--fg) 58%,transparent)}
.item .v{display:block;font-weight:600;overflow-wrap:anywhere}
.item.coord{border-color:color-mix(in srgb,var(--orca-accent,#3b82f6) 58%,transparent)}
.steps{display:grid;gap:6px}
details{border:1px solid color-mix(in srgb,var(--fg) 12%,transparent);border-radius:8px;background:color-mix(in srgb,var(--fg) 2%,var(--bg));overflow:hidden}
summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:7px;padding:7px 9px;min-width:0}
summary::-webkit-details-marker{display:none}
summary::before{content:"";flex:none;width:0;height:0;border-left:5px solid currentColor;border-top:4px solid transparent;border-bottom:4px solid transparent;opacity:.55;transition:transform .12s ease}
details[open] summary::before{transform:rotate(90deg)}
summary:focus-visible{outline:2px solid var(--orca-accent,#3b82f6);outline-offset:-2px}
.num{flex:none;display:grid;place-items:center;min-width:19px;height:19px;padding:0 4px;border-radius:5px;font-size:11px;font-weight:650;background:color-mix(in srgb,var(--orca-accent,#3b82f6) 16%,transparent);color:var(--fg)}
.role{font-weight:600;white-space:nowrap}
.name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:color-mix(in srgb,var(--fg) 64%,transparent);font-size:12px}
.body{padding:2px 10px 10px;display:grid;gap:7px;border-top:1px dashed color-mix(in srgb,var(--fg) 14%,transparent)}
.field{display:grid;gap:2px}
.field .k{font-size:11px;font-weight:600;color:color-mix(in srgb,var(--fg) 56%,transparent)}
.field .v{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
.cmds{display:grid;gap:5px}
code{display:block;padding:6px 9px;border-radius:7px;font:12px/1.45 ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;color:var(--fg);background:color-mix(in srgb,var(--fg) 7%,var(--bg));border:1px solid color-mix(in srgb,var(--fg) 10%,transparent);user-select:all;-webkit-user-select:all;white-space:pre-wrap;overflow-wrap:anywhere}
.empty{margin:0;padding:8px 9px;border-radius:8px;border:1px dashed color-mix(in srgb,var(--fg) 20%,transparent);color:color-mix(in srgb,var(--fg) 58%,transparent)}

@media (max-width:260px){.grid{grid-template-columns:minmax(0,1fr)}}
`;



function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function asText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join('、');
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

function roleLabel(role) {
  const key = String(role ?? '').trim();
  return ROLE_LABELS[key] || key || '未命名岗位';
}

/**
 * Render the Orca sidebar panel as a complete HTML document string.
 * @param {{team?: string, bots?: Record<string, string>, stages?: Array<{id?: string, role?: string, output?: unknown, next?: unknown}>}} workflow
 */
export function renderPanel(workflow) {
  const data = workflow && typeof workflow === 'object' ? workflow : {};
  const teamId = asText(data.team).trim() || 'standard';
  const teamName = TEAM_LABELS[teamId] || teamId;
  const bots = data.bots && typeof data.bots === 'object' && !Array.isArray(data.bots) ? data.bots : {};
  const stages = Array.isArray(data.stages) ? data.stages : [];

  const botEntries = Object.entries(bots);
  const coordinator = botEntries.find(([key]) => key === 'coordinator');
  const workers = botEntries.filter(([key]) => key !== 'coordinator');

  const roleCard = (key, name, extraClass = '') => `
        <div class="item${extraClass ? ' ' + extraClass : ''}">
          <span class="k">${escapeHtml(roleLabel(key))}</span>
          <span class="v">${escapeHtml(asText(name) || '未配置')}</span>
        </div>`;

  const roleHtml = coordinator
    ? roleCard(coordinator[0], coordinator[1], 'coord')
    : '';
  const workerHtml = workers.map(([key, name]) => roleCard(key, name)).join('');
  const roleBody = roleHtml || workerHtml
    ? `<div class="grid">${roleHtml}${workerHtml}</div>`
    : '<p class="empty">未配置岗位。</p>';

  const stagesHtml = stages.length
    ? `<div class="steps">${stages.map((stage, index) => {
      const s = stage && typeof stage === 'object' ? stage : {};
      const label = STAGES[s.id] || (s.role ? roleLabel(s.role) : '引擎');
      const botName = s.role === 'spec' ? [bots.spec, bots.tech].filter(Boolean).join(' / ') : asText(bots[s.role]);
      const title = s.id !== undefined && asText(s.id) ? asText(s.id) : label;
      const output = asText(s.output).trim();
      const next = asText(s.next).trim();
      return `
      <details>
        <summary title="${escapeHtml(title + ' · ' + label)}">
          <span class="num">${index + 1}</span>
          <span class="role">${escapeHtml(label)}</span>
          <span class="name">${escapeHtml(botName || title)}</span>
        </summary>
        <div class="body">
          <div class="field"><span class="k">产出</span><p class="v">${escapeHtml(output || '未提供')}</p></div>
          <div class="field"><span class="k">下一步</span><p class="v">${escapeHtml(next || '流程结束')}</p></div>
        </div>
      </details>`;
    }).join('')}</div>`
    : '<p class="empty">未配置步骤。</p>';

  const commandsHtml = COMMANDS.map(cmd => `<code>${escapeHtml(cmd)}</code>`).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>软件工厂</title>
<style>${PANEL_CSS}</style>
</head>
<body>
<main class="wrap">
  <header>
    <h1>软件工厂</h1>
    <p class="meta">团队 <span class="tag">${escapeHtml(teamName)}</span><span>${stages.length} 个步骤</span></p>
  </header>
  <section aria-label="岗位">
    <h2>团队岗位</h2>
    ${roleBody}
  </section>
  <section aria-label="流程步骤">
    <h2>流程步骤</h2>
    ${stagesHtml}
  </section>
  <section aria-label="常用命令">
    <h2>常用命令</h2>
    <div class="cmds">${commandsHtml}</div>
  </section>
</main>

</body>
</html>`;
}
