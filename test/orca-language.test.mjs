import test from 'node:test'
import assert from 'node:assert/strict'
import { intent } from '../src/orca-language.mjs'

const ref = 'ORCA-0123456789abcdef'

test('an explicit bilingual request retains its type and uses the existing planning defaults', () => {
  for (const [text,type,entry] of [
    ['factory CLI需要支持查看版本','feat','product'],
    ['工厂需要支持一键更新','feat','product'],
    ['提交需求：群内支持查看工单进度','feat','product'],
    ['请修复导出失败','bug','technical'],
    ['提交需求 type=bug entry=product 登录报错','bug','product'],
    ['提交需求 --type doc --entry technical 补充运行手册','doc','technical'],
    ['提个需求：补充文档','doc','product'],
    ['请重构解析器','refactor','technical'],
    ['Add a progress indicator','feat','product'],
    ['Please file a ticket: fix the login crash','bug','technical'],
    ['Submit a feature request: add search','feat','product'],
    ['doc: Update the README','doc','product'],
    ['Refactor the handler','refactor','technical']
  ]) assert.deepEqual(intent(text),{kind:'submit',type,entry},text)
})

test('suggestions need explicit confirmation, and confirmation and cancellation are standalone', () => {
  for (const text of ['希望可以导出','建议增加版本号','It would be nice to export'])
    assert.deepEqual(intent(text),{kind:'propose',type:'feat',entry:'product'},text)
  for (const text of ['确认提交','确认建单。','Confirm submission!','confirm'])
    assert.deepEqual(intent(text),{kind:'confirm'},text)
  for (const text of ['确认提交 ABCD1234','confirm abcd1234','Confirm submission ABcd1234!'])
    assert.deepEqual(intent(text),{kind:'confirm',code:'ABCD1234'},text)
  for (const text of ['确认提交 ABC123','confirm abcdef123','confirm xyz12345','confirm ABCD1234 then submit'])
    assert.deepEqual(intent(text),{kind:'chat'},text)
  for (const text of ['取消提交','取消','Cancel'])
    assert.deepEqual(intent(text),{kind:'cancel'},text)
})

test('status lookups keep a single exact ticket or Issue reference', () => {
  for (const text of ['查进度 '+ref,ref+' 的状态','查看工单 '+ref+' 进度','check progress of '+ref])
    assert.deepEqual(intent(text),{kind:'status',ref},text)
  for (const text of ['Issue #123','查询 Issue #123 的进度','status #123?','进度 #123','查一下 #123'])
    assert.deepEqual(intent(text),{kind:'status',ref:'#123'},text)
  assert.deepEqual(intent('查进度 DOC-101'),{kind:'status',ref:'DOC-101'})
  for (const text of ['查进度','进度怎么样了？','查进度 ../test','status #12 #13'])
    assert.deepEqual(intent(text),{kind:'status'},text)
})

test('an answer keeps its target, one-based indexes and unmodified free text', () => {
  assert.deepEqual(intent(ref),{kind:'answer',ref,answers:[]})
  assert.deepEqual(intent('回答 只支持 JSON，不要 CSV'),{kind:'answer',answers:[{value:'只支持 JSON，不要 CSV'}]})
  assert.deepEqual(intent('Answer: support UTF-8'),{kind:'answer',answers:[{value:'support UTF-8'}]})
  for (const text of [ref+' R1 Q1 选择A Q2 自由回答',ref+' 第1轮 第1题：选择A；第2题 自由回答'])
    assert.deepEqual(intent(text),{kind:'answer',ref,round:1,answers:[{index:1,value:'选择A'},{index:2,value:'自由回答'}]})
  assert.deepEqual(intent('Q3 B'),{kind:'answer',answers:[{index:3,value:'B'}]})
})

test('do not perform actions for consultations, quoted text, other roles, unsafe overrides or invalid answers', () => {
  for (const text of [
    undefined,{},'', '你好', '这个需求怎么提交？', '提交需求是什么', '提交需求后要怎么做',
    'CLI 需要支持查看版本吗？','提交需求：不要增加按钮','请勿提交需求','确认提交吗','确认提交并派工',
    '“提交需求 添加一个按钮”','> Add dark mode','@Other 提交需求 添加一个按钮','转发：提交需求 添加一个按钮',
    '请审批该工单并派单','Please assign a builder','Do not submit a request','Can you add search?',
    '提交需求','提交需求 type=research hello','提交需求 entry=technical type=feat 加按钮',
    '提交需求 type=doc type=bug test','提交需求 --entry unknown test','提交需求 --type',
    'Q1 A Q1 B','R0 Q1 A','Q0 A','Q1 A Q6 B','Q1 A Q2','回答 Q3','Q1 Q2 A',
    ref+' R1 Q1 A R2 Q2 B',ref+' R1 Q1 A ORCA-other Q2 B','Answer my question please',
    '提交需求 SF_'+'a'.repeat(32), '提交需求\u200b新增按钮','提交需求 '+'a'.repeat(8192)
  ]) assert.deepEqual(intent(text),{kind:'chat'},String(text))
})

test('reports, vetoes and questions never become requests or clarification answers', () => {
  for (const text of [
    '开发需要支持版本查看，但别建单','新增了一个用户，真好','修复完成，感谢团队','他说系统需要支持中文',
    '用户表示系统需要支持中文','新增用户功能已经完成','工厂需要支持中文，无需入队','Q1 你怎么看？',
    'Q1 他认为应该选A','Q2 暂时别作答','Q1 已经回答了','Q1 What do you suggest?',
    'The PM said the CLI needs to support versions','Add export but do not submit','Fix already completed'
  ]) assert.deepEqual(intent(text),{kind:'chat'},text)
})
