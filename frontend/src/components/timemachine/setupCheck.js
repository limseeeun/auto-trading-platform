// 타임머신·백테스트 설정 폼 입력 검사 (단위 테스트 대상)
// 결과: { ok: true } 또는 { ok: false, reason: '버튼 아래에 보여 줄 한 줄 안내' }
// 날짜는 'YYYY-MM-DD' 문자열이라 문자열 비교로 앞뒤를 판단한다

const fail = (reason) => ({ ok: false, reason })
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const positive = (v) => v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) > 0

function dateInRange(value, min, max, label) {
  if (!isDate(value)) return `${label}을 골라 주세요`
  if (min && value < min) return `${label}은 ${min} 이후로 골라 주세요`
  if (max && value > max) return `${label}은 ${max} 이전으로 골라 주세요`
  return null
}

// 직접 매매 타임머신: 종목·시작일(min~max)·초기 자금 > 0
export function tripReady({ symbol, date, cash, min, max }) {
  if (!symbol) return fail('종목을 골라 주세요')
  const dateError = dateInRange(date, min, max, '시작일')
  if (dateError) return fail(dateError)
  if (!positive(cash)) return fail('초기 자금은 0보다 커야 해요')
  return { ok: true }
}

// 백테스트: 종목·시작일(min~max)·종료일(비우면 최근까지, 있으면 시작일 이후)·초기 자금 > 0·익절·손절 % >= 0
export function backtestReady({ symbol, start, end, initial_cash, take_profit_pct, stop_loss_pct, min, max }) {
  if (!symbol) return fail('종목을 골라 주세요')
  const startError = dateInRange(start, min, max, '시작일')
  if (startError) return fail(startError)
  if (end) {
    const endError = dateInRange(end, min, max, '종료일')
    if (endError) return fail(endError)
    if (start > end) return fail('시작일이 종료일보다 늦어요')
  }
  if (!positive(initial_cash)) return fail('초기 자금은 0보다 커야 해요')
  for (const [value, label] of [[take_profit_pct, '익절'], [stop_loss_pct, '손절']]) {
    if (value === '' || value == null) continue
    if (!Number.isFinite(Number(value)) || Number(value) < 0) return fail(`${label} %는 0 이상으로 입력해 주세요`)
  }
  return { ok: true }
}
