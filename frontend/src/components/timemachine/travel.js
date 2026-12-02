// 타임머신 직접 매매(여러 종목) 화면의 순수 함수 (단위 테스트 대상)
import { fmtWon } from '../../format.js'
import { usd } from '../overseas/fx.js'

// 출발 화면의 '역사적 순간' (고를 수 있는 날짜 범위 밖이면 숨긴다)
// date는 사건 며칠 전 거래일: 그 일이 일어나기 전으로 돌아가 대응을 연습한다
export const MOMENTS = {
  domestic: [
    { date: '2024-06-03', title: '평범한 하루', desc: '큰 사건 없는 구간에서 기본기를 다져요' },
    { date: '2023-04-03', title: '2차전지 열풍', desc: '2차전지주가 가파르게 오르던 2023년 봄' },
    { date: '2024-07-29', title: '8월 급락 직전', desc: '8월 5일 코스피가 하루 8% 넘게 빠지기 일주일 전' },
    { date: '2024-11-25', title: '연말 정국 불안', desc: '12월 계엄 사태로 시장이 흔들리기 직전' },
    { date: '2025-03-31', title: '관세 충격', desc: '4월 미국 상호관세 발표로 세계 증시가 급락하기 직전' },
  ],
  overseas: [
    { date: '2024-07-15', title: 'AI 반도체 조정', desc: '7월 중순부터 AI·반도체 대형주가 크게 조정받던 시기' },
    { date: '2024-07-29', title: '8월 급락 직전', desc: '8월 5일 세계 증시가 함께 급락하기 일주일 전' },
    { date: '2024-11-04', title: '미국 대선 전날', desc: '11월 5일 대선 결과에 시장이 크게 반응하기 전' },
    { date: '2025-03-31', title: '관세 충격', desc: '4월 2일 상호관세 발표 뒤 미국 증시가 급락하기 직전' },
  ],
}

export const CASH_CHOICES = {
  domestic: [1_000_000, 5_000_000, 10_000_000, 50_000_000],
  overseas: [10_000, 50_000, 100_000, 500_000],
}

export const FEE = { domestic: 0.00015, overseas: 0.0025 }

export function momentsInRange(market, min, max) {
  return (MOMENTS[market] ?? []).filter((m) => (!min || m.date >= min) && (!max || m.date <= max))
}

export const moneyOf = (market) => (market === 'overseas' ? usd : fmtWon)

// 만 원 단위 짧은 표기: 10,000,000 → '1,000만', 50,000 → '$50k'
export function shortMoney(n, market) {
  if (market === 'overseas') return n >= 1000 ? `$${(n / 1000).toLocaleString('en-US')}k` : `$${n}`
  if (n >= 100_000_000) return `${(n / 100_000_000).toLocaleString('ko-KR')}억`
  return `${(n / 10_000).toLocaleString('ko-KR')}만`
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

// '2024-08-05' → { dots: '2024.08.05', weekday: '월요일' }
export function travelDate(iso) {
  if (!iso) return { dots: '-', weekday: '' }
  const d = new Date(`${iso}T00:00:00`)
  return { dots: iso.replaceAll('-', '.'), weekday: Number.isNaN(d.getTime()) ? '' : `${WEEKDAYS[d.getDay()]}요일` }
}

// 진행률(%): 출발일 0 → 마지막 거래일 100
export function progressPct(view) {
  if (!view) return 0
  const total = view.days_passed + view.days_left
  return total > 0 ? Math.round((view.days_passed / total) * 1000) / 10 : 100
}

// 날짜 범위 막대 위 선택한 날짜 위치(%)
export function datePosition(date, min, max) {
  const t = (s) => new Date(`${s}T00:00:00`).getTime()
  if (!date || !min || !max || min >= max) return null
  const pct = ((t(date) - t(min)) / (t(max) - t(min))) * 100
  return Number.isFinite(pct) ? Math.min(100, Math.max(0, Math.round(pct * 10) / 10)) : null
}

export const MARKET_TABS = [
  { key: 'all', label: '전체' },
  { key: 'watch', label: '담은 종목' },
  { key: 'held', label: '보유' },
]

export const MARKET_SORTS = [
  { key: 'change', label: '상승률' },
  { key: 'fall', label: '하락률' },
  { key: 'volume', label: '거래량 급증' },
  { key: 'week', label: '5일 수익률' },
]

const num = (v) => (Number.isFinite(v) ? v : -Infinity)

// 그날의 시장 목록: 탭으로 거르고 정렬 (값이 없는 종목은 뒤로)
export function marketRows(rows = [], tab = 'all', sort = 'change') {
  const picked = rows.filter((r) => (tab === 'held' ? r.held : tab === 'watch' ? r.watched : true))
  const key = {
    change: (r) => num(r.change_pct),
    fall: (r) => (Number.isFinite(r.change_pct) ? -r.change_pct : -Infinity),
    volume: (r) => num(r.volume_ratio),
    week: (r) => num(r.return_5d_pct),
  }[sort] ?? ((r) => num(r.change_pct))
  return [...picked].sort((a, b) => key(b) - key(a))
}

// 현금 비율(0~1)만큼 살 수 있는 수량 (수수료 포함)
export function qtyForRatio(cash, price, fee, ratio) {
  if (!(price > 0) || !(cash > 0)) return 0
  return Math.max(0, Math.floor((cash * ratio) / (price * (1 + fee))))
}

// 자산 구성 막대: 평가금액 큰 4종목 + 나머지 '기타' + 현금 (합계 100)
export function allocation(account, top = 4) {
  if (!account || !(account.equity > 0)) return []
  const pct = (v) => Math.round((v / account.equity) * 1000) / 10
  const rows = [...(account.positions ?? [])].sort((a, b) => b.value - a.value)
  const out = rows.slice(0, top).map((p) => ({ key: p.symbol, label: p.name, pct: pct(p.value) }))
  const rest = rows.slice(top).reduce((s, p) => s + p.value, 0)
  if (rest > 0) out.push({ key: 'etc', label: '기타', pct: pct(rest) })
  out.push({ key: 'cash', label: '현금', pct: pct(account.cash), cash: true })
  return out.filter((s) => s.pct > 0)
}

// 여행 일지: 매매를 날짜별로 묶어 최근 날짜부터
export function journal(trades = []) {
  const days = new Map()
  trades.forEach((t, i) => {
    if (!days.has(t.date)) days.set(t.date, [])
    days.get(t.date).push({ ...t, index: i })
  })
  return [...days.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, items]) => ({ date, items: items.reverse() }))
}

// 종목을 고르지 않고 출발할 때 거래일 달력으로 쓰는 시장 대표 종목 (백엔드 CALENDAR_SYMBOL과 같다)
export const CALENDAR_SYMBOL = { domestic: '005930', overseas: 'AAPL' }

export function tripCounts(trips = []) {
  return {
    active: (trips ?? []).filter((t) => t.status === 'active').length,
    finished: (trips ?? []).filter((t) => t.status === 'finished').length,
  }
}

// 타임머신 시간: 모든 주문이 그날 종가로 체결되므로 '장 마감' 시각에 서 있다
export function marketClock(market = 'domestic') {
  return market === 'overseas'
    ? { time: '16:00', label: '뉴욕 장 마감', hint: '미국 정규장 마감(뉴욕 시간) 기준 · 주문은 이 시각 종가로 체결돼요' }
    : { time: '15:30', label: '장 마감', hint: '한국거래소 정규장 마감 기준 · 주문은 이 시각 종가로 체결돼요' }
}
