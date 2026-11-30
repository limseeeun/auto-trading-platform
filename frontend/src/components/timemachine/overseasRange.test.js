import { describe, expect, it } from 'vitest'
import { backtestRange, periodLabel, sessionRange } from './overseasRange.js'

// 2024-01-01부터 하루씩 늘어나는 가짜 일봉 n개
const bars = (n) =>
  Array.from({ length: n }, (_, i) => ({
    date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
    close: 100 + i,
  }))

describe('해외주식 타임머신 기간', () => {
  it('3년치 일봉이면 직접 매매 기본 시작일은 약 1년 전이다', () => {
    const rows = bars(750)
    expect(sessionRange(rows)).toEqual({
      min: rows[60].date,
      max: rows[730].date,
      start: rows[750 - 252].date,
    })
  })

  it('일봉이 100개뿐이어도 고를 수 있는 범위 안에서 기본 시작일을 정한다', () => {
    const rows = bars(100)
    const range = sessionRange(rows)
    expect(range).toEqual({ min: rows[60].date, max: rows[80].date, start: rows[60].date })
    expect(range.min <= range.start && range.start <= range.max).toBe(true)
  })

  it('일봉이 부족하면 직접 매매 범위를 만들지 않는다', () => {
    expect(sessionRange(bars(79))).toBeNull()
    expect(sessionRange(bars(80))).not.toBeNull()
  })

  it('백테스트 기본 기간은 최근 약 1년이고 전체 기간을 함께 알려 준다', () => {
    const rows = bars(750)
    expect(backtestRange(rows)).toEqual({
      min: rows[0].date,
      max: rows[749].date,
      start: rows[750 - 252].date,
      end: rows[749].date,
    })
    const short = bars(30)
    expect(backtestRange(short).start).toBe(short[0].date)
    expect(backtestRange(bars(4))).toBeNull()
  })

  it('조회 가능 기간을 문구로 보여 준다', () => {
    const rows = bars(3)
    expect(periodLabel(rows)).toBe('2024-01-01 ~ 2024-01-03 · 3거래일')
    expect(periodLabel([])).toBe('')
  })
})
