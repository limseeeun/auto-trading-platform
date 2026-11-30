// 미체결 주문 정정 입력 검사 (단위 테스트 대상)
// 명세: docs/api-spec-trading-core.md 3번 — 가격은 바꿀 수 있고, 수량은 남은 수량 이하로 줄이기만
import { fmtNum } from '../../format.js'
import { tickSize } from '../education/practice/trade.js'
import { limitViolation } from './market.js'

export const MODIFY_UNCHANGED = '가격이나 수량을 바꿔 주세요'

// form: { price, quantity } (입력칸 값), order: { price, remaining }
// ctx: { limits: { upper, lower } | null, tick }
// 문제가 있으면 안내 문장, 없으면 null
export function checkModify(form, order, { limits = null, tick = null } = {}) {
  const price = Number(form.price)
  const qty = Number(form.quantity)
  const remaining = Number(order.remaining)
  if (form.quantity === '' || !Number.isInteger(qty) || qty < 1) return '수량은 1주 이상 정수로 입력하세요'
  if (qty > remaining) return `남은 수량(${fmtNum(remaining)}주)보다 많게 정정할 수 없어요. 수량을 늘리려면 새로 주문하세요`
  if (form.price === '' || !Number.isInteger(price) || price < 1) return '가격을 1원 이상 정수로 입력하세요'
  const v = limitViolation(price, limits)
  if (v) return v.kind === 'upper' ? `상한가(${fmtNum(v.limit)}원)보다 높게 주문할 수 없어요` : `하한가(${fmtNum(v.limit)}원)보다 낮게 주문할 수 없어요`
  const unit = tick || tickSize(price)
  if (price % unit !== 0) return `호가 단위(${fmtNum(unit)}원)에 맞춰 주세요`
  if (price === Number(order.price) && qty === remaining) return MODIFY_UNCHANGED
  return null
}

// 요청 본문: 가격과 수량을 함께 보낸다 (수량을 빼면 키움은 남은 수량 전부로 본다)
export const modifyBody = (form) => ({ price: Number(form.price), quantity: Number(form.quantity) })
