// 일봉 차트 보조지표 계산과 지표 목록 (단위 테스트 대상)
// 모든 계산 결과는 입력과 길이가 같고, 값을 낼 수 없는 앞부분(워밍업)은 null이다

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

// 단순 이동평균
export function sma(values, n) {
  const out = new Array(values.length).fill(null)
  let sum = 0
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i]
    if (i >= n) sum -= values[i - n]
    if (i >= n - 1) out[i] = sum / n
  }
  return out
}

// 지수 이동평균 (첫 값은 앞 n개의 단순 평균). null이 섞인 입력은 첫 숫자부터 계산
export function ema(values, n) {
  const out = new Array(values.length).fill(null)
  const k = 2 / (n + 1)
  const start = values.findIndex(isNum)
  if (start < 0 || values.length - start < n) return out
  let prev = values.slice(start, start + n).reduce((a, b) => a + b, 0) / n
  out[start + n - 1] = prev
  for (let i = start + n; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k)
    out[i] = prev
  }
  return out
}

// 볼린저밴드: 중간선 n일 평균, 위아래 표준편차(모집단) k배
export function bollinger(values, n = 20, k = 2) {
  const mid = sma(values, n)
  const upper = new Array(values.length).fill(null)
  const lower = new Array(values.length).fill(null)
  for (let i = n - 1; i < values.length; i += 1) {
    const win = values.slice(i - n + 1, i + 1)
    const sd = Math.sqrt(win.reduce((s, v) => s + (v - mid[i]) ** 2, 0) / n)
    upper[i] = mid[i] + k * sd
    lower[i] = mid[i] - k * sd
  }
  return { upper, mid, lower }
}

// RSI (와일더 평활)
export function rsi(values, n = 14) {
  const out = new Array(values.length).fill(null)
  if (values.length <= n) return out
  let gain = 0
  let loss = 0
  for (let i = 1; i <= n; i += 1) {
    const d = values[i] - values[i - 1]
    gain += Math.max(d, 0)
    loss += Math.max(-d, 0)
  }
  gain /= n
  loss /= n
  const value = () => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss))
  out[n] = value()
  for (let i = n + 1; i < values.length; i += 1) {
    const d = values[i] - values[i - 1]
    gain = (gain * (n - 1) + Math.max(d, 0)) / n
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n
    out[i] = value()
  }
  return out
}

// MACD: (빠른 EMA − 느린 EMA), 시그널 = MACD의 EMA, 히스토그램 = MACD − 시그널
export function macd(values, fast = 12, slow = 26, signal = 9) {
  const f = ema(values, fast)
  const s = ema(values, slow)
  const line = values.map((_, i) => (isNum(f[i]) && isNum(s[i]) ? f[i] - s[i] : null))
  const sig = ema(line, signal)
  const hist = line.map((v, i) => (isNum(v) && isNum(sig[i]) ? v - sig[i] : null))
  return { line, signal: sig, hist }
}

// 스토캐스틱 슬로우: %K = n일 고저 범위 안 종가 위치(%)를 d일 평균, %D = %K의 d일 평균
export function stochastic(bars, n = 14, d = 3) {
  const raw = bars.map((_, i) => {
    if (i < n - 1) return null
    const win = bars.slice(i - n + 1, i + 1)
    const hi = Math.max(...win.map((b) => b.high ?? b.close))
    const lo = Math.min(...win.map((b) => b.low ?? b.close))
    return hi === lo ? 50 : ((bars[i].close - lo) / (hi - lo)) * 100
  })
  const avg = (arr) => {
    const out = new Array(arr.length).fill(null)
    for (let i = 0; i < arr.length; i += 1) {
      const win = arr.slice(Math.max(0, i - d + 1), i + 1)
      if (win.length === d && win.every(isNum)) out[i] = win.reduce((a, b) => a + b, 0) / d
    }
    return out
  }
  const k = avg(raw)
  return { k, d: avg(k) }
}

// 차트 선 색 (lightweight-charts는 CSS 변수를 못 읽어서 값으로 둔다. 디자인 토큰과 같은 계열)
export const COLORS = {
  ma5: '#f5b041',
  ma20: '#5dade2',
  ma60: '#58d68d',
  ma120: '#e59866',
  band: '#8e7cc3',
  rsi: '#b9afff',
  macd: '#5dade2',
  signal: '#f5b041',
  stochK: '#b9afff',
  stochD: '#f5b041',
  up: '#f2555a',
  down: '#4c8ff5',
}

