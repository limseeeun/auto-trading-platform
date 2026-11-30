// 위험 고지 체크 상태 판정 (순수 함수 — riskConsent.test.js)
//   체크 상태는 { [항목 id]: true|false } 객체
import { LIVE_CONFIRM_LABEL, LIVE_MOCK_NOTICE, LIVE_REAL_NOTICE, SIGNUP_NOTICE } from './riskNotice.js'

export const RISK_NOTICES = {
  signup: SIGNUP_NOTICE,
  'live-mock': LIVE_MOCK_NOTICE,
  'live-real': LIVE_REAL_NOTICE,
}

export const noticeOf = (variant) => RISK_NOTICES[variant] ?? SIGNUP_NOTICE

export const consentIds = (variant) => noticeOf(variant).items.map((it) => it.id)

// 아무것도 체크하지 않은 상태
export const emptyConsent = (variant) => Object.fromEntries(consentIds(variant).map((id) => [id, false]))

// 항목 하나 체크/해제 (모르는 id는 무시)
export function toggleConsent(state, variant, id, checked) {
  if (!consentIds(variant).includes(id)) return state
  return { ...emptyConsent(variant), ...state, [id]: !!checked }
}

// '전체 동의' 체크/해제 → 모든 항목을 같은 값으로
export const toggleAllConsent = (variant, checked) =>
  Object.fromEntries(consentIds(variant).map((id) => [id, !!checked]))

export const checkedCount = (state, variant) => consentIds(variant).filter((id) => state?.[id] === true).length

export const allConsented = (state, variant) => checkedCount(state, variant) === consentIds(variant).length

// '전체 동의' 체크박스 모양: 'all' | 'some'(일부만, 가운데 줄) | 'none'
export function consentSummary(state, variant) {
  const n = checkedCount(state, variant)
  if (n === 0) return 'none'
  return n === consentIds(variant).length ? 'all' : 'some'
}

// 가입 버튼이 잠긴 이유 (모두 체크했으면 null)
export function consentMissingText(state, variant) {
  const left = consentIds(variant).length - checkedCount(state, variant)
  if (left <= 0) return null
  return `필수 동의 항목 ${left}개를 더 체크해야 가입할 수 있어요`
}

// 실거래 설정의 서버(env) → 고지 종류·확인 버튼 문구
export const liveNoticeVariant = (env) => (env === 'real' ? 'live-real' : 'live-mock')
export const liveConfirmLabel = (env) => (env === 'real' ? LIVE_CONFIRM_LABEL.real : LIVE_CONFIRM_LABEL.mock)
