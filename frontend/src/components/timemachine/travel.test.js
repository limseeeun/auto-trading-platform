import { describe, expect, it } from 'vitest'
import {
  allocation, datePosition, journal, marketRows, momentsInRange, progressPct, qtyForRatio, shortMoney, travelDate,
} from './travel.js'

describe('momentsInRange', () => {
  it('고를 수 있는 날짜 범위 안의 순간만 보여 준다', () => {
    const got = momentsInRange('domestic', '2024-01-01', '2024-12-31').map((m) => m.date)
    expect(got).toEqual(['2024-06-03', '2024-07-29', '2024-11-25'])
  })
  it('범위를 모르면 전부', () => {
    expect(momentsInRange('overseas').length).toBeGreaterThan(0)
  })
})

describe('travelDate', () => {
  it('점 표기와 요일', () => {
    expect(travelDate('2024-08-05')).toEqual({ dots: '2024.08.05', weekday: '월요일' })
    expect(travelDate(null).dots).toBe('-')
  })
})

describe('progressPct·datePosition', () => {
  it('지난 거래일 비율', () => {
    expect(progressPct({ days_passed: 0, days_left: 100 })).toBe(0)
    expect(progressPct({ days_passed: 25, days_left: 75 })).toBe(25)
    expect(progressPct({ days_passed: 10, days_left: 0 })).toBe(100)
  })
  it('범위 막대 위치는 0~100으로 자른다', () => {
    expect(datePosition('2024-01-01', '2024-01-01', '2024-01-11')).toBe(0)
    expect(datePosition('2024-01-06', '2024-01-01', '2024-01-11')).toBe(50)
    expect(datePosition('2030-01-01', '2024-01-01', '2024-01-11')).toBe(100)
    expect(datePosition('', '2024-01-01', '2024-01-11')).toBeNull()
  })
})

describe('marketRows', () => {
  const rows = [
    { symbol: 'A', change_pct: 1, volume_ratio: 5, return_5d_pct: -3, held: true, watched: true },
    { symbol: 'B', change_pct: -4, volume_ratio: 1, return_5d_pct: 9, held: false, watched: true },
    { symbol: 'C', change_pct: 6, volume_ratio: null, return_5d_pct: null, held: false, watched: false },
  ]
  const order = (...args) => marketRows(rows, ...args).map((r) => r.symbol)
  it('정렬: 상승률·하락률·거래량·5일 (값 없으면 뒤로)', () => {
    expect(order('all', 'change')).toEqual(['C', 'A', 'B'])
    expect(order('all', 'fall')).toEqual(['B', 'A', 'C'])
    expect(order('all', 'volume')).toEqual(['A', 'B', 'C'])
    expect(order('all', 'week')).toEqual(['B', 'A', 'C'])
  })
  it('탭: 담은 종목·보유', () => {
    expect(order('watch', 'change')).toEqual(['A', 'B'])
    expect(order('held', 'change')).toEqual(['A'])
  })
})

describe('qtyForRatio', () => {
  it('수수료를 포함해 내림', () => {
    expect(qtyForRatio(1_000_000, 10_000, 0.00015, 1)).toBe(99)
    expect(qtyForRatio(1_000_000, 10_000, 0, 0.5)).toBe(50)
    expect(qtyForRatio(0, 10_000, 0, 1)).toBe(0)
    expect(qtyForRatio(100, 0, 0, 1)).toBe(0)
  })
})

describe('allocation', () => {
  it('큰 종목 순 + 기타 + 현금', () => {
    const account = {
      equity: 1000, cash: 100,
      positions: [
        { symbol: 'a', name: 'A', value: 100 }, { symbol: 'b', name: 'B', value: 400 },
        { symbol: 'c', name: 'C', value: 300 }, { symbol: 'd', name: 'D', value: 100 },
      ],
    }
    expect(allocation(account, 2).map((p) => [p.label, p.pct])).toEqual([['B', 40], ['C', 30], ['기타', 20], ['현금', 10]])
  })
  it('현금만 있으면 현금 100%', () => {
    expect(allocation({ equity: 500, cash: 500, positions: [] })).toEqual([{ key: 'cash', label: '현금', pct: 100, cash: true }])
  })
})

describe('journal·shortMoney', () => {
  it('날짜별로 묶고 최근 날짜·최근 매매부터', () => {
    const days = journal([
      { date: '2024-01-02', symbol: 'A' }, { date: '2024-01-03', symbol: 'B' }, { date: '2024-01-03', symbol: 'C' },
    ])
    expect(days.map((d) => d.date)).toEqual(['2024-01-03', '2024-01-02'])
    expect(days[0].items.map((t) => [t.symbol, t.index])).toEqual([['C', 2], ['B', 1]])
  })
  it('짧은 금액 표기', () => {
    expect(shortMoney(10_000_000, 'domestic')).toBe('1,000만')
    expect(shortMoney(100_000_000, 'domestic')).toBe('1억')
    expect(shortMoney(50_000, 'overseas')).toBe('$50k')
  })
})

describe('tripCounts', () => {
  it('진행 중·끝낸 여행 수', async () => {
    const { tripCounts } = await import('./travel.js')
    expect(tripCounts([{ status: 'active' }, { status: 'finished' }, { status: 'active' }])).toEqual({ active: 2, finished: 1 })
    expect(tripCounts(null)).toEqual({ active: 0, finished: 0 })
  })
})

describe('marketClock', () => {
  it('국내 15:30, 해외 뉴욕 16:00', async () => {
    const { marketClock } = await import('./travel.js')
    expect(marketClock('domestic').time).toBe('15:30')
    expect(marketClock('overseas')).toMatchObject({ time: '16:00', label: '뉴욕 장 마감' })
  })
})
