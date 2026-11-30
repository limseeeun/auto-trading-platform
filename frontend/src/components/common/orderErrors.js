// API 에러 코드 → 사용자 문장 (단위 테스트 대상)
// 명세: docs/api-spec-trading-core.md 0번 에러 코드 표, 3번 정정, 5-2 block_code, 6번 긴급 정지
import { fmtNum } from '../../format.js'
import { blockReason, errText } from '../realtrading/logic.js'
import { nextOpenText } from './market.js'

export const KILL_SWITCH_TEXT = '긴급 정지 중이라 할 수 없어요. 화면 위 빨간 띠에서 긴급 정지를 먼저 해제하세요'

// err: api.js가 던진 Error (code·data가 있으면 코드별 문장, 없으면 서버 문장 그대로)
export function apiErrorText(err) {
  const code = err?.code
  const d = err?.data ?? {}
  switch (code) {
    case 'KILL_SWITCH_ACTIVE':
      return KILL_SWITCH_TEXT
    case 'ORDER_NOT_MODIFIABLE':
      return '이미 체결·취소·정정된 주문이라 바꿀 수 없어요. 주문 목록을 새로 불러왔어요'
    case 'MODIFY_QTY_INCREASE':
      return d.max_quantity != null
        ? `수량은 남은 ${fmtNum(d.max_quantity)}주까지만 정정할 수 있어요. 수량을 늘리려면 새로 주문하세요`
        : '수량은 줄이기만 할 수 있어요. 수량을 늘리려면 새로 주문하세요'
    case 'MARKET_CLOSED': {
      const next = nextOpenText(d.next_open_at)
      return `지금은 장이 열려 있지 않아 주문할 수 없어요${next ? ` · ${next}` : ''}`
    }
    case 'PRICE_ABOVE_UPPER_LIMIT':
      return d.upper_limit ? `상한가(${fmtNum(d.upper_limit)}원)보다 높게 주문할 수 없어요` : '상한가보다 높게 주문할 수 없어요'
    case 'PRICE_BELOW_LOWER_LIMIT':
      return d.lower_limit ? `하한가(${fmtNum(d.lower_limit)}원)보다 낮게 주문할 수 없어요` : '하한가보다 낮게 주문할 수 없어요'
    case 'ORDER_IN_PROGRESS':
      return '앞서 보낸 같은 주문을 아직 처리하고 있어요. 잠시 뒤 주문 목록에서 결과를 확인하세요'
    case 'IDEMPOTENCY_CONFLICT':
      return '주문 내용이 바뀌어 다시 보내야 해요. 창을 닫고 다시 시도하세요'
    default:
      break
  }
  // 위험 제한 (정정 API는 block_code를 대문자 code로 보낸다): 사유 + 서버 문장(예: "매수 후 42% > 30%")
  const reason = blockReason(code)
  if (reason) {
    const detail = err?.message && err.message !== code ? err.message : null
    return detail && detail !== reason ? `${reason} · ${detail}` : reason
  }
  return errText(err)
}
