// 펼쳐 보는 달력 (타임머신 출발일·날짜 이동) 순수 함수
const pad = (n) => String(n).padStart(2, '0')

export const isoOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}` // m: 0~11
export const monthOf = (iso) => ({ y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) - 1 })

export function addMonths({ y, m }, n) {
  const t = y * 12 + m + n
  return { y: Math.floor(t / 12), m: ((t % 12) + 12) % 12 }
}

export const sameMonth = (a, b) => a.y === b.y && a.m === b.m
export const beforeMonth = (a, b) => a.y * 12 + a.m < b.y * 12 + b.m

// 일요일 시작 주 단위 칸: [[null, null, '2024-08-01', ...], ...]
export function monthGrid({ y, m }) {
  const first = new Date(y, m, 1).getDay()
  const days = new Date(y, m + 1, 0).getDate()
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => isoOf(y, m, i + 1))]
  while (cells.length % 7) cells.push(null)
  const weeks = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  return weeks
}

export function yearsBetween(min, max) {
  if (!min || !max) return []
  const out = []
  for (let y = Number(min.slice(0, 4)); y <= Number(max.slice(0, 4)); y += 1) out.push(y)
  return out
}

// 날짜 칸 상태: 고를 수 있는 거래일인지
export function dayState(iso, { tradingDays, min, max }) {
  if (!iso) return 'blank'
  if ((min && iso < min) || (max && iso > max)) return 'out'
  if (tradingDays && !tradingDays.has(iso)) return 'closed'
  return 'open'
}

// 첫 화면에 보여 줄 달: 고른 날짜의 달 (두 달을 펼치면 마지막 달이 max를 넘지 않게)
export function startMonth(value, { min, max, months = 1 }) {
  let cur = monthOf(value || max || min || new Date().toISOString().slice(0, 10))
  if (max && months > 1) {
    const last = monthOf(max)
    const shown = addMonths(cur, months - 1)
    if (beforeMonth(last, shown)) cur = addMonths(last, -(months - 1))
  }
  if (min && beforeMonth(cur, monthOf(min))) cur = monthOf(min)
  return cur
}
