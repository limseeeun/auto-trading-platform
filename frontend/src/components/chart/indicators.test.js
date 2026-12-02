import { describe, expect, it } from 'vitest'
import {
  DEFAULT_INDICATORS, bollinger, computeAll, ema, macd, normalizeSelection, paneLayout, rsi, sma, stochastic, toLine,
  toggleIndicator,
} from './indicators.js'

const close = (v, d = 5) => Math.round(v * 10 ** d) / 10 ** d

describe('sma·ema', () => {
  it('단순 이동평균: 앞부분은 null', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4])
  })
  it('지수 이동평균: 첫 값은 단순 평균, 그 뒤 2/(n+1) 가중', () => {
    const e = ema([1, 2, 3, 4, 5], 3)
    expect(e.slice(0, 2)).toEqual([null, null])
    expect(e[2]).toBe(2)
    expect(e[3]).toBe(3) // 4*0.5 + 2*0.5
    expect(e[4]).toBe(4)
  })
  it('null이 앞에 있으면 첫 숫자부터', () => {
    expect(ema([null, null, 2, 4, 6], 2)).toEqual([null, null, null, 3, 5])
  })
})

describe('bollinger', () => {
  it('값이 같으면 밴드 폭 0, 아니면 표준편차 2배', () => {
    const flat = bollinger([5, 5, 5], 3, 2)
    expect(flat.upper[2]).toBe(5)
    expect(flat.lower[2]).toBe(5)
    const b = bollinger([1, 2, 3], 3, 2)
    const sd = Math.sqrt(2 / 3)
    expect(close(b.upper[2])).toBe(close(2 + 2 * sd))
    expect(close(b.lower[2])).toBe(close(2 - 2 * sd))
  })
})

describe('rsi', () => {
  it('계속 오르면 100, 계속 내리면 0, 데이터가 모자라면 전부 null', () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i)
    expect(rsi(up, 14)[14]).toBe(100)
    expect(rsi([...up].reverse(), 14).at(-1)).toBe(0)
    expect(rsi([1, 2, 3], 14).every((v) => v === null)).toBe(true)
  })
  it('오르내림이 같으면 50 근처', () => {
    const zig = Array.from({ length: 40 }, (_, i) => (i % 2 ? 101 : 100))
    expect(Math.abs(rsi(zig, 14).at(-1) - 50)).toBeLessThan(5)
  })
})

describe('macd', () => {
  it('일정하게 오르면 MACD > 0, 히스토그램 = MACD − 시그널', () => {
    const v = Array.from({ length: 60 }, (_, i) => 100 + i)
    const m = macd(v)
    expect(m.line[24]).toBeNull()
    expect(m.line.at(-1)).toBeGreaterThan(0)
    expect(close(m.hist.at(-1))).toBe(close(m.line.at(-1) - m.signal.at(-1)))
  })
})

describe('stochastic', () => {
  it('최고가에서 마감하면 100, 최저가면 0', () => {
    const up = Array.from({ length: 20 }, (_, i) => ({ high: 10 + i, low: 9 + i, close: 10 + i }))
    expect(stochastic(up, 5, 3).k.at(-1)).toBe(100)
    const down = Array.from({ length: 20 }, (_, i) => ({ high: 30 - i, low: 29 - i, close: 29 - i }))
    expect(stochastic(down, 5, 3).k.at(-1)).toBe(0)
  })
})

describe('선택값', () => {
  it('모르는 id는 버리고 목록 순서로', () => {
    expect(normalizeSelection(['rsi', 'nope', 'ma5'])).toEqual(['ma5', 'rsi'])
    expect(normalizeSelection(null)).toEqual(DEFAULT_INDICATORS)
  })
  it('켜고 끄기', () => {
    expect(toggleIndicator(['ma5'], 'macd')).toEqual(['ma5', 'macd'])
    expect(toggleIndicator(['ma5', 'macd'], 'ma5')).toEqual(['macd'])
  })
})

describe('paneLayout', () => {
  it('아래 칸이 없으면 가격이 전체, 있으면 칸마다 아래에 쌓인다', () => {
    expect(paneLayout(300, [], 90).panes).toEqual({})
    const l = paneLayout(480, ['rsi', 'macd'], 90)
    expect(l.separators).toEqual([300, 390])
    expect(l.panes.rsi.top).toBeLessThan(l.panes.macd.top)
    expect(l.price.bottom).toBeGreaterThan(180 / 480) // 가격은 아래 칸 위에만
  })
  it('칸이 많으면 전체 높이의 60%까지만', () => {
    const l = paneLayout(300, ['rsi', 'macd', 'stoch'], 120)
    expect(l.separators[0]).toBe(120)
  })
})

describe('computeAll·toLine', () => {
  it('켠 지표만 계산하고 null은 시리즈에서 뺀다', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({ date: `2024-01-${String(i + 1).padStart(2, '0')}`, close: 100 + i, high: 101 + i, low: 99 + i }))
    const all = computeAll(bars, ['ma5', 'rsi'])
    expect(Object.keys(all)).toEqual(['ma5', 'rsi'])
    const line = toLine(bars, all.ma5)
    expect(line).toHaveLength(26)
    expect(line[0]).toEqual({ time: '2024-01-05', value: 102 })
  })
})

describe('지표 설정값', async () => {
  const { DEFAULT_PARAMS, computeAll: compute, indicatorName, normalizeParams, paramError, sma: s } = await import('./indicators.js')
  it('저장값 정리: 없으면 기본값, 범위 밖은 자르고, 소수는 배수만', () => {
    expect(normalizeParams(null)).toEqual(DEFAULT_PARAMS)
    const p = normalizeParams({ bb: { period: 999, mult: '2.55' }, ma5: { period: 'x' }, rsi: { upper: 30 } })
    expect(p.bb).toEqual({ period: 100, mult: 2.6 })
    expect(p.ma5.period).toBe(5)
    expect(p.rsi.upper).toBe(50)
  })
  it('MACD는 단기 < 장기가 되게 고친다', () => {
    expect(normalizeParams({ macd: { fast: 30, slow: 20, signal: 9 } }).macd).toEqual({ fast: 30, slow: 31, signal: 9 })
  })
  it('입력 검사 문장', () => {
    expect(paramError('bb', 'mult', '', DEFAULT_PARAMS)).toMatch('숫자')
    expect(paramError('rsi', 'period', 1, DEFAULT_PARAMS)).toMatch('2~100')
    expect(paramError('macd', 'fast', 30, DEFAULT_PARAMS)).toMatch('짧아야')
    expect(paramError('bb', 'period', 10, DEFAULT_PARAMS)).toBeNull()
  })
  it('이름에 설정값이 들어간다', () => {
    const p = normalizeParams({ ma5: { period: 10 }, bb: { period: 30, mult: 2.5 } })
    expect(indicatorName('ma5', p)).toBe('10일선')
    expect(indicatorName('bb', p)).toBe('볼린저밴드(30, 2.5)')
    expect(indicatorName('macd', p)).toBe('MACD(12,26,9)')
  })
  it('계산에 설정값을 쓴다', () => {
    const bars = Array.from({ length: 40 }, (_, i) => ({ date: `d${i}`, close: 100 + (i % 7) }))
    const got = compute(bars, ['ma5', 'bb'], { ma5: { period: 10 }, bb: { period: 30, mult: 1 } })
    expect(got.ma5).toEqual(s(bars.map((b) => b.close), 10))
    expect(got.bb.mid[28]).toBeNull()
    expect(got.bb.mid[29]).not.toBeNull()
  })
})
