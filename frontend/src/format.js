// 화면 표시용 포맷·변환 함수 (단위 테스트 대상)

export const INDICATORS = [
  { value: 'PRICE', label: '현재가', period: false },
  { value: 'SMA', label: '단순이동평균', period: 20 },
  { value: 'EMA', label: '지수이동평균', period: 20 },
  { value: 'RSI', label: 'RSI', period: 14 },
  { value: 'BB_UPPER', label: '볼린저 상단', period: 20 },
  { value: 'BB_MIDDLE', label: '볼린저 중간', period: 20 },
  { value: 'BB_LOWER', label: '볼린저 하단', period: 20 },
]

export const OPERATORS = [
  { value: '<', label: '<' },
  { value: '<=', label: '≤' },
  { value: '>', label: '>' },
  { value: '>=', label: '≥' },
  { value: 'cross_up', label: '상향 돌파' },
  { value: 'cross_down', label: '하향 돌파' },
]

export const fmtNum = (n) => (n == null ? '-' : Number(n).toLocaleString('ko-KR'))

export function fmtTime(iso) {
  if (!iso) return '-'
  // 시간대 표시가 없으면 UTC로 간주 (DB에 따라 생략되는 경우)
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z')
  return d.toLocaleTimeString('ko-KR', { hour12: false })
}