// 지표 목록. kind: overlay(가격 위에 겹쳐 그림) | pane(가격 아래 칸)
export const INDICATORS = [
  { id: 'ma5', group: '이동평균선', label: '5일선', kind: 'overlay', color: COLORS.ma5, help: '최근 N거래일 평균 가격 (기본 5일 ≈ 1주)' },
  { id: 'ma20', group: '이동평균선', label: '20일선', kind: 'overlay', color: COLORS.ma20, help: '최근 N거래일 평균 가격 (기본 20일 ≈ 1달)' },
  { id: 'ma60', group: '이동평균선', label: '60일선', kind: 'overlay', color: COLORS.ma60, help: '최근 N거래일 평균 가격 (기본 60일 ≈ 3달)' },
  { id: 'ma120', group: '이동평균선', label: '120일선', kind: 'overlay', color: COLORS.ma120, help: '최근 N거래일 평균 가격 (기본 120일 ≈ 6달)' },
  { id: 'bb', group: '가격 위', label: '볼린저밴드', kind: 'overlay', color: COLORS.band, help: 'N일선 ± 표준편차 K배. 평소 가격이 움직이는 범위' },
  { id: 'volume', group: '가격 위', label: '거래량', kind: 'overlay', color: '#7d8794', help: '그날 거래된 주식 수 (오른 날 빨강, 내린 날 파랑)' },
  { id: 'rsi', group: '아래 칸', label: 'RSI(14)', kind: 'pane', color: COLORS.rsi, help: '최근 N일 오른 힘과 내린 힘. 과열 기준 위·침체 기준 아래를 봐요' },
  { id: 'macd', group: '아래 칸', label: 'MACD(12,26,9)', kind: 'pane', color: COLORS.macd, help: '단기·장기 지수평균의 차이. 시그널선을 위로 뚫으면 상승 힘' },
  { id: 'stoch', group: '아래 칸', label: '스토캐스틱(14,3)', kind: 'pane', color: COLORS.stochK, help: '최근 N일 고저 범위 안에서 종가 위치. 과열·침체 기준을 봐요' },
]

export const DEFAULT_INDICATORS = ['ma5', 'ma20', 'volume']

// 저장된 선택값 정리: 모르는 id는 버리고 목록 순서대로
export function normalizeSelection(ids) {
  if (!Array.isArray(ids)) return [...DEFAULT_INDICATORS]
  const known = new Set(ids)
  return INDICATORS.filter((x) => known.has(x.id)).map((x) => x.id)
}

export function toggleIndicator(ids, id) {
  return normalizeSelection(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])
}

// 세로 칸 나누기: 가격(+거래량) 위, 아래 칸 지표마다 paneHeight px
//   반환값은 lightweight-charts scaleMargins (위·아래 여백 비율)
export function paneLayout(height, paneIds, paneHeight) {
  const n = paneIds.length
  const p = n ? Math.min(paneHeight, (height * 0.6) / n) : 0
  const main = height - n * p
  const gap = 10
  const r = (px) => Math.max(0, Math.min(1, px / height))
  const panes = Object.fromEntries(
    paneIds.map((id, i) => {
      const top = main + i * p + gap
      const bottom = height - (main + (i + 1) * p) + 4
      return [id, { top: r(top), bottom: r(bottom) }]
    }),
  )
  return {
    price: { top: r(main * 0.06), bottom: r(n * p + main * 0.22) },
    volume: { top: r(main * 0.8), bottom: r(n * p) },
    panes,
    separators: paneIds.map((_, i) => main + i * p), // 칸 경계 y 위치(px)
  }
}

// ---------- 지표 설정값 (트레이딩뷰처럼 사용자가 바꾼다) ----------
export const DEFAULT_PARAMS = {
  ma5: { period: 5 },
  ma20: { period: 20 },
  ma60: { period: 60 },
  ma120: { period: 120 },
  bb: { period: 20, mult: 2 },
  rsi: { period: 14, upper: 70, lower: 30 },
  macd: { fast: 12, slow: 26, signal: 9 },
  stoch: { period: 14, smooth: 3, upper: 80, lower: 20 },
}

