import { useEffect, useRef, useState } from 'react'
import { fmtNum } from '../../format.js'
import ConfirmDialog from './ConfirmDialog.jsx'
import EnvBadge from './EnvBadge.jsx'
import { limitViolation, limitViolationFromError, newIdempotencyKey, priceLimits, sendWithKey } from './market.js'
import { MODIFY_UNCHANGED, checkModify, modifyBody } from './modify.js'
import { apiErrorText } from './orderErrors.js'
import './ModifyOrderModal.css'

// 미체결 주문 정정 창 (가상계좌·실거래 공통). order가 있을 때만 그린다
//   order: { id, symbol, name, side, price, remaining }
//   env: 'paper' | 'mock' | 'real' → 띠·배지
//   loadBook(symbol): 호가 조회 (상한가·하한가·호가 단위)
//   onSubmit(id, body, key): 정정 요청. 실패하면 throw → 창 안에 에러 표시
//   onStale(): 이미 체결·취소된 주문(ORDER_NOT_MODIFIABLE)일 때 목록 새로고침
//   onClose(): 창 닫기 (성공 후에도 호출)
export default function ModifyOrderModal({ order, env = 'paper', loadBook, onSubmit, onStale, onClose }) {
  const [form, setForm] = useState({ price: order.price ?? '', quantity: order.remaining })
  const [book, setBook] = useState(null)
  const [serverLimit, setServerLimit] = useState(null) // 서버가 가격 제한 에러로 알려 준 { kind, limit, price }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  // 창이 열릴 때 키를 만들고, 같은 내용으로 다시 보내면 같은 키. 내용을 바꾸면 새 키 (명세 4번)
  const keyRef = useRef(newIdempotencyKey())
  const sendingRef = useRef(false)

  useEffect(() => {
    let alive = true
    loadBook?.(order.symbol).then((b) => alive && setBook(b)).catch(() => {})
    return () => {
      alive = false
    }
  }, [loadBook, order.symbol])

  const limits = priceLimits(book)
  const tick = book?.tick || null
  const price = Number(form.price)
  const violation = limitViolation(price, limits) ?? (serverLimit?.price === price ? serverLimit : null)
  const problem = checkModify(form, order, { limits, tick })

  const change = (patch) => {
    if (sendingRef.current) return
    keyRef.current = newIdempotencyKey()
    setError(null)
    setForm((f) => ({ ...f, ...patch }))
  }
  const toInt = (v) => (v === '' ? '' : Math.max(0, Math.floor(Number(v))))

  const close = () => {
    if (sendingRef.current) return
    onClose()
  }

  const submit = async () => {
    if (sendingRef.current || problem || violation) return
    sendingRef.current = true
    setBusy(true)
    setError(null)
    const body = modifyBody(form)
    try {
      await sendWithKey((key) => onSubmit(order.id, body, key), keyRef.current)
      sendingRef.current = false
      onClose()
      return
    } catch (e) {
      const v = limitViolationFromError(e)
      if (v) setServerLimit({ ...v, price: body.price })
      if (e?.code === 'ORDER_NOT_MODIFIABLE') onStale?.()
      setError(apiErrorText(e) || '정정하지 못했어요. 잠시 뒤 다시 시도하세요')
    }
    sendingRef.current = false
    setBusy(false)
  }

  const word = order.side === 'buy' ? '매수' : '매도'
  return (
    <ConfirmDialog
      open
      title="주문 정정"
      tone={env === 'real' ? 'real' : 'mock'}
      confirmLabel="정정 보내기"
      confirmDisabled={!!problem || !!violation}
      busy={busy}
      error={error}
      onConfirm={submit}
      onCancel={close}
    >
      <div className="cd-order mo-form">
        <div className="cd-order-head">
          <span className="cd-order-name">
            <b>{order.name ?? order.symbol}</b><small className="num">{order.symbol}</small>
          </span>
          <EnvBadge mode={env} />
        </div>
        <p className="cd-order-note">
          <span className={order.side}>{word}</span> 지정가 {fmtNum(order.price)}원 · 남은 수량 {fmtNum(order.remaining)}주
        </p>

        <label className="mo-field">
          <span>새 가격(원)</span>
          <input
            type="number"
            inputMode="numeric"
            autoFocus
            value={form.price}
            step={tick || undefined}
            min={limits?.lower ?? 1}
            max={limits?.upper ?? undefined}
            onChange={(e) => change({ price: toInt(e.target.value) })}
            aria-invalid={!!violation}
            className={violation ? 'mo-bad' : ''}
            disabled={busy}
          />
        </label>
        {limits && !violation && (
          <span className="mo-hint">하한가 {fmtNum(limits.lower)}원 ~ 상한가 {fmtNum(limits.upper)}원</span>
        )}
        {violation && (
          <button
            type="button"
            className="btn btn-ghost mo-fix"
            disabled={busy}
            onClick={() => (change({ price: violation.limit }), setServerLimit(null))}
          >
            {violation.kind === 'upper' ? '상한가' : '하한가'}({fmtNum(violation.limit)}원)로 맞추기
          </button>
        )}

        <label className="mo-field">
          <span>새 수량(주)</span>
          <input
            type="number"
            inputMode="numeric"
            value={form.quantity}
            min={1}
            max={order.remaining}
            onChange={(e) => change({ quantity: toInt(e.target.value) })}
            disabled={busy}
          />
        </label>
        <span className="mo-hint">수량은 줄이기만 할 수 있어요 (최대 {fmtNum(order.remaining)}주). 늘리려면 새로 주문하세요</span>

        {problem && <p className={`mo-problem ${problem === MODIFY_UNCHANGED ? 'quiet' : ''}`} role="status">{problem}</p>}
      </div>
    </ConfirmDialog>
  )
}
