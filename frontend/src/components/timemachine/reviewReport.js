// 타임머신 거래 복기 리포트: 화면 표시용 계산·정렬·매매 연결·포맷 (순수 함수, 단위 테스트 대상)
// 응답 형식은 docs/review-report.md, backend/app/timemachine/review.py 참고
import { fmtNum, fmtWon } from '../../format.js'
import { usd } from '../overseas/fx.js'

// 기준 조정 범위 (백엔드 Query: stop_loss_pct 0 초과 50 이하, concentration_pct 0 초과 100 이하)
export const CRITERIA = {
  stopLossPct: { label: '손절선', min: 1, max: 50, fallback: 7 },
  concentrationPct: { label: '집중 기준', min: 1, max: 100, fallback: 50 },
}

// 해외 세션이면 달러, 국내면 원 (ManualTrading의 money와 같은 방식)
export const isOverseas = ({ market, currency } = {}) => market === 'overseas' || currency === 'USD'
export const moneyFormatter = (overseas) => (value) => (overseas ? usd(value) : fmtWon(value))

// 점수 등급 → 화면 톤 (주가 상승·하락 색과 겹치지 않게 ok/accent/warn 사용)
const GRADE_TONES = { 좋음: 'good', 보통: 'fair', '개선 필요': 'poor' }
export const gradeTone = (grade) => GRADE_TONES[grade] ?? 'fair'

const SEVERITY = { high: { label: '높음', rank: 2 }, medium: { label: '보통', rank: 1 } }
export const severityLabel = (severity) => SEVERITY[severity]?.label ?? '보통'
const severityRank = (severity) => SEVERITY[severity]?.rank ?? 0

export const sideLabel = (side) => (side === 'buy' ? '매수' : side === 'sell' ? '매도' : '-')

export const clampScore = (score) => Math.min(100, Math.max(0, Math.round(Number(score) || 0)))

// 원형 게이지: 둘레 대비 채울 길이
export function gaugeDash(score, radius) {
  const circumference = 2 * Math.PI * radius
  const filled = (clampScore(score) / 100) * circumference
  return { circumference, filled, dasharray: `${filled} ${circumference - filled}` }
}

// 화면 상태: 매매 없음 / 지적 사항 없음(축하) / 지적 사항 있음
export function reviewState(review) {
  if (!review?.summary || review.summary.trades === 0) return 'empty'
  if (!review.findings?.length) return 'clean'
  return 'findings'
}

// 규칙 카드: 응답 순서 그대로, count 0이면 흐리게
export const ruleCards = (rules = []) => rules.map((r) => ({ ...r, quiet: !r.count }))

// 지적 사항 + 해당 매매 연결 (trade_index → 세션 trades), 날짜순 (같은 날은 응답 순서 유지)
export function linkFindings(findings = [], trades = []) {
  return findings
    .map((f, order) => {
      const t = f.trade_index == null ? null : trades[f.trade_index]
      return {
        ...f,
        key: `${f.rule}-${f.date}-${f.trade_index ?? 'hold'}-${order}`,
        order,
        holding: f.trade_index == null,
        trade: t ? { date: t.date, side: t.side, sideLabel: sideLabel(t.side), quantity: t.quantity, price: t.price } : null,
      }
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order))
}

// 차트에 표시할 날짜 (같은 날 여러 건이면 가장 높은 심각도 하나)
export function findingMarks(findings = []) {
  const byDate = new Map()
  for (const f of findings) {
    const prev = byDate.get(f.date)
    if (!prev) byDate.set(f.date, { date: f.date, severity: f.severity, count: 1 })
    else {
      prev.count += 1
      if (severityRank(f.severity) > severityRank(prev.severity)) prev.severity = f.severity
    }
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1))
}

// 매매 한 줄 요약: "2024-04-26 매수 10주 · 182,000원"
export function tradeLine(trade, money = fmtWon) {
  if (!trade) return ''
  return `${trade.date} ${trade.sideLabel ?? sideLabel(trade.side)} ${fmtNum(trade.quantity)}주 · ${money(trade.price)}`
}

// 응답 config → 입력칸 초깃값 (문자열)
export function criteriaFromConfig(config) {
  return {
    stopLossPct: String(config?.stop_loss_pct ?? CRITERIA.stopLossPct.fallback),
    concentrationPct: String(config?.concentration_pct ?? CRITERIA.concentrationPct.fallback),
  }
}

// 입력값 검사 → { ok, values, errors }
export function validateCriteria(input) {
  const errors = {}
  const values = {}
  for (const [key, meta] of Object.entries(CRITERIA)) {
    const raw = input?.[key]
    const n = raw === '' || raw == null ? NaN : Number(raw)
    if (!Number.isFinite(n) || n < meta.min || n > meta.max) {
      errors[key] = `${meta.label}은 ${meta.min}~${meta.max}% 사이로 입력해 주세요`
    } else values[key] = n
  }
  return { ok: Object.keys(errors).length === 0, values, errors }
}

// 지금 보고 있는 기준이 기본값(응답 config)과 같은지
export const sameCriteria = (values, config) =>
  values.stopLossPct === Number(config?.stop_loss_pct) && values.concentrationPct === Number(config?.concentration_pct)