// 설정 칸: 이름·허용 범위·단위. 일봉은 250개를 받아서 기간은 200일까지
const MA_FIELD = [{ key: 'period', label: '기간(일)', min: 2, max: 200, step: 1 }]
export const PARAM_FIELDS = {
  ma5: MA_FIELD,
  ma20: MA_FIELD,
  ma60: MA_FIELD,
  ma120: MA_FIELD,
  bb: [
    { key: 'period', label: '기간(일)', min: 2, max: 100, step: 1 },
    { key: 'mult', label: '표준편차 배수', min: 0.5, max: 5, step: 0.1 },
  ],
  rsi: [
    { key: 'period', label: '기간(일)', min: 2, max: 100, step: 1 },
    { key: 'upper', label: '과열 기준', min: 50, max: 100, step: 1 },
    { key: 'lower', label: '침체 기준', min: 0, max: 50, step: 1 },
  ],
  macd: [
    { key: 'fast', label: '단기 EMA', min: 2, max: 100, step: 1 },
    { key: 'slow', label: '장기 EMA', min: 3, max: 200, step: 1 },
    { key: 'signal', label: '시그널', min: 2, max: 50, step: 1 },
  ],
  stoch: [
    { key: 'period', label: '기간(일)', min: 2, max: 100, step: 1 },
    { key: 'smooth', label: '평활(일)', min: 1, max: 20, step: 1 },
    { key: 'upper', label: '과열 기준', min: 50, max: 100, step: 1 },
    { key: 'lower', label: '침체 기준', min: 0, max: 50, step: 1 },
  ],
}

const clampField = (f, v, fallback) => {
  const n = Number(v)
  if (v === '' || v == null || !Number.isFinite(n)) return fallback
  const stepped = f.step < 1 ? Math.round(n * 10) / 10 : Math.round(n)
  return Math.min(f.max, Math.max(f.min, stepped))
}

// 저장된 설정 정리: 모르는 값은 기본값, 범위 밖은 범위 안으로. MACD는 단기 < 장기가 되게
export function normalizeParams(saved) {
  const out = {}
  for (const [id, def] of Object.entries(DEFAULT_PARAMS)) {
    const src = saved && typeof saved === 'object' && saved[id] && typeof saved[id] === 'object' ? saved[id] : {}
    out[id] = Object.fromEntries(PARAM_FIELDS[id].map((f) => [f.key, clampField(f, src[f.key], def[f.key])]))
  }
  if (out.macd.fast >= out.macd.slow) out.macd.slow = Math.min(200, out.macd.fast + 1)
  return out
}

// 칸 하나를 바꿀 때 검사: 문제가 있으면 안내 문장, 괜찮으면 null
export function paramError(id, key, value, params) {
  const f = PARAM_FIELDS[id]?.find((x) => x.key === key)
  if (!f) return null
  const n = Number(value)
  if (value === '' || !Number.isFinite(n)) return `${f.label}에 숫자를 넣어 주세요`
  if (n < f.min || n > f.max) return `${f.label}은 ${f.min}~${f.max} 사이로 넣어 주세요`
  if (id === 'macd') {
    const next = { ...params.macd, [key]: n }
    if (next.fast >= next.slow) return '단기 EMA는 장기 EMA보다 짧아야 해요'
  }
  return null
}

// 화면 이름: 5일선, 볼린저밴드(20, 2), RSI(14), MACD(12,26,9), 스토캐스틱(14,3)
export function indicatorName(id, params = DEFAULT_PARAMS) {
  const p = params[id] ?? DEFAULT_PARAMS[id]
  if (/^ma\d+$/.test(id)) return `${p.period}일선`
  if (id === 'bb') return `볼린저밴드(${p.period}, ${p.mult})`
  if (id === 'rsi') return `RSI(${p.period})`
  if (id === 'macd') return `MACD(${p.fast},${p.slow},${p.signal})`
  if (id === 'stoch') return `스토캐스틱(${p.period},${p.smooth})`
  return INDICATORS.find((x) => x.id === id)?.label ?? id
}

export const sameParams = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// 지표 계산 결과를 날짜별 값으로 (범례·차트 공용)
export function computeAll(bars, ids, params = DEFAULT_PARAMS) {
  const p = normalizeParams(params)
  const closes = bars.map((b) => b.close)
  const on = new Set(ids)
  const out = {}
  for (const id of ['ma5', 'ma20', 'ma60', 'ma120']) if (on.has(id)) out[id] = sma(closes, p[id].period)
  if (on.has('bb')) out.bb = bollinger(closes, p.bb.period, p.bb.mult)
  if (on.has('rsi')) out.rsi = rsi(closes, p.rsi.period)
  if (on.has('macd')) out.macd = macd(closes, p.macd.fast, p.macd.slow, p.macd.signal)
  if (on.has('stoch')) out.stoch = stochastic(bars, p.stoch.period, p.stoch.smooth)
  return out
}

// lightweight-charts 시리즈 데이터: null은 빼고 { time, value }
export const toLine = (bars, values) =>
  bars.flatMap((b, i) => (isNum(values[i]) ? [{ time: b.date, value: values[i] }] : []))
