// 해외주식 가상계좌의 원화 환산 표시
// account.fx: 백엔드가 계산한 계좌 전체 원화 환산 (환율을 못 받았으면 null)

const num = (n) => Math.round(n).toLocaleString('ko-KR')

export const won = (n) => (n == null ? '-' : `${num(n)}원`)

// 손익처럼 부호가 필요한 원화 금액
export const signedWon = (n) => (n == null ? '-' : `${n > 0 ? '+' : ''}${num(n)}원`)

// 소수 2자리 고정 + 천 단위 (환율·달러 공통)
const fixed2 = (n) => Number(n).toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const isNum = (n) => n != null && n !== '' && Number.isFinite(Number(n))

export const rateText = (rate) => (isNum(rate) ? `${fixed2(rate)}원` : '-')

// 달러 금액: $1,234.50 / 음수는 -$12.30
export const usd = (n) => (isNum(n) ? `${Number(n) < 0 ? '-' : ''}$${fixed2(Math.abs(Number(n)))}` : '-')

// 손익처럼 부호가 필요한 달러 금액: +$12.30 / -$12.30 / $0.00
export const signedUsd = (n) => (isNum(n) && Number(n) > 0 ? `+${usd(n)}` : usd(n))

// 원화 환산 총자산. 백엔드 값이 없으면 화면이 가진 현재 환율로 단순 환산한다
export function totalAssetsWon(account, usdKrw) {
  if (account?.fx) return account.fx.total_assets_krw
  if (account?.total_assets == null || !usdKrw) return null
  return Math.round(account.total_assets * usdKrw)
}

// 시작 환율 대비 현재 환율 변화
export function rateChange(fx) {
  if (!fx?.base_rate || !fx?.usd_krw) return null
  const diff = fx.usd_krw - fx.base_rate
  return { from: fx.base_rate, to: fx.usd_krw, diff, pct: (diff / fx.base_rate) * 100 }
}

// 환율이 올랐는지 내렸는지를 초보자용 한 줄로
export function fxAdvice(fx) {
  const change = rateChange(fx)
  if (!change) return '환율을 확인할 수 없어 원화 환산 손익은 잠시 표시하지 않아요.'
  if (Math.abs(change.diff) < 0.005) return '시작할 때와 환율이 같아서 환차손익이 없어요.'
  return change.diff > 0
    ? '달러 가치가 올라서, 주가가 그대로여도 원화로 보면 이익이에요.'
    : '달러 가치가 내려서, 주가가 그대로여도 원화로 보면 손해예요.'
}
