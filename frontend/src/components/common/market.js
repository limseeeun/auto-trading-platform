// 장 상태·가격 제한·주문 키 관련 계산 (단위 테스트 대상)
// 명세: docs/api-spec-trading-core.md 1·2·4번

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']
const KST_OFFSET_MS = 9 * 60 * 60 * 1000 // 한국은 서머타임이 없어 항상 +9시간

// "2026-12-02T09:00:00+09:00" → "12월 2일(화) 09:00" (보는 사람 PC 시간대와 상관없이 한국 시각)
export function fmtNextOpen(iso) {
  if (!iso) return null
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return null
  const d = new Date(t + KST_OFFSET_MS)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WEEKDAYS[d.getUTCDay()]}) ${hh}:${mm}`
}

export function nextOpenText(iso) {
  const when = fmtNextOpen(iso)
  return when ? `다음 개장: ${when}` : null
}

// 동시호가 중이면 세션의 message를 같이 보여 준다
export const isAuction = (session) => session?.status === 'opening_auction' || session?.status === 'closing_auction'

// 실거래 주문을 막아야 하면 안내 문장, 아니면 null (세션을 못 불러왔으면 막지 않음: 서버가 다시 검사)
export function sessionBlock(session) {
  if (!session || session.accepting_orders !== false) return null
  const next = nextOpenText(session.next_open_at)
  return `지금은 장이 열려 있지 않아 실거래 주문을 낼 수 없어요${next ? ` · ${next}` : ''}`
}

// 호가창 응답의 상한가·하한가. 값이 없으면(예전 서버) null
export function priceLimits(book) {
  const upper = Number(book?.upper_limit) || null
  const lower = Number(book?.lower_limit) || null
  return upper || lower ? { upper, lower } : null
}

// 지정가가 범위를 벗어났는지: { kind: 'upper' | 'lower', limit } 또는 null
export function limitViolation(price, limits) {
  if (!limits || !price) return null
  if (limits.upper && price > limits.upper) return { kind: 'upper', limit: limits.upper }
  if (limits.lower && price < limits.lower) return { kind: 'lower', limit: limits.lower }
  return null
}

// 가격 제한 에러 코드 → 위반 정보 (err.data의 upper_limit·lower_limit 사용)
export function limitViolationFromError(err) {
  if (err?.code === 'PRICE_ABOVE_UPPER_LIMIT' && err.data?.upper_limit) return { kind: 'upper', limit: err.data.upper_limit }
  if (err?.code === 'PRICE_BELOW_LOWER_LIMIT' && err.data?.lower_limit) return { kind: 'lower', limit: err.data.lower_limit }
  return null
}

// 범위 안으로 맞춘 가격
export function clampPrice(price, limits) {
  if (!limits) return price
  let p = price
  if (limits.upper) p = Math.min(p, limits.upper)
  if (limits.lower) p = Math.max(p, limits.lower)
  return p
}

// 현재가가 상한가·하한가에 닿았는지: 'upper' | 'lower' | null
export function limitHit(price, limits) {
  if (!limits || !price) return null
  if (limits.upper && price >= limits.upper) return 'upper'
  if (limits.lower && price <= limits.lower) return 'lower'
  return null
}

// 주문 확인 창을 열 때 만드는 Idempotency-Key
// crypto.randomUUID는 https·localhost에서만 있어서, 없으면 getRandomValues로 UUID v4를 만든다
export function newIdempotencyKey() {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID()
  const b = c?.getRandomValues ? c.getRandomValues(new Uint8Array(16)) : Uint8Array.from({ length: 16 }, () => Math.floor(Math.random() * 256))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 같은 키로 주문을 보낸다. ORDER_IN_PROGRESS(같은 키를 아직 처리 중)면 wait 뒤 같은 키로 한 번만 다시 보낸다
export async function sendWithKey(send, key, wait = 1000) {
  try {
    return await send(key)
  } catch (e) {
    if (e?.code !== 'ORDER_IN_PROGRESS') throw e
    await sleep(wait)
    return send(key)
  }
}
