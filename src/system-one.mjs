// Compatibility entry point for existing System One clients.
import {approvalAdvice,approvalPolicy,ApprovalUnavailable} from './approval.mjs'
export {approvalPolicy,captureApprovalKeys as captureSystemOneKey} from './approval.mjs'

export async function systemOneAdvice(policy,summary) {
  const normalized = approvalPolicy({approval:policy})
  if (normalized.provider !== 'systemOne') throw Error('approval.provider 必须为 systemOne')
  try {
    return await approvalAdvice(normalized,summary)
  } catch (error) {
    if (error instanceof ApprovalUnavailable) throw Error('System One 暂不可用或响应无效')
    throw error
  }
}
