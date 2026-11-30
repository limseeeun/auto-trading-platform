// 긴급 정지(킬 스위치) 상태 공유와 표시 계산 (단위 테스트 대상)
// 명세: docs/api-spec-trading-core.md 6번
import { createContext, useContext } from 'react'
import { fmtNum } from '../../format.js'

// App에서 상태를 들고, 헤더·띠·전략 목록·실거래 설정이 읽는다
//   { active, activatedAt, loaded, lastResult, setStatus(status), setResult(result), refresh() }
export const KillSwitchContext = createContext({
  active: false, activatedAt: null, loaded: false, lastResult: null,
  setStatus: () => {}, setResult: () => {}, refresh: () => {},
})
export const useKillSwitch = () => useContext(KillSwitchContext)

// GET/DELETE 응답, 켜기 응답, WebSocket 메시지 → { active, activatedAt }
export function toKillSwitchState(s) {
  const active = !!s?.active
  return { active, activatedAt: active ? s.activated_at ?? s.timestamp ?? null : null }
}

export const isKillSwitchMessage = (m) => m?.type === 'kill_switch' && typeof m.active === 'boolean'

// 켜기 응답 → 결과 창에 보여 줄 내용
//   lines: 한 일 요약, failed: 취소하지 못한 주문 [{ orderId, message }]
//   cancelRequested: "미체결 주문도 취소"를 골랐는지
export function killSwitchSummary(res, cancelRequested = true) {
  if (!res) return { lines: [], failed: [] }
  const lines = [`자동매매 전략 ${fmtNum(res.strategies_disabled ?? 0)}개를 껐어요`]
  if (res.kiwoom_disabled) lines.push('실거래(키움)를 껐어요')
  const c = res.cancelled
  if (cancelRequested && c) {
    const edu = c.edu ?? 0
    const kiwoom = c.kiwoom ?? 0
    lines.push(edu + kiwoom > 0
      ? `미체결 주문 ${fmtNum(edu + kiwoom)}건을 취소했어요 (가상계좌 ${fmtNum(edu)}건 · 키움 ${fmtNum(kiwoom)}건)`
      : '취소할 미체결 주문이 없었어요')
  } else {
    lines.push('미체결 주문은 그대로 두었어요')
  }
  const failed = (res.failed_cancels ?? []).map((f) => ({ orderId: f.order_id, message: f.message ?? '취소하지 못했어요' }))
  return { lines, failed }
}

export const FAILED_CANCEL_NOTE = '아래 주문은 취소하지 못해 아직 살아 있을 수 있어요. 주문 내역이나 키움 앱에서 꼭 확인하세요'
