// 백테스트 실험실 순수 함수 (단위 테스트 대상)

export const CATEGORY_FILTERS = [
  { key: 'all', label: '전체' },
  { key: 'trend', label: '추세 추종' },
  { key: 'reversal', label: '역추세' },
  { key: 'breakout', label: '돌파' },
]

export const LEVELS = { 1: '입문', 2: '중급', 3: '응용' }

export const PERIODS = [
  { key: '6m', label: '최근 6개월', months: 6 },
  { key: '1y', label: '1년', months: 12 },
  { key: '2y', label: '2년', months: 24 },
  { key: 'all', label: '전체', months: null },
]

const pad = (n) => String(n).padStart(2, '0')

// 기간 버튼: max(마지막 일봉)에서 months개월 전부터 (min보다 앞이면 min)
export function periodRange(key, { min, max }) {
  const p = PERIODS.find((x) => x.key === key)
  if (!p || !max) return null
  if (!p.months) return { start: min, end: max }
  const d = new Date(`${max}T00:00:00`)
  d.setMonth(d.getMonth() - p.months)
  const start = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return { start: min && start < min ? min : start, end: max }
}

// 지금 기간이 어느 버튼과 같은지 (없으면 null)
export function activePeriod(form, range) {
  if (!range) return null
  return PERIODS.find((p) => {
    const r = periodRange(p.key, range)
    return r && r.start === form.start && r.end === form.end
  })?.key ?? null
}

export const presetsIn = (presets = [], category = 'all') =>
  category === 'all' ? presets : presets.filter((p) => p.category === category)

const numOrEmpty = (v) => (v == null ? '' : v)

// 템플릿 → 폼에 채울 익절·손절·비중
export function presetExits(p) {
  const d = p?.defaults ?? {}
  return {
    take_profit_pct: numOrEmpty(d.take_profit_pct),
    stop_loss_pct: numOrEmpty(d.stop_loss_pct),
    position_pct: d.position_pct ?? 100,
  }
}

// 템플릿을 불러온 뒤 조건·익절·손절을 고쳤는지
export function isEdited(form, preset, toApi) {
  if (!preset) return false
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const exits = presetExits(preset)
  return !(
    same(toApi(form.buy), preset.buy_conditions) &&
    same(toApi(form.sell), preset.sell_conditions) &&
    String(form.take_profit_pct) === String(exits.take_profit_pct) &&
    String(form.stop_loss_pct) === String(exits.stop_loss_pct) &&
    Number(form.position_pct) === Number(exits.position_pct)
  )
}

// 작은 자산 곡선 (SVG polyline points). 값이 하나뿐이면 가운데 수평선
export function sparkPoints(values = [], width = 120, height = 32) {
  if (!values.length) return ''
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const span = hi - lo || 1
  const n = values.length
  return values
    .map((v, i) => {
      const x = n === 1 ? width / 2 : (i / (n - 1)) * width
      const y = hi === lo ? height / 2 : height - ((v - lo) / span) * height
      return `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`
    })
    .join(' ')
}
