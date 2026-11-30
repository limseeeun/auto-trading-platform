import { useRef, useState } from 'react'
import { OctagonX, TriangleAlert } from 'lucide-react'
import { api } from '../../api.js'
import { fmtTime } from '../../format.js'
import ConfirmDialog from './ConfirmDialog.jsx'
import { FAILED_CANCEL_NOTE, killSwitchSummary, useKillSwitch } from './killSwitch.js'
import { apiErrorText } from './orderErrors.js'
import './KillSwitch.css'

// 취소하지 못한 주문 목록 (그 주문은 살아 있을 수 있어 눈에 띄게 보여 준다)
function FailedCancels({ failed }) {
  if (!failed?.length) return null
  return (
    <div className="ks-failed" role="alert">
      <p><TriangleAlert size={15} aria-hidden="true" /> {FAILED_CANCEL_NOTE}</p>
      <ul>
        {failed.map((f) => (
          <li key={f.orderId}><b className="num">주문 #{f.orderId}</b> {f.message}</li>
        ))}
      </ul>
    </div>
  )
}

// 헤더의 빨간 긴급 정지 버튼 → 확인 창("미체결 주문도 취소" 기본 켜짐) → 결과 창
export function KillSwitchButton() {
  const ks = useKillSwitch()
  const [confirming, setConfirming] = useState(false)
  const [cancelOrders, setCancelOrders] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)
  const sendingRef = useRef(false)

  const open = () => {
    setCancelOrders(true)
    setError(null)
    setConfirming(true)
  }
  const close = () => !sendingRef.current && setConfirming(false)

  const confirm = async () => {
    if (sendingRef.current) return
    sendingRef.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await api.killSwitchOn(cancelOrders)
      const summary = killSwitchSummary(res, cancelOrders)
      ks.setStatus(res)
      ks.setResult(summary)
      setConfirming(false)
      setResult(summary)
    } catch (e) {
      setError(apiErrorText(e) || '긴급 정지하지 못했어요. 다시 시도하세요')
    } finally {
      sendingRef.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={`btn ks-btn ${ks.active ? 'on' : ''}`}
        onClick={open}
        disabled={ks.active}
        title={ks.active ? '이미 긴급 정지 중이에요. 화면 위 띠에서 해제할 수 있어요' : '모든 자동매매를 멈추고 실거래를 꺼요'}
      >
        <OctagonX size={16} aria-hidden="true" />
        {ks.active ? '긴급 정지 중' : '긴급 정지'}
      </button>

      <ConfirmDialog
        open={confirming}
        title="긴급 정지할까요?"
        tone="danger"
        confirmLabel="긴급 정지"
        busy={busy}
        error={error}
        onConfirm={confirm}
        onCancel={close}
      >
        <div className="ks-confirm">
          <p className="ks-lead">모든 자동매매를 멈추고 실거래를 끕니다.</p>
          <ul className="ks-list">
            <li>내 전략을 모두 꺼요 (가상계좌·실거래 모두)</li>
            <li>실거래(키움)를 꺼요. 다시 주문하려면 해제 뒤 실거래를 다시 활성화해야 해요</li>
            <li>가상계좌 직접 주문은 계속 할 수 있어요</li>
          </ul>
          <label className="ks-check">
            <input type="checkbox" checked={cancelOrders} onChange={(e) => setCancelOrders(e.target.checked)} disabled={busy} />
            <span>미체결 주문도 취소 <small>(가상계좌 + 키움)</small></span>
          </label>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!result}
        title="긴급 정지했어요"
        tone="plain"
        confirmLabel="확인"
        cancelLabel={null}
        onConfirm={() => setResult(null)}
        onCancel={() => setResult(null)}
      >
        {result && (
          <div className="ks-result">
            <ul className="ks-list">
              {result.lines.map((line) => <li key={line}>{line}</li>)}
            </ul>
            <FailedCancels failed={result.failed} />
          </div>
        )}
      </ConfirmDialog>
    </>
  )
}

// 긴급 정지 중 헤더 아래 고정 띠 + 해제 버튼
export function KillSwitchBanner() {
  const ks = useKillSwitch()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const sendingRef = useRef(false)

  if (!ks.active) return null
  const failed = ks.lastResult?.failed ?? []

  const release = async () => {
    if (sendingRef.current) return
    sendingRef.current = true
    setBusy(true)
    setError(null)
    try {
      ks.setStatus(await api.killSwitchOff())
      ks.setResult(null)
      setConfirming(false)
    } catch (e) {
      setError(apiErrorText(e) || '해제하지 못했어요. 다시 시도하세요')
    } finally {
      sendingRef.current = false
      setBusy(false)
    }
  }

  return (
    <div className="ks-band" role="status">
      <div className="ks-band-main">
        <OctagonX size={18} aria-hidden="true" />
        <b>긴급 정지 중</b>
        <span className="ks-band-text">
          자동매매와 실거래가 모두 멈춰 있어요{ks.activatedAt ? ` · ${fmtTime(ks.activatedAt)}부터` : ''}
        </span>
        <button type="button" className="btn ks-release" onClick={() => (setError(null), setConfirming(true))}>해제</button>
      </div>
      {failed.length > 0 && (
        <p className="ks-band-failed">
          <TriangleAlert size={14} aria-hidden="true" />
          취소하지 못한 주문 {failed.length}건: {failed.map((f) => `#${f.orderId}`).join(', ')} · 아직 살아 있을 수 있으니 확인하세요
        </p>
      )}

      <ConfirmDialog
        open={confirming}
        title="긴급 정지를 해제할까요?"
        tone="plain"
        confirmLabel="해제하기"
        busy={busy}
        error={error}
        onConfirm={release}
        onCancel={() => !sendingRef.current && setConfirming(false)}
      >
        <div className="ks-confirm">
          <p className="ks-lead">해제해도 전략은 꺼진 채로 남아요. 하나씩 다시 켜야 해요.</p>
          <ul className="ks-list">
            <li>실거래도 꺼진 채로 남아요. 실거래 설정에서 다시 활성화해야 주문이 나가요</li>
          </ul>
        </div>
      </ConfirmDialog>
    </div>
  )
}
