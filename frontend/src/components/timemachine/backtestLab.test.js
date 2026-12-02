import { describe, expect, it } from 'vitest'
import { toApiConditions, toFormCondition } from '../../format.js'
import { activePeriod, isEdited, periodRange, presetExits, presetsIn, sparkPoints } from './backtestLab.js'

const preset = {
  id: 'rsi2',
  category: 'reversal',
  buy_conditions: [
    { left: { name: 'PRICE' }, op: '>', right: { name: 'SMA', period: 200 } },
    { left: { name: 'RSI', period: 2 }, op: '<', right: 10 },
  ],
  sell_conditions: [{ left: { name: 'PRICE' }, op: '>', right: { name: 'SMA', period: 5 } }],
  defaults: { take_profit_pct: null, stop_loss_pct: 8, position_pct: 100 },
}
const formOf = (p) => ({
  buy: p.buy_conditions.map(toFormCondition), sell: p.sell_conditions.map(toFormCondition), ...presetExits(p),
})

describe('isEdited', () => {
  it('템플릿 그대로면 false, 조건·손절을 바꾸면 true', () => {
    const form = formOf(preset)
    expect(isEdited(form, preset, toApiConditions)).toBe(false)
    expect(isEdited({ ...form, stop_loss_pct: '5' }, preset, toApiConditions)).toBe(true)
    const buy = [...form.buy]
    buy[1] = { ...buy[1], rightValue: 5 }
    expect(isEdited({ ...form, buy }, preset, toApiConditions)).toBe(true)
    expect(isEdited(form, null, toApiConditions)).toBe(false)
  })
  it('권장 익절이 없으면 빈칸', () => {
    expect(presetExits(preset)).toEqual({ take_profit_pct: '', stop_loss_pct: 8, position_pct: 100 })
  })
})

describe('periodRange·activePeriod', () => {
  const range = { min: '2023-04-03', max: '2025-06-30' }
  it('마지막 일봉에서 거꾸로, min보다 앞이면 min', () => {
    expect(periodRange('6m', range)).toEqual({ start: '2024-12-30', end: '2025-06-30' })
    expect(periodRange('1y', range)).toEqual({ start: '2024-06-30', end: '2025-06-30' })
    expect(periodRange('all', range)).toEqual({ start: '2023-04-03', end: '2025-06-30' })
    expect(periodRange('2y', { ...range, min: '2024-01-02' }).start).toBe('2024-01-02')
  })
  it('지금 기간에 맞는 버튼', () => {
    expect(activePeriod({ start: '2024-06-30', end: '2025-06-30' }, range)).toBe('1y')
    expect(activePeriod({ start: '2024-06-29', end: '2025-06-30' }, range)).toBeNull()
  })
})

describe('presetsIn·sparkPoints', () => {
  it('분류로 거른다', () => {
    const list = [{ category: 'trend' }, { category: 'reversal' }]
    expect(presetsIn(list, 'all')).toHaveLength(2)
    expect(presetsIn(list, 'trend')).toEqual([{ category: 'trend' }])
  })
  it('최저 → 아래, 최고 → 위', () => {
    expect(sparkPoints([0, 10], 100, 20)).toBe('0,20 100,0')
    expect(sparkPoints([5, 5], 100, 20)).toBe('0,10 100,10')
    expect(sparkPoints([])).toBe('')
  })
})
