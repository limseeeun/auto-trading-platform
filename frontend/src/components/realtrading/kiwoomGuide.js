// 키움 연결 가이드 판정 (순수 함수 — kiwoomGuide.test.js)
//   저장: localStorage 'kiwoomGuide.v1' { checks(1~3단계), server(5단계 확인), limits(7단계 확인) } — 키 값은 절대 저장하지 않음
//   조건 — 1~3: 사용자 체크
//   4: 고른 서버의 키 등록, 5: 지금 서버 확인, 6: 이번 세션 잔고 조회 성공, 7: 지금 한도 확인, 8: 실거래 켜짐 (5·7은 실거래 켜짐이면 완료)
//   완료 표시는 순차: 그 단계 조건 + 앞 단계 전부 완료
import { ENV_LABEL, riskSettingsProblem } from './logic.js'
import { ACTIVATE_LOCK, CONNECT_HINTS, GUIDE_STEPS, MANUAL_STEP_IDS, stepLockText } from './kiwoomGuideSteps.js'

export const GUIDE_STORAGE_KEY = 'kiwoomGuide.v1'

// 저장된 값 → { account?: true, apply?: true, issue?: true } (모르는 키·true가 아닌 값은 버린다)
export function sanitizeChecks(value) {
  const src = value && typeof value === 'object' ? value : {}
  return Object.fromEntries(MANUAL_STEP_IDS.filter((id) => src[id] === true).map((id) => [id, true]))
}

// 5단계에서 '이 서버로 할게요'를 누른 서버 ('mock' | 'real' | null)
export const sanitizeServer = (v) => (v === 'mock' || v === 'real' ? v : null)

// 7단계에서 '이 한도로 할게요'를 누른 한도 4개 { max_order_amount, ... } | null (하나라도 숫자가 아니면 null)
export const LIMIT_FIELDS = ['max_order_amount', 'daily_loss_limit', 'max_position_pct', 'max_daily_orders']
export function sanitizeLimits(value) {
  if (!value || typeof value !== 'object') return null
  const out = {}
  for (const k of LIMIT_FIELDS) {
    if (typeof value[k] !== 'number' || !Number.isFinite(value[k])) return null
    out[k] = value[k]
  }
  return out
}

// 지금 저장된 설정의 한도 4개 (확인 버튼을 누를 때 저장할 값)
export const limitsSnapshot = (settings) =>
  settings ? sanitizeLimits(Object.fromEntries(LIMIT_FIELDS.map((k) => [k, settings[k] == null ? NaN : Number(settings[k])]))) : null

// 사용자가 직접 접거나(true) 펼친(false) 선택. 고른 적 없으면 null
export const sanitizeCollapsed = (v) => (typeof v === 'boolean' ? v : null)

// 카드를 접을지: 사용자가 고른 적 있으면 그 선택, 없으면 기본값(실거래 꺼짐 → 펼침, 켜짐 → 접힘)
export const guideCollapsed = (storedCollapsed, settings) => sanitizeCollapsed(storedCollapsed) ?? !!settings?.enabled

// 저장 값 → { checks, server, limits, collapsed } (모르는 필드는 버린다)
export function sanitizeGuideStore(value) {
  const src = value && typeof value === 'object' ? value : {}
  return {
    checks: sanitizeChecks(src.checks), server: sanitizeServer(src.server), limits: sanitizeLimits(src.limits),
    collapsed: sanitizeCollapsed(src.collapsed),
  }
}

// storage: window.localStorage (없거나 막혀 있거나 깨져 있어도 빈 값으로)
export function loadGuideStore(storage) {
  try {
    const raw = storage?.getItem(GUIDE_STORAGE_KEY)
    return sanitizeGuideStore(raw ? JSON.parse(raw) : null)
  } catch {
    return sanitizeGuideStore(null)
  }
}

export function saveGuideStore(storage, store) {
  try {
    storage?.setItem(GUIDE_STORAGE_KEY, JSON.stringify(sanitizeGuideStore(store)))
  } catch {
    /* 저장 못 해도 화면은 그대로 동작 */
  }
}

// 5단계 완료: 실거래가 켜져 있거나, 지금 저장된 서버를 사용자가 확인했을 때 (서버를 바꾸면 다시 미완료)
export const serverConfirmed = (settings, confirmedServer) =>
  !!settings && (!!settings.enabled || sanitizeServer(confirmedServer) === settings.env)

// 고른 서버(settings.env)의 키 등록 정보: { registered, keyId(앞 6자리) }
export function serverKey(settings) {
  const k = settings?.keys?.[settings?.env]
  return { registered: !!k?.registered, keyId: k?.key_id ? String(k.key_id).slice(0, 6) : null }
}

// 한도 4개가 저장돼 있고 유효한지
export function limitsValid(settings) {
  if (!settings) return false
  if (!(Number(settings.max_order_amount) > 0) || !(Number(settings.daily_loss_limit) > 0)) return false
  if (settings.max_position_pct == null || settings.max_daily_orders == null) return false
  return riskSettingsProblem(settings) === null
}

// 7단계 완료: 실거래가 켜져 있거나, 한도가 유효하고 사용자가 확인한 값과 지금 저장된 값이 같을 때
//   (한도를 바꿔 저장하면 다시 미완료)
export function limitsConfirmed(settings, confirmedLimits) {
  if (!settings) return false
  if (settings.enabled) return true
  const saved = limitsSnapshot(settings)
  const confirmed = sanitizeLimits(confirmedLimits)
  return limitsValid(settings) && !!saved && !!confirmed && LIMIT_FIELDS.every((k) => saved[k] === confirmed[k])
}

