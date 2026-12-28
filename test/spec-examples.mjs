// Fresh JSON on each call so a worker simulation can safely vary one field.
export function exampleSpec(type = 'feat') {
  const order = {
    version: '1.0',
    goal: '让下单人直接提交草稿订单',
    scope: '本人名下的单笔订单',
    nonGoals: '批量处理和代他人下单',
    acceptance: [{ id: 'AC1', expected: '订单显示已提交', verify: '提交一笔草稿订单后查看状态' }]
  }
  switch (type) {
    case 'feat': {
      const { acceptance, ...feat } = order
      return {
        ...feat,
        stories: [{ id: 'US1', as: '下单人', want: '直接提交草稿订单', so: '减少重复录入' }],
        scenarios: [{
          id: 'SC1', title: '提交已有草稿', priority: 'P1', story: 'US1', features: ['F1'],
          given: '下单人已有草稿', when: '点击提交草稿', then: '订单显示已提交',
          acceptance: [{ id: 'AC1', expected: '订单显示已提交', verify: '提交一笔草稿订单后查看状态' }]
        }],
        features: [{ id: 'F1', title: '提交草稿订单', description: '把已有草稿转为提交状态' }],
        rules: '仅本人名下的草稿可以提交',
        constraints: '提交在 2 秒内完成',
        journey: [{ id: 'AC2', expected: '从草稿列表提交后状态变为已提交', verify: '按入口到完成的路径提交一次草稿' }],
        ui: { applicable: false, reason: '仅新增 CLI 命令' }
      }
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
      ...order,
      goal: '让新用户独立完成首次下单',
      scope: '说明如何提交草稿',
      nonGoals: '修改订单功能',
      audience: '首次下单的用户',
      information: '如何提交草稿并核对订单状态'
    }
    case 'research': return {
      version: '1.0',
      goal: '确认草稿提交能否离线完成',
      scope: '草稿提交链路',
      nonGoals: '改造订单存储',
      question: '草稿提交能否在无网络时完成',
      hypothesis: '可以离线完成；或者必须联网校验库存',
      budget: '2 周时间上限',
      stop: '证据表明必须联网校验库存时停止'
    }
    default: throw Error('Unknown example type')
  }
}

// A multi-scenario feat with one feature reused by two scenarios.
export function multiScenarioSpec() {
  const spec = exampleSpec('feat')
  spec.stories.push({ id: 'US2', as: '审核人', want: '查看提交结果', so: '及时处理异常订单' })
  spec.features.push({ id: 'F2', title: '提交结果通知', description: '把提交结果通知给审核人' })
  spec.scenarios = [
    spec.scenarios[0],
    {
      id: 'SC2', title: '审核人查看提交结果', priority: 'P2', story: 'US2', features: ['F1', 'F2'],
      given: '订单已完成提交', when: '审核人打开订单', then: '看到提交状态与通知',
      acceptance: [{ id: 'AC3', expected: '审核人看到已提交的订单状态', verify: '提交后由审核人打开订单核对' }]
    }
  ]
  return spec
}

// A simple single-scenario need: optional sections are omitted entirely.
export function simpleSpec() {
  const spec = exampleSpec('feat')
  delete spec.rules
  delete spec.constraints
  delete spec.journey
  return spec
}
