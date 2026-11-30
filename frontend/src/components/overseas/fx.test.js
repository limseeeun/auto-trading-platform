import { describe, expect, it } from 'vitest'
import { fxAdvice, rateChange, rateText, signedUsd, signedWon, totalAssetsWon, usd, won } from './fx.js'

const fx = { usd_krw: 1400, base_rate: 1300, total_assets_krw: 140136500 }

describe('해외주식 원화 환산 표시', () => {
  it('원화 금액과 손익을 표시한다', () => {
    expect(won(140136500)).toBe('140,136,500원')
    expect(won(null)).toBe('-')
    expect(signedWon(100000)).toBe('+100,000원')
    expect(signedWon(-2500.4)).toBe('-2,500원')
    expect(signedWon(0)).toBe('0원')
    expect(signedWon(undefined)).toBe('-')
    expect(rateText(1380.25)).toBe('1,380.25원')
    expect(rateText(1385.5)).toBe('1,385.50원')
    expect(rateText(1385)).toBe('1,385.00원')
    expect(rateText(null)).toBe('-')
  })

  it('달러 금액은 소수 2자리 고정, 천 단위 구분', () => {
    expect(usd(100000)).toBe('$100,000.00')
    expect(usd(123.4)).toBe('$123.40')
    expect(usd(123.456)).toBe('$123.46')
    expect(usd(-12.3)).toBe('-$12.30')
    expect(usd(0)).toBe('$0.00')
    expect(usd(null)).toBe('-')
    expect(usd(undefined)).toBe('-')
  })

  it('달러 손익은 부호를 붙인다', () => {
    expect(signedUsd(12.3)).toBe('+$12.30')
    expect(signedUsd(-12.3)).toBe('-$12.30')
    expect(signedUsd(1234.5)).toBe('+$1,234.50')
    expect(signedUsd(0)).toBe('$0.00')
    expect(signedUsd(null)).toBe('-')
  })

  it('백엔드가 계산한 원화 환산 총자산을 우선 쓴다', () => {
    expect(totalAssetsWon({ total_assets: 100097.5, fx }, 1390)).toBe(140136500)
  })

  it('백엔드 값이 없으면 현재 환율로 환산하고, 환율도 없으면 비운다', () => {
    expect(totalAssetsWon({ total_assets: 100000, fx: null }, 1400)).toBe(140000000)
    expect(totalAssetsWon({ total_assets: 100000, fx: null }, null)).toBeNull()
    expect(totalAssetsWon(null, 1400)).toBeNull()
  })

  it('시작 환율 대비 변화를 계산한다', () => {
    expect(rateChange(fx)).toEqual({ from: 1300, to: 1400, diff: 100, pct: (100 / 1300) * 100 })
    expect(rateChange(null)).toBeNull()
    expect(rateChange({ usd_krw: 1400, base_rate: null })).toBeNull()
  })

  it('환율 변화를 초보자용 문구로 설명한다', () => {
    expect(fxAdvice(fx)).toContain('달러 가치가 올라서')
    expect(fxAdvice({ usd_krw: 1250, base_rate: 1300 })).toContain('달러 가치가 내려서')
    expect(fxAdvice({ usd_krw: 1300, base_rate: 1300 })).toContain('환차손익이 없어요')
    expect(fxAdvice(null)).toContain('환율을 확인할 수 없어')
  })
})
