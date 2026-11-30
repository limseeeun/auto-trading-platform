// 실거래 화면 계산·표시 함수 (단위 테스트 대상)

export const ENV_LABEL = { mock: '모의투자 서버', real: '실전 서버' }

export const STATUS = {
  SUBMITTED: { label: '접수', cls: 'st-wait' },
  PARTIAL: { label: '일부 체결', cls: 'st-wait' },
  FILLED: { label: '체결', cls: 'st-ok' },
  CANCELLED: { label: '취소', cls: 'st-off' },
  REJECTED: { label: '거부', cls: 'st-bad' },
  BLOCKED: { label: '차단', cls: 'st-bad' },
  MODIFIED: { label: '정정됨', cls: 'st-off' },
  UNKNOWN: { label: '확인 중', cls: 'st-unknown' },
}

export const statusInfo = (s) => STATUS[s] ?? { label: s, cls: '' }
export const isOpen = (o) => o.status === 'SUBMITTED' || o.status === 'PARTIAL'

// 막힌 주문 사유 (명세 5-2 block_code). 정정 API의 에러 code는 이 값을 대문자로 쓴다
export const BLOCK_REASON = {
  disabled: '실거래가 꺼져 있어 주문을 막았어요',
  max_order_amount: '1회 주문 한도를 넘어 주문을 막았어요',
  daily_loss_limit: '오늘 손실 한도에 닿아 주문을 막았어요 (실거래가 자동으로 꺼졌어요)',
  max_position_pct: '한 종목 비중 한도를 넘어 주문을 막았어요',
  max_daily_orders: '오늘 주문 횟수를 다 써서 주문을 막았어요',
  kill_switch: '긴급 정지 중이라 자동매매 주문을 막았어요',
  market_closed: '장이 닫혀 있을 때 들어온 자동매매 주문이라 막았어요',
  no_credentials: '키움 키가 등록되어 있지 않아 주문을 막았어요',
  risk_unavailable: '위험 제한을 확인할 수 없어 안전하게 주문을 막았어요',
}
export const blockReason = (code) => (code ? BLOCK_REASON[String(code).toLowerCase()] ?? null : null)

export const UNKNOWN_NOTE = '증권사에 접수됐는지 확인하고 있어요. 같은 주문을 다시 넣지 마세요'

// 원래 주문 id → 정정으로 새로 생긴 주문 id (새 주문의 modified_from으로 찾는다)
export function modifiedToMap(orders = []) {
  const m = new Map()
  for (const o of orders) if (o.modified_from != null) m.set(o.modified_from, o.id)
  return m
}

// 주문 목록 한 줄의 상태 표시: { label, cls, note, rowCls }
//   note: 배지 아래 작은 설명 (막힌 사유, 정정 안내, 확인 중 안내)
export function orderStatusView(o, modifiedTo = new Map()) {
  const st = statusInfo(o.status)
  if (o.status === 'BLOCKED') {
    const reason = blockReason(o.block_code)
    const notes = [reason, o.message].filter((x, i, a) => x && a.indexOf(x) === i)
    return { ...st, note: notes.join(' · ') || null, rowCls: 'rt-row-blocked' }
  }
  if (o.status === 'MODIFIED') {
    const to = modifiedTo.get(o.id)
    return { ...st, note: to != null ? `→ #${to}로 정정` : '새 주문으로 정정됐어요', rowCls: 'rt-row-modified' }
  }
  if (o.status === 'UNKNOWN') return { ...st, note: UNKNOWN_NOTE, rowCls: 'rt-row-unknown' }
  return { ...st, note: o.modified_from != null ? `#${o.modified_from}에서 정정` : null, rowCls: '' }
}

// 정정·취소 버튼을 보여 줄지 (명세 3-2·7번)
//   확인 중(UNKNOWN)은 주문번호가 없어 둘 다 불가, 시장가는 정정만 불가(422)이고 취소는 가능
//   openOrderCancelable·openOrderModifiable: 이미 미체결 목록에 있는 행 (가상계좌 미체결은 status가 없다)
export const openOrderCancelable = (o) => o.status !== 'UNKNOWN'
export const openOrderModifiable = (o) => openOrderCancelable(o) && o.order_type !== 'market'
export const canCancel = (o) => isOpen(o) && openOrderCancelable(o)
export const canModify = (o) => isOpen(o) && openOrderModifiable(o)

// 같은 종목·같은 방향에 확인 중(UNKNOWN)인 주문이 있으면 새 주문 확인 창에 띄울 경고 문장
export function unknownOrderWarning(orders = [], symbol, side) {
  const n = orders.filter((o) => o.status === 'UNKNOWN' && o.symbol === symbol && o.side === side).length
  if (!n) return null
  return `같은 종목에 아직 확인 중인 ${side === 'buy' ? '매수' : '매도'} 주문이 ${n}건 있어요. 증권사에 이미 접수됐을 수 있으니, 주문 내역에서 결과를 확인한 뒤 주문하세요`
}

// 위험 제한 설정 (명세 5-1)
export const RISK_DEFAULTS = { max_position_pct: 30, max_daily_orders: 20 }
export const RISK_RANGE = { max_position_pct: [1, 100], max_daily_orders: [1, 200] }