export function fmtDateTime(iso) {
  if (!iso) return '-'
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z')
  return d.toLocaleString('ko-KR', {
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

// 거래 기록용 짧은 날짜: 올해면 "11.30 19:52", 지난해 이전이면 "25.11.30" (now: 기준 시각, 테스트용)
export function fmtShortDateTime(iso, now = new Date()) {
  if (!iso) return '-'
  const d = new Date(/[zZ]|[+-]dd:?dd$/.test(iso) ? iso : iso + 'Z')
  if (Number.isNaN(d.getTime())) return '-'
  const p2 = (n) => String(n).padStart(2, '0')
  const md = `${p2(d.getMonth() + 1)}.${p2(d.getDate())}`
  return d.getFullYear() === now.getFullYear()
    ? `${md} ${p2(d.getHours())}:${p2(d.getMinutes())}`
    : `${p2(d.getFullYear() % 100)}.${md}`
}

export function indicatorLabel(ind) {
  if (typeof ind === 'number') return String(ind)
  const meta = INDICATORS.find((i) => i.value === ind.name)
  if (!meta || meta.period === false) return meta?.label ?? ind.name
  return `${meta.label}(${ind.period ?? meta.period})`
}

export function conditionLabel(cond) {
  const op = OPERATORS.find((o) => o.value === cond.op)?.label ?? cond.op
  return `${indicatorLabel(cond.left)} ${op} ${indicatorLabel(cond.right)}`
}

// 익절·손절은 모의 매수 전략만 (빈칸이면 사용 안 함)
export const canUseExit = (form) => form.side === 'buy' && form.account !== 'kiwoom'
const pctOrNull = (v) => (v === '' || v == null || Number(v) <= 0 ? null : Number(v))

export function exitLabel(s) {
  const parts = []
  if (s.take_profit_pct != null) parts.push(`익절 +${s.take_profit_pct}%`)
  if (s.stop_loss_pct != null) parts.push(`손절 -${s.stop_loss_pct}%`)
  return parts.join(' · ')
}

// 폼 상태 → API 요청 body
export function toStrategyPayload(form) {
  const exit = canUseExit(form)
  const toIndicator = (side) => {
    const meta = INDICATORS.find((i) => i.value === side.name)
    const ind = { name: side.name }
    if (meta && meta.period !== false) ind.period = Number(side.period) || meta.period
    return ind
  }
  return {
    name: form.name.trim(),
    symbol: form.symbol,
    side: form.side,
    quantity: Number(form.quantity),
    cooldown_sec: Number(form.cooldown_sec),
    enabled: true,
    account: form.account === 'kiwoom' ? 'kiwoom' : 'paper', // kiwoom: 실거래 설정으로 키움 주문
    take_profit_pct: exit ? pctOrNull(form.take_profit_pct) : null,
    stop_loss_pct: exit ? pctOrNull(form.stop_loss_pct) : null,
    conditions: form.conditions.map((c) => ({
      left: toIndicator(c.left),
      op: c.op,
      right: c.rightType === 'number' ? Number(c.rightValue) : toIndicator(c.right),
    })),
  }
}

// 시연용 전략 프리셋
// 매수·매도 신호는 "구간 안에 있는 동안"(<, >)이 아니라 "선을 넘는 순간"(돌파)으로 잡는다.
// 구간 조건이면 그 구간에 머무는 동안 쿨다운마다 주문이 반복된다.
export const PRESETS = [
  {
    name: 'RSI 과매도 반등 매수',
    side: 'buy',
    conditions: [{ left: { name: 'RSI', period: 14 }, op: 'cross_up', rightType: 'number', rightValue: 30 }],
  },
  {
    name: '골든크로스 매수',
    side: 'buy',
    conditions: [
      { left: { name: 'SMA', period: 5 }, op: 'cross_up', rightType: 'indicator', right: { name: 'SMA', period: 20 } },
    ],
  },
  {
    name: '볼린저 하단 복귀 매수',
    side: 'buy',
    conditions: [
      { left: { name: 'PRICE' }, op: 'cross_up', rightType: 'indicator', right: { name: 'BB_LOWER', period: 20 } },
    ],
  },
  {
    name: 'RSI 과매수 꺾임 매도',
    side: 'sell',
    conditions: [{ left: { name: 'RSI', period: 14 }, op: 'cross_down', rightType: 'number', rightValue: 70 }],
  },
  {
    name: '데드크로스 매도',
    side: 'sell',
    conditions: [
      { left: { name: 'SMA', period: 5 }, op: 'cross_down', rightType: 'indicator', right: { name: 'SMA', period: 20 } },
    ],
  },
]

// 주문 상태 표시 (모의 주문 내역)
const ORDER_STATUS = { FILLED: '체결', SUBMITTED: '접수', REJECTED: '거부' }
export const orderStatusLabel = (status) => ORDER_STATUS[status] ?? '체결' // 예전 주문은 상태가 비어 있을 수 있음

// 가상계좌 거래의 출처: 직접 주문 / 자동매매(전략 이름)
export const tradeSource = (t) =>
  t.strategy_id == null
    ? { auto: false, label: '직접', title: '직접 주문' }
    : { auto: true, label: t.strategy_name ?? '삭제된 전략', title: `자동매매: ${t.strategy_name ?? '삭제된 전략'}` }

// 음성 알림 문장
export function speechText(alert) {
  if (alert.type === 'order') {
    // 모의: "[전략] 삼성전자 10주 매수 @ 70,000원" / "... 주문 거부: 사유"
    // 키움: "[전략] 키움 주문 접수: 삼성전자 10주 매수 (메시지)"
    const kiwoom = /^\s*(\[.*?\]\s*)?키움 주문/.test(alert.message)
    const head = alert.message
      .replace(/\[.*?\]\s*/, '')
      .replace(/^키움 주문 \S+: /, '')
      .replace(/( 주문 (접수|거부)| @| \().*/, '')
      .trim()
    const label = { REJECTED: '주문 거부', SUBMITTED: '주문 접수', BLOCKED: '주문 차단' }[alert.order?.status] ?? '주문 체결'
    return `${kiwoom ? '키움 ' : ''}${head} ${label}`
  }
  if (alert.type === 'anomaly') return `${alert.name} 이상거래 ${alert.level_label ?? ''} 감지`.replace('  ', ' ')
  if (alert.type === 'price_alert') return alert.message
  return alert.message ?? ''
}

// 백엔드 조건 형식 → 폼 상태 (백테스트 프리셋 불러오기용)
export function toFormCondition(c) {
  return typeof c.right === 'number'
    ? { left: c.left, op: c.op, rightType: 'number', rightValue: c.right, right: { name: 'SMA', period: 20 } }
    : { left: c.left, op: c.op, rightType: 'indicator', rightValue: 30, right: c.right }
}

// 폼 조건 목록 → 백엔드 형식
export function toApiConditions(conditions) {
  return toStrategyPayload({ name: 'x', symbol: '', side: 'buy', quantity: 1, cooldown_sec: 0, conditions }).conditions
}

export const fmtPct = (n) => (n == null ? '-' : `${n > 0 ? '+' : ''}${Number(n).toFixed(2)}%`)
export const pctClass = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '')
export const fmtWon = (n) => (n == null ? '-' : `${Math.round(n).toLocaleString('ko-KR')}원`)

// 이상거래 경보 등급 (예전 high/medium 경보도 표시)
const ANOMALY_LEVELS = {
  danger: { key: 'danger', label: '위험' },
  warning: { key: 'warning', label: '경고' },
  caution: { key: 'caution', label: '주의' },
  high: { key: 'warning', label: '경고' },
  medium: { key: 'caution', label: '주의' },
}
export const anomalyLevel = (level) => ANOMALY_LEVELS[level] ?? ANOMALY_LEVELS.caution
