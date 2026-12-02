import { describe, expect, it } from 'vitest'
import { addMonths, dayState, monthGrid, startMonth, yearsBetween } from './calendar.js'

describe('monthGrid', () => {
  it('2024년 8월: 목요일 시작, 5주', () => {
    const weeks = monthGrid({ y: 2024, m: 7 })
    expect(weeks).toHaveLength(5)
    expect(weeks[0].slice(0, 5)).toEqual([null, null, null, null, '2024-08-01'])
    expect(weeks.at(-1).filter(Boolean).at(-1)).toBe('2024-08-31')
    expect(weeks.every((w) => w.length === 7)).toBe(true)
  })
})

describe('addMonths·yearsBetween', () => {
  it('해를 넘긴다', () => {
    expect(addMonths({ y: 2024, m: 11 }, 1)).toEqual({ y: 2025, m: 0 })
    expect(addMonths({ y: 2024, m: 0 }, -1)).toEqual({ y: 2023, m: 11 })
  })
  it('기간 안의 연도', () => {
    expect(yearsBetween('2023-03-30', '2025-01-02')).toEqual([2023, 2024, 2025])
    expect(yearsBetween(null, '2025-01-01')).toEqual([])
  })
})

describe('dayState', () => {
  const opts = { tradingDays: new Set(['2024-08-05']), min: '2024-08-02', max: '2024-08-30' }
  it('거래일·휴장일·범위 밖', () => {
    expect(dayState('2024-08-05', opts)).toBe('open')
    expect(dayState('2024-08-04', opts)).toBe('closed')
    expect(dayState('2024-08-01', opts)).toBe('out')
    expect(dayState(null, opts)).toBe('blank')
  })
})

describe('startMonth', () => {
  it('두 달을 펼치면 마지막 달이 max를 넘지 않게 한 달 당긴다', () => {
    expect(startMonth('2024-11-20', { max: '2024-11-29', months: 2 })).toEqual({ y: 2024, m: 9 })
    expect(startMonth('2024-06-03', { max: '2024-11-29', months: 2 })).toEqual({ y: 2024, m: 5 })
    expect(startMonth('2023-01-05', { min: '2023-03-30' })).toEqual({ y: 2023, m: 2 })
  })
})
