import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

// 차트 크게 보기 창: 화면 대부분을 덮는 팝업. Esc·바깥 클릭·닫기 버튼으로 닫는다
export default function ChartModal({ open, title, onClose, children }) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => e.key === 'Escape' && onClose()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = overflow
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div className="ci-modal" role="dialog" aria-modal="true" aria-label={title ?? '차트 크게 보기'} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ci-modal-panel">
        <header className="ci-modal-head">
          <b>{title ?? '차트'}</b>
          <span className="muted small">휠: 확대·축소 · 끌기: 이동 · 더블클릭: 처음 보기로 · Esc: 닫기</span>
          <button type="button" className="ci-tool" onClick={onClose} aria-label="닫기"><X size={16} /></button>
        </header>
        <div className="ci-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
