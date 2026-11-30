// 해외주식 타임머신: 받아 온 실제 일봉에서 고를 수 있는 날짜 범위와 기본 날짜를 정한다.
// bars: [{date: 'YYYY-MM-DD', ...}] 오래된 날짜부터

export const WARMUP_BARS = 60 // 시작일 이전에 필요한 일봉 수 (백엔드 timemachine/session.py의 WARMUP)
export const TAIL_BARS = 20 // 시작일 이후에 남아 있어야 하는 일봉 수
export const YEAR_BARS = 252 // 1년 거래일 수

// 직접 매매: 시작일로 고를 수 있는 범위와 기본 시작일(약 1년 전)
export function sessionRange(bars) {
  if (bars.length < WARMUP_BARS + TAIL_BARS) return null
  const last = bars.length - TAIL_BARS
  const start = Math.min(Math.max(bars.length - YEAR_BARS, WARMUP_BARS), last)
  return { min: bars[WARMUP_BARS].date, max: bars[last].date, start: bars[start].date }
}

// 자동 백테스트: 조회 가능한 전체 기간과 기본 기간(최근 약 1년)
export function backtestRange(bars) {
  if (bars.length < 5) return null
  const end = bars[bars.length - 1].date
  return { min: bars[0].date, max: end, start: bars[Math.max(0, bars.length - YEAR_BARS)].date, end }
}

export function periodLabel(bars) {
  if (!bars.length) return ''
  return `${bars[0].date} ~ ${bars[bars.length - 1].date} · ${bars.length}거래일`
}
