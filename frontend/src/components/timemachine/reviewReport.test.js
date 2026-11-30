import { describe, expect, it } from 'vitest'
import {
  clampScore, criteriaFromConfig, findingMarks, gaugeDash, gradeTone, isOverseas, linkFindings, moneyFormatter,
  reviewState, ruleCards, sameCriteria, severityLabel, tradeLine, validateCriteria,
} from './reviewReport.js'

const trades = [
  { date: '2024-04-26', side: 'buy', quantity: 10, price: 182000 },
  { date: '2024-04-30', side: 'buy', quantity: 5, price: 176000 },
  { date: '2024-05-15', side: 'sell', quantity: 15, price: 160000 },
]

describe('통화 표시', () => {
  it('해외 세션은 market 또는 currency로 판단', () => {
    expect(isOverseas({ market: 'overseas' })).toBe(true)
    expect(isOverseas({ market: 'domestic', currency: 'USD' })).toBe(true)
    expect(isOverseas({ market: 'domestic', currency: 'KRW' })).toBe(false)
    expect(isOverseas()).toBe(false)
  })
  it('달러는 $, 원은 원', () => {
    expect(moneyFormatter(true)(1234.5)).toBe('$1,234.50')
    expect(moneyFormatter(false)(182000)).toBe('182,000원')
  })
})

describe('점수·등급', () => {
  it('등급별 톤', () => {
    expect(gradeTone('좋음')).toBe('good')
    expect(gradeTone('보통')).toBe('fair')
    expect(gradeTone('개선 필요')).toBe('poor')
    expect(gradeTone('???')).toBe('fair')
  })
  it('점수는 0~100 정수로', () => {
    expect(clampScore(120)).toBe(100)
    expect(clampScore(-5)).toBe(0)
    expect(clampScore(62.4)).toBe(62)
    expect(clampScore(undefined)).toBe(0)
  })
  it('게이지 채움 길이', () => {
    const g = gaugeDash(50, 10)
    expect(g.filled).toBeCloseTo(Math.PI * 10)
    expect(gaugeDash(0, 10).filled).toBe(0)
    expect(gaugeDash(100, 10).filled).toBeCloseTo(g.circumference)
  })
  it('심각도 이름', () => {
    expect(severityLabel('high')).toBe('높음')
    expect(severityLabel('medium')).toBe('보통')
  })
})

describe('화면 상태', () => {
  it('매매 0건이면 empty', () => {
    expect(reviewState({ summary: { trades: 0 }, findings: [] })).toBe('empty')
    expect(reviewState(null)).toBe('empty')
  })
  it('지적 0건이면 clean, 있으면 findings', () => {
    expect(reviewState({ summary: { trades: 2 }, findings: [] })).toBe('clean')
    expect(reviewState({ summary: { trades: 2 }, findings: [{}] })).toBe('findings')
  })
})

describe('규칙 카드', () => {
  it('count 0이면 quiet', () => {
    const cards = ruleCards([{ rule: 'chase_buy', count: 1 }, { rule: 'news_chase', count: 0 }])
    expect(cards.map((c) => c.quiet)).toEqual([false, true])
  })
})

describe('지적 사항과 매매 연결', () => {
  const findings = [
    { rule: 'over_concentration', date: '2024-04-26', severity: 'medium', trade_index: 0, message: 'b' },
    { rule: 'stop_loss_ignored', date: '2024-05-08', severity: 'high', trade_index: 2, message: 'c' },
    { rule: 'chase_buy', date: '2024-04-26', severity: 'high', trade_index: 0, message: 'a' },
    { rule: 'stop_loss_ignored', date: '2024-05-20', severity: 'high', trade_index: null, message: 'd' },
  ]

  it('날짜순 정렬, 같은 날은 응답 순서 유지', () => {
    const linked = linkFindings(findings, trades)
    expect(linked.map((f) => f.message)).toEqual(['b', 'a', 'c', 'd'])
  })
  it('trade_index로 세션 매매를 붙이고, null이면 보유 중', () => {
    const linked = linkFindings(findings, trades)
    expect(linked[2].trade).toEqual({ date: '2024-05-15', side: 'sell', sideLabel: '매도', quantity: 15, price: 160000 })
    expect(linked[2].holding).toBe(false)
    expect(linked[3].trade).toBeNull()
    expect(linked[3].holding).toBe(true)
  })
  it('범위 밖 trade_index는 매매 없이', () => {
    const [f] = linkFindings([{ rule: 'chase_buy', date: '2024-01-01', severity: 'high', trade_index: 9 }], trades)
    expect(f.trade).toBeNull()
    expect(f.holding).toBe(false)
  })
  it('key는 서로 다르다', () => {
    const keys = linkFindings(findings, trades).map((f) => f.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
  it('매매 한 줄 요약', () => {
    const [f] = linkFindings(findings, trades)
    expect(tradeLine(f.trade)).toBe('2024-04-26 매수 10주 · 182,000원')
    expect(tradeLine({ date: '2024-04-26', side: 'buy', quantity: 3, price: 12.5 }, moneyFormatter(true))).toBe('2024-04-26 매수 3주 · $12.50')
    expect(tradeLine(null)).toBe('')
  })
})

describe('차트 표시 날짜', () => {
  it('같은 날은 하나로 묶고 높은 심각도', () => {
    const marks = findingMarks([
      { date: '2024-05-08', severity: 'medium' },
      { date: '2024-04-26', severity: 'medium' },
      { date: '2024-04-26', severity: 'high' },
    ])
    expect(marks).toEqual([
      { date: '2024-04-26', severity: 'high', count: 2 },
      { date: '2024-05-08', severity: 'medium', count: 1 },
    ])
  })
})

describe('기준 조정', () => {
  it('응답 config로 초깃값, 없으면 기본값', () => {
    expect(criteriaFromConfig({ stop_loss_pct: 10, concentration_pct: 30 })).toEqual({ stopLossPct: '10', concentrationPct: '30' })
    expect(criteriaFromConfig()).toEqual({ stopLossPct: '7', concentrationPct: '50' })
  })
  it('손절선 1~50, 집중 기준 1~100', () => {
    expect(validateCriteria({ stopLossPct: '7', concentrationPct: '50' })).toEqual({
      ok: true, values: { stopLossPct: 7, concentrationPct: 50 }, errors: {},
    })
    expect(validateCriteria({ stopLossPct: '1', concentrationPct: '100' }).ok).toBe(true)
    const bad = validateCriteria({ stopLossPct: '51', concentrationPct: '0' })
    expect(bad.ok).toBe(false)
    expect(Object.keys(bad.errors)).toEqual(['stopLossPct', 'concentrationPct'])
    expect(validateCriteria({ stopLossPct: '', concentrationPct: 'abc' }).ok).toBe(false)
  })
  it('기준이 응답 config와 같은지', () => {
    expect(sameCriteria({ stopLossPct: 7, concentrationPct: 50 }, { stop_loss_pct: 7.0, concentration_pct: 50.0 })).toBe(true)
    expect(sameCriteria({ stopLossPct: 5, concentrationPct: 50 }, { stop_loss_pct: 7, concentration_pct: 50 })).toBe(false)
  })
})