// 이번 세션에 지금 서버로 잔고 조회가 성공했는지
//   check: 가이드의 '잔고 불러오기' 결과 { ok, env } | null, account: 화면이 받아 둔 계좌 응답(env 포함) | null
//   가장 최근 버튼 결과가 실패면 미완료. 버튼을 안 눌렀으면 화면의 계좌 조회 성공으로 본다
export function balanceOk({ check, account, env }) {
  if (check && check.env === env) return !!check.ok
  return !!account && account.env === env
}

// 단계별 조건 충족 여부 { [단계 id]: boolean } — 앞 단계와 상관없이 그 단계 조건만 본다
//   confirmedServer: 5단계에서 확인한 서버, confirmedLimits: 7단계에서 확인한 한도 (저장 값의 server·limits)
//   화면의 완료 표시는 stepStatus(순차 완료)로 한다
export function stepDone({ checks = {}, settings = null, balance = false, confirmedServer = null, confirmedLimits = null } = {}) {
  return {
    account: checks.account === true,
    apply: checks.apply === true,
    issue: checks.issue === true,
    key: serverKey(settings).registered,
    server: serverConfirmed(settings, confirmedServer),
    connect: !!balance,
    limits: limitsConfirmed(settings, confirmedLimits),
    activate: !!settings?.enabled,
  }
}

// 조건이 안 된 첫 단계 번호(0부터). 모두 됐으면 단계 수(8)
export function firstIncomplete(met) {
  const i = GUIDE_STEPS.findIndex((s) => !met?.[s.id])
  return i < 0 ? GUIDE_STEPS.length : i
}

// 순차 완료 상태 { [단계 id]: 'done' | 'locked' | 'todo' }
//   done: 그 단계 조건 + 앞 단계 전부 완료, locked: 조건은 됐지만 앞 단계가 안 끝남, todo: 조건이 안 됨
export function stepStatus(met) {
  const first = firstIncomplete(met)
  return Object.fromEntries(GUIDE_STEPS.map((s, i) => [s.id, i < first ? 'done' : met?.[s.id] ? 'locked' : 'todo']))
}

// 순차 완료한 단계 수 ("n / 8 완료")
export const doneCount = (met) => firstIncomplete(met)

// 처음 펼칠 단계: 아직 안 끝난 첫 단계 (모두 끝났으면 마지막)
export const firstOpenStep = (met) => Math.min(firstIncomplete(met), GUIDE_STEPS.length - 1)

export const clampStep = (i) => Math.min(GUIDE_STEPS.length - 1, Math.max(0, Number(i) || 0))

// index(0부터) 단계의 동작 버튼이 잠긴 이유: 앞에 안 끝난 단계가 있으면 "먼저 N단계를 끝내 주세요", 없으면 null
//   미리 보기는 허용하고 동작(저장·확인·잔고 불러오기·활성화)만 막는다
export function stepLock(index, met) {
  const first = firstIncomplete(met)
  return index > first ? stepLockText(first + 1) : null
}

// 8단계 활성화 버튼이 잠긴 이유 (없으면 null). 긴급 정지가 가장 먼저, 그다음 앞 단계(1~7) 미완료
export function activationLock({ done, killSwitchActive = false }) {
  if (killSwitchActive) return ACTIVATE_LOCK.killSwitch
  return stepLock(GUIDE_STEPS.length - 1, done)
}

// 6단계 연결 실패 원인 힌트 목록
//   message: 사용자에게 보여 준 에러 문장, settings: 지금 설정
//   원인을 짐작할 수 있으면 그것만, 모르겠으면 세 가지 모두
export function connectHints(message, settings) {
  const text = String(message ?? '')
  const hints = []
  if (!serverKey(settings).registered || /등록된 키움 키가 없|no_credentials/i.test(text)) hints.push(CONNECT_HINTS.noKey)
  if (/8010/.test(text) || /\bIP\b/i.test(text)) hints.push(CONNECT_HINTS.ip)
  if (/서버|모의|실전|mock|real/i.test(text)) hints.push(CONNECT_HINTS.mismatch)
  return hints.length ? hints : [CONNECT_HINTS.noKey, CONNECT_HINTS.ip, CONNECT_HINTS.mismatch]
}

// 연결 완료 요약의 서버·키 부분 ("모의투자 서버 · 키 abc123")
export function connectedSummary(settings) {
  if (!settings) return ''
  const { keyId } = serverKey(settings)
  return [ENV_LABEL[settings.env] ?? settings.env, keyId ? `키 ${keyId}` : null].filter(Boolean).join(' · ')
}

// 접힌 카드의 요약 한 줄 { connected, text }
//   실거래 켜짐: "키움 연결 완료 · 모의투자 서버 · 키 abc123"
//   진행 중: "3 / 8 완료 · 다음: 4단계 키 등록" (순차 완료 기준)
export function collapsedSummary(settings, met) {
  if (settings?.enabled) return { connected: true, text: ['키움 연결 완료', connectedSummary(settings)].filter(Boolean).join(' · ') }
  const total = GUIDE_STEPS.length
  const first = firstIncomplete(met)
  const next = GUIDE_STEPS[first]
  return { connected: false, text: `${first} / ${total} 완료${next ? ` · 다음: ${first + 1}단계 ${next.short}` : ''}` }
}