// 설정 입력값 검사: 문제가 있으면 안내 문장, 없으면 null
export function riskSettingsProblem(form) {
  const pct = Number(form?.max_position_pct)
  const daily = Number(form?.max_daily_orders)
  const [pMin, pMax] = RISK_RANGE.max_position_pct
  const [dMin, dMax] = RISK_RANGE.max_daily_orders
  if (form?.max_position_pct === '' || !Number.isInteger(pct) || pct < pMin || pct > pMax)
    return `종목 비중 한도는 ${pMin}~${pMax}% 사이의 정수로 입력하세요`
  if (form?.max_daily_orders === '' || !Number.isInteger(daily) || daily < dMin || daily > dMax)
    return `하루 주문 횟수는 ${dMin}~${dMax}회 사이의 정수로 입력하세요`
  return null
}

// 설정 응답 → 입력칸 값 (위험 제한 2칸이 없는 예전 서버면 기본값)
export const settingsToForm = (s) => ({
  env: s.env,
  max_order_amount: s.max_order_amount,
  daily_loss_limit: s.daily_loss_limit,
  max_position_pct: s.max_position_pct ?? RISK_DEFAULTS.max_position_pct,
  max_daily_orders: s.max_daily_orders ?? RISK_DEFAULTS.max_daily_orders,
})

const FORM_NUMBERS = ['max_order_amount', 'daily_loss_limit', 'max_position_pct', 'max_daily_orders']

// 입력칸 값이 저장된 설정과 다른지
export function settingsDirty(form, settings) {
  if (!form || !settings) return false
  const base = settingsToForm(settings)
  return form.env !== base.env || FORM_NUMBERS.some((k) => Number(form[k]) !== base[k])
}

// 입력칸 값 → PUT /trading/kiwoom/settings 본문 (숫자로)
export const toSettingsBody = (form) => ({
  env: form.env,
  ...Object.fromEntries(FORM_NUMBERS.map((k) => [k, Number(form[k])])),
})

// 오늘 주문 수 진행 표시: { count, max, ratio(0~1), warn(80% 이상) } 또는 null
export function dailyOrderProgress(settings) {
  const max = Number(settings?.max_daily_orders)
  if (!max || settings?.today_order_count == null) return null
  const count = Number(settings.today_order_count) || 0
  const ratio = Math.min(1, Math.max(0, count / max))
  return { count, max, ratio, warn: ratio >= 0.8 }
}

// API 오류 메시지: request()가 detail을 JSON 문자열로 넣으므로 따옴표 제거
export function errText(err) {
  const m = err?.message ?? String(err)
  try {
    const v = JSON.parse(m)
    if (typeof v === 'string') return v
    if (Array.isArray(v)) return v.map((d) => d.msg ?? JSON.stringify(d)).join(', ')
  } catch {
    /* JSON이 아니면 그대로 */
  }
  return m
}

// 주문 예상 금액 (지정가면 지정가, 시장가면 현재가 기준)
export function orderAmount({ quantity, orderType, price }, currentPrice) {
  const q = Number(quantity) || 0
  const p = orderType === 'limit' ? Number(price) || 0 : Number(currentPrice) || 0
  return q * p
}

// 주문 전 화면에서 미리 확인 (서버에서도 같은 제한을 다시 검사함)
export function checkOrder(form, currentPrice, settings) {
  const q = Number(form.quantity)
  if (!form.symbol) return '종목을 먼저 선택하세요'
  if (!Number.isInteger(q) || q < 1) return '수량은 1주 이상 정수로 입력하세요'
  if (form.orderType === 'limit' && !(Number(form.price) > 0)) return '지정가를 입력하세요'
  if (form.orderType === 'market' && !(currentPrice > 0)) return '현재가를 불러온 뒤 주문하세요'
  if (!settings?.enabled) return '실거래가 꺼져 있어요. 오른쪽에서 먼저 활성화하세요'
  const amount = orderAmount(form, currentPrice)
  if (settings.max_order_amount && amount > settings.max_order_amount)
    return `1회 주문 한도(${settings.max_order_amount.toLocaleString('ko-KR')}원)를 넘어요`
  return null
}

export function toOrderBody(form) {
  const body = { symbol: form.symbol, side: form.side, quantity: Number(form.quantity) }
  if (form.orderType === 'limit') body.price = Number(form.price)
  return body
}

// 오늘 손실 / 한도 비율 (0~1)
export function lossRatio(today, limit) {
  if (!today || !limit) return 0
  return Math.min(1, Math.max(0, today.loss / limit))
}

export const ORDER_RESULT_TEXT = {
  SUBMITTED: '주문이 키움에 접수됐어요. 체결되면 주문 내역에 표시돼요',
  BLOCKED: '위험 제한으로 주문을 막았어요',
  REJECTED: '키움이 주문을 거부했어요',
}

// 등록된 키움 키 표시: 실전 서버 키 = 실제 주계좌, 모의투자 서버 키 = 모의투자 계좌
export const KEY_LABEL = { real: '실전 계좌(실제 돈)', mock: '모의투자 계좌' }
export function keyStatus(settings) {
  const keys = settings?.keys
  if (!keys) return null
  const have = ['real', 'mock'].filter((e) => keys[e]?.registered)
  const selected = settings.env
  return {
    text: have.length ? `등록된 키: ${have.map((e) => KEY_LABEL[e]).join(' · ')}` : '등록된 키움 키가 없어요',
    real: have.includes('real'),
    // 고른 서버에 맞는 키가 없으면 주문이 안 나간다
    missing: keys[selected]?.registered ? null : `${KEY_LABEL[selected]} 키가 없어 ${selected === 'real' ? '실전' : '모의투자'} 서버로 주문할 수 없어요`,
  }
}
