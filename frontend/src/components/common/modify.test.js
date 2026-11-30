import { describe, expect, it } from 'vitest'
import { MODIFY_UNCHANGED, checkModify, modifyBody } from './modify.js'

const order = { price: 70000, remaining: 10 }
const limits = { upper: 91000, lower: 49000 }

describe('checkModify (정정 입력 검사)', () => {
  it('가격이나 수량을 줄이면 통과', () => {
    expect(checkModify({ price: 69900, quantity: 10 }, order, { limits, tick: 100 })).toBeNull()
    expect(checkModify({ price: 70000, quantity: 4 }, order, { limits, tick: 100 })).toBeNull()
    expect(checkModify({ price: '69900', quantity: '1' }, order, { limits })).toBeNull()
  })

  it('아무것도 안 바꾸면 안내', () => {
    expect(checkModify({ price: 70000, quantity: 10 }, order, { limits })).toBe(MODIFY_UNCHANGED)
  })

  it('수량: 1 이상 정수, 남은 수량 이하', () => {
    expect(checkModify({ price: 70000, quantity: 0 }, order)).toMatch('1주 이상')
    expect(checkModify({ price: 70000, quantity: '' }, order)).toMatch('1주 이상')
    expect(checkModify({ price: 70000, quantity: 2.5 }, order)).toMatch('1주 이상')
    expect(checkModify({ price: 70000, quantity: 11 }, order)).toMatch('남은 수량(10주)')
  })

  it('가격: 상한가·하한가 범위', () => {
    expect(checkModify({ price: 91100, quantity: 10 }, order, { limits })).toBe('상한가(91,000원)보다 높게 주문할 수 없어요')
    expect(checkModify({ price: 48900, quantity: 10 }, order, { limits })).toBe('하한가(49,000원)보다 낮게 주문할 수 없어요')
    expect(checkModify({ price: 91000, quantity: 10 }, order, { limits })).toBeNull()
  })

  it('가격: 호가 단위 (호가창 tick 우선, 없으면 표)', () => {
    expect(checkModify({ price: 69950, quantity: 10 }, order, { tick: 100 })).toMatch('호가 단위(100원)')
    expect(checkModify({ price: 69950, quantity: 10 }, order)).toMatch('호가 단위(100원)') // 표: 5만~20만 원은 100원 단위
    expect(checkModify({ price: 69950, quantity: 10 }, order, { tick: 50 })).toBeNull() // 호가창 tick이 더 촘촘하면 그 값
    expect(checkModify({ price: 30030, quantity: 10 }, { price: 30000, remaining: 10 })).toMatch('호가 단위(50원)')
  })

  it('가격: 빈칸·0', () => {
    expect(checkModify({ price: '', quantity: 5 }, order)).toMatch('가격')
    expect(checkModify({ price: 0, quantity: 5 }, order)).toMatch('가격')
  })
})

describe('modifyBody', () => {
  it('가격·수량을 숫자로', () => {
    expect(modifyBody({ price: '71500', quantity: '5' })).toEqual({ price: 71500, quantity: 5 })
  })
})
