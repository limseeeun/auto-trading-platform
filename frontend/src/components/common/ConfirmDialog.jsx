import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { FlaskConical, LoaderCircle, TriangleAlert, X } from 'lucide-react'
import './ConfirmDialog.css'

const BANDS = {
  real: { icon: TriangleAlert, text: '실거래 · 실제 돈이 움직여요' },
  mock: { icon: FlaskConical, text: '모의투자' },
}

// 확인 창 (주문 확인 등)
//   tone: 'mock'(보라 띠) | 'real'(빨간 띠) | 'danger'(띠 없이 빨간 확인 버튼) | 'plain'(띠 없이 보라 확인 버튼)
//   busy: 응답을 기다리는 중 → 확인·취소 버튼 잠금, Esc·바깥 클릭으로 닫히지 않음
//   error: 창 안에 빨간 글씨로 보여 줄 문장 (에러가 나도 창은 닫지 않는다)
//   confirmDisabled: 입력이 잘못됐을 때 확인 버튼만 잠금, cancelLabel: null이면 취소 버튼을 숨긴다 (결과 안내 창)
export default function ConfirmDialog({
  open, title, children, confirmLabel = '확인', tone = 'mock', busy = false, error = null, onConfirm, onCancel,
  confirmDisabled = false, cancelLabel = '취소',
}) {
  const confirmRef = useRef(null)
  const panelRef = useRef(null)
  const titleId = useId()
  const cancel = () => !busy && onCancel?.()
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel

  // 열릴 때 확인 버튼에 포커스, 닫히면 원래 있던 곳으로 되돌림
  useEffect(() => {
    if (!open) return undefined
    const before = document.activeElement
    confirmRef.current?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        cancelRef.current()
      } else if (e.key === 'Tab') {
        // 포커스가 창 밖으로 나가지 않게
        const items = panelRef.current?.querySelectorAll('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')
        if (!items?.length) return
        const first = items[0]
        const last = items[items.length - 1]
        if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus())
        else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus())
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (before instanceof HTMLElement) before.focus()
    }
  }, [open])

  if (!open) return null
  const band = BANDS[tone]
  const BandIcon = band?.icon

  return createPortal(
    <div className="cd-backdrop" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <div ref={panelRef} className={`cd-panel cd-${tone}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy}>
        {band && (
          <div className={`cd-band cd-band-${tone}`}>
            <BandIcon size={15} aria-hidden="true" />
            {band.text}
          </div>
        )}
        <div className="cd-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="cd-close" onClick={cancel} disabled={busy} aria-label="닫기">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="cd-body">{children}</div>
        {error && (
          <p className="cd-error" role="alert">{error}</p>
        )}
        <div className="cd-actions">
          {cancelLabel && <button type="button" className="btn" onClick={cancel} disabled={busy}>{cancelLabel}</button>}
          <button
            ref={confirmRef}
            type="button"
            className={`btn cd-confirm ${tone === 'mock' || tone === 'plain' ? 'btn-primary' : 'btn-buy'}`}
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
          >
            {busy && <LoaderCircle size={16} className="cd-spin" aria-hidden="true" />}
            {busy ? '보내는 중...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
