import { describe, expect, it } from 'vitest'
import { toApiConditions } from '../../format.js'
import { CATEGORIES, LIVE_TEMPLATES, MAX_TICKS, longestPeriod, templateForm, templatePair } from './liveTemplates.js'

const NAMES = ['PRICE', 'SMA', 'EMA', 'RSI', 'BB_UPPER', 'BB_MIDDLE', 'BB_LOWER'] // backend strategy/schemas.py
const OPS = ['<', '<=', '>', '>=', 'cross_up', 'cross_down']
const isCross = (c) => c.op === 'cross_up' || c.op === 'cross_down'

describe('LIVE_TEMPLATES', () => {
  it('백테스트 라이브러리와 같은 9개 전략, id는 겹치지 않는다', () => {
    expect(LIVE_TEMPLATES.map((t) => t.id)).toEqual([
      'golden_cross', 'ma_20_60', 'macd_cross', 'ma20_breakout', 'bollinger_breakout',
      'rsi_reversal', 'rsi2_pullback', 'bollinger_rebound', 'trend_pullback',
    ])
  })
  it('설명·분류가 다 있고, 백엔드가 받는 지표·연산자만 쓴다', () => {
    for (const t of LIVE_TEMPLATES) {
      expect(CATEGORIES[t.category]).toBeTruthy()
      expect(t.how.length && t.good_for && t.weak_for && t.summary).toBeTruthy()
      for (const c of [...t.buy, ...t.sell]) {
        expect(OPS).toContain(c.op)
        expect(NAMES).toContain(c.left.name)
        if (typeof c.right === 'object') expect(NAMES).toContain(c.right.name)
      }
    }
  })
  it('매수·매도 모두 "돌파 순간" 조건을 하나 이상 가진다 (쿨다운마다 반복 주문 방지)', () => {
    for (const t of LIVE_TEMPLATES) {
      expect(t.buy.some(isCross)).toBe(true)
      expect(t.sell.some(isCross)).toBe(true)
    }
  })
  it('지표 기간은 엔진이 쓰는 최근 시세 수 안', () => {
    for (const t of LIVE_TEMPLATES) expect(longestPeriod(t)).toBeLessThanOrEqual(MAX_TICKS)
    expect(longestPeriod(LIVE_TEMPLATES.find((t) => t.id === 'rsi2_pullback'))).toBe(200)
  })
})

describe('templateForm', () => {
  const t = LIVE_TEMPLATES.find((x) => x.id === 'rsi2_pullback')
  it('폼에 불러온 조건을 다시 API 형식으로 바꾸면 원래 조건 그대로', () => {
    const f = templateForm(t, 'buy')
    expect(f.name).toBe('RSI(2) 단기 눌림목 매수')
    expect(toApiConditions(f.conditions)).toEqual(t.buy)
    expect(f.stop_loss_pct).toBe(2)
    expect(f.take_profit_pct).toBe('')
  })
  it('매도나 키움 계좌에는 익절·손절을 채우지 않는다', () => {
    expect(templateForm(t, 'sell').stop_loss_pct).toBe('')
    expect(templateForm(t, 'buy', 'kiwoom').stop_loss_pct).toBe('')
  })
})

describe('templatePair', () => {
  const t = LIVE_TEMPLATES.find((x) => x.id === 'ma20_breakout')
  const base = { symbol: '005930', quantity: '5', cooldown_sec: '120', account: 'paper' }
  it('매수 → 매도 한 쌍, 모의 매수에만 익절·손절', () => {
    const [buy, sell] = templatePair(t, base)
    expect(buy).toMatchObject({ name: '20 평균선 돌파 매수', side: 'buy', symbol: '005930', quantity: 5, cooldown_sec: 120, account: 'paper', take_profit_pct: 3, stop_loss_pct: 1.5 })
    expect(sell).toMatchObject({ name: '20 평균선 돌파 매도', side: 'sell', take_profit_pct: null, stop_loss_pct: null })
    expect(buy.conditions).toEqual(t.buy)
    expect(sell.conditions).toEqual(t.sell)
  })
  it('키움 실거래는 익절·손절 없이 (백엔드가 모의 주문만 지원)', () => {
    const [buy] = templatePair(t, { ...base, account: 'kiwoom' })
    expect(buy.account).toBe('kiwoom')
    expect(buy.take_profit_pct).toBeNull()
    expect(buy.stop_loss_pct).toBeNull()
  })
})
