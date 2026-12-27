// Fresh JSON on each call so a worker simulation can safely vary one field.
export function exampleSpec(type = 'feat') {
  const order = {
    goal: '让下单人直接提交草稿订单',
    scope: '本人名下的单笔订单',
    nonGoals: '批量处理和代他人下单',
    tasks: [{ id: 'T1', title: '提交草稿订单', acceptance: ['AC1'] }],
    acceptance: [{ id: 'AC1', expected: '订单显示已提交', verify: '提交一笔草稿订单后查看状态' }]
  }
  switch (type) {
    case 'feat': return {
      ...order,
      users: '下单人',
      motivation: '减少重复录入',
      scenarios: [{ priority: 'P1', scenario: '下单人提交已有草稿', rationale: '覆盖日常下单主路径', test: '提交草稿后核对订单状态' }],
      constraints: '仅允许提交本人订单',
      assumptions: '沿用下单人已登录的前提',
      metrics: '1 次提交即可完成下单',
      ux: { journey: '选择草稿并提交，查看状态', recovery: '失败时保留草稿，允许原单重试' },
      ui: { applicable: false, reason: '仅新增 CLI 命令' }
    }
    case 'bug': return {
      ...order,
      reproduce: '提交已有草稿后刷新列表',
      actual: '订单仍显示为草稿',
      expected: '订单显示已提交'
    }
    case 'refactor': return {
      ...order,
      goal: '统一草稿提交的重复校验',
      invariants: '提交前后订单状态与现有行为一致',
      regression: '重放成功与失败的提交用例，核对前后状态'
    }
    case 'doc': return {
      goal: '让新用户独立完成首次下单',
      scope: '说明如何提交草稿',
      nonGoals: '修改订单功能',
      tasks: [{ id: 'T1', title: '补充下单指南', acceptance: ['AC1'] }],
      acceptance: [{ id: 'AC1', expected: '指南列出提交命令和预期状态', verify: '按指南完成一次下单并核对状态' }],
      audience: '首次下单的用户',
      deliverable: 'README 中的下单指南'
    }
    default: throw Error('Unknown example type')
  }
}
