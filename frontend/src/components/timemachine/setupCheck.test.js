import { describe, expect, it } from 'vitest'
import { backtestReady, tripReady } from './setupCheck.js'

const trip = { symbol: '005930', date: '2024-06-03', cash: 10000000, min: '2020-05-01', max: '2025-11-20' }

describe('tripReady (타임머신 출발 전 입력 검사)', () => {
  it('모두 채우면 출발할 수 있다', () => {
    expect(tripReady(trip)).toEqual({ ok: true })
    expect(tripReady({ ...trip, min: '', max: '' })).toEqual({ ok: true })
  })

  it('종목·시작일이 비면 막는다', () => {
    expect(tripReady({ ...trip, symbol: '' })).toEqual({ ok: false, reason: '종목을 골라 주세요' })
    expect(tripReady({ ...trip, date: '' })).toEqual({ ok: false, reason: '시작일을 골라 주세요' })
  })

  it('시작일이 고를 수 있는 범위를 벗어나면 막는다', () => {
    expect(tripReady({ ...trip, date: '2019-01-02' }).reason).toBe('시작일은 2020-05-01 이후로 골라 주세요')
    expect(tripReady({ ...trip, date: '2026-01-02' }).reason).toBe('시작일은 2025-11-20 이전으로 골라 주세요')
  })

  it('초기 자금이 0 이하이거나 비면 막는다', () => {
    for (const cash of [0, -1, '', 'abc']) expect(tripReady({ ...trip, cash }).reason).toBe('초기 자금은 0보다 커야 해요')
    expect(tripReady({ ...trip, cash: '100000' }).ok).toBe(true)
  })
})

const bt = { symbol: 'AAPL', start: '2024-01-02', end: '2025-06-30', initial_cash: 100000, take_profit_pct: '', stop_loss_pct: '' }

describe('backtestReady (백테스트 실행 전 입력 검사)', () => {
  it('모두 채우면 실행할 수 있고, 종료일은 비워도 된다', () => {
    expect(backtestReady(bt)).toEqual({ ok: true })
    expect(backtestReady({ ...bt, end: '' })).toEqual({ ok: true })
  })

  it('종목·시작일이 비면 막는다', () => {
    expect(backtestReady({ ...bt, symbol: '' }).reason).toBe('종목을 골라 주세요')
    expect(backtestReady({ ...bt, start: '' }).reason).toBe('시작일을 골라 주세요')
  })

  it('시작일이 종료일보다 늦으면 막는다', () => {
    expect(backtestReady({ ...bt, start: '2025-07-01' }).reason).toBe('시작일이 종료일보다 늦어요')
    expect(backtestReady({ ...bt, start: '2025-06-30' }).ok).toBe(true)
  })

  it('조회 가능한 기간(min~max)을 벗어나면 막는다', () => {
    const range = { min: '2023-01-03', max: '2025-06-30' }
    expect(backtestReady({ ...bt, ...range, start: '2022-12-30' }).reason).toBe('시작일은 2023-01-03 이후로 골라 주세요')
    expect(backtestReady({ ...bt, ...range, end: '2025-07-01' }).reason).toBe('종료일은 2025-06-30 이전으로 골라 주세요')
  })

  it('초기 자금이 0 이하면 막는다', () => {
    expect(backtestReady({ ...bt, initial_cash: 0 }).reason).toBe('초기 자금은 0보다 커야 해요')
  })

  it('익절·손절 %가 음수면 막고, 0과 빈칸은 허용한다', () => {
    expect(backtestReady({ ...bt, take_profit_pct: -5 }).reason).toBe('익절 %는 0 이상으로 입력해 주세요')
    expect(backtestReady({ ...bt, stop_loss_pct: '-1' }).reason).toBe('손절 %는 0 이상으로 입력해 주세요')
    expect(backtestReady({ ...bt, take_profit_pct: 0, stop_loss_pct: '3' }).ok).toBe(true)
  })
})
