// 숫자 입력칸 표시·파싱 (단위 테스트 대상)
//   입력칸에는 '1,000,000'처럼 쉼표를 보여 주고, 폼 값은 쉼표 없는 숫자 문자열('1000000')로 저장한다
//   → 기존 검증(riskSettingsProblem)·dirty 판정(settingsDirty)·저장(toSettingsBody)은 Number(값)을 그대로 쓴다

// 입력 글자 → 숫자만 남긴 문자열. 앞자리 0은 지우고, 숫자가 없으면 ''
export function digitsOnly(text) {
  const digits = String(text ?? '').replace(/\D/g, '')
  if (!digits) return ''
  return digits.replace(/^0+(?=\d)/, '')
}

// 숫자(또는 숫자 문자열) → 천 단위 쉼표. 비었거나 숫자가 아니면 ''
export function withCommas(value) {
  if (value === '' || value == null) return ''
  const digits = typeof value === 'number' ? (Number.isFinite(value) ? String(Math.trunc(Math.abs(value))) : '') : digitsOnly(value)
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

// 쉼표 넣은 글자에서 숫자 n개 뒤의 커서 위치
export function caretAfterDigits(formatted, n) {
  if (n <= 0) return 0
  let seen = 0
  for (let i = 0; i < formatted.length; i += 1) {
    if (/\d/.test(formatted[i])) seen += 1
    if (seen === n) return i + 1
  }
  return formatted.length
}

// 사용자가 친 글자와 커서 → { digits: 저장할 값, text: 보여 줄 글자, caret: 다시 놓을 커서 }
// 커서 앞에 있던 숫자 개수를 유지해서 쉼표가 생기거나 사라져도 커서가 튀지 않게 한다
export function reformatWithCaret(raw, caret) {
  const rawText = String(raw ?? '')
  const rawDigits = rawText.replace(/\D/g, '')
  const digits = digitsOnly(rawText)
  const stripped = rawDigits.length - digits.length // 지운 앞자리 0 개수
  const before = rawText.slice(0, caret ?? rawText.length).replace(/\D/g, '').length
  const keep = Math.max(0, Math.min(digits.length, before - stripped))
  const text = withCommas(digits)
  return { digits, text, caret: caretAfterDigits(text, keep) }
}

// 금액 → 한국식 읽기 보조: 1000000 → '100만 원', 120000000 → '1억 2,000만 원', 12345 → '1만 2,345원'
export function koreanWon(value) {
  const digits = typeof value === 'number' ? withCommas(value).replace(/,/g, '') : digitsOnly(value)
  if (!digits) return ''
  let n = BigInt(digits)
  if (n === 0n) return '0원'
  const units = [[10n ** 12n, '조'], [10n ** 8n, '억'], [10n ** 4n, '만']]
  const parts = []
  for (const [size, label] of units) {
    const q = n / size
    if (q > 0n) parts.push(`${withCommas(q.toString())}${label}`)
    n %= size
  }
  if (n > 0n) parts.push(withCommas(n.toString()))
  const endsWithUnit = /[조억만]$/.test(parts[parts.length - 1])
  return `${parts.join(' ')}${endsWithUnit ? ' 원' : '원'}`
}
