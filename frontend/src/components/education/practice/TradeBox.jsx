import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../api.js'
import { fmtNum, fmtTime, fmtWon } from '../../../format.js'
import StrategyPanel from '../../StrategyPanel.jsx'
import ConfirmDialog from '../../common/ConfirmDialog.jsx'
import EnvBadge from '../../common/EnvBadge.jsx'
import {
  clampPrice, limitViolation, limitViolationFromError, newIdempotencyKey, priceLimits, sendWithKey,
} from '../../common/market.js'
import ModifyOrderModal from '../../common/ModifyOrderModal.jsx'
import { errText, openOrderCancelable, openOrderModifiable } from '../../realtrading/logic.js'
import OrderBook from './OrderBook.jsx'
import { estimate, maxBuy, quickQty, stepPrice, tickSize, validPrice } from './trade.js'
import './TradeBox.css'

const TABS = [
  { key: 'buy', label: '매수' },
  { key: 'sell', label: '매도' },
  { key: 'auto', label: '자동매매' },
]

// 주문 영역: 매수·매도는 호가창을 보며 지정가/시장가 주문, 자동매매는 이 종목에 전략 등록
// 점선 밑줄 용어(data-explain)는 차트 아래 용어 설명 패널에 풀이가 나온다
// 가상계좌(Practice)와 실거래(RealTradingPage)가 같이 쓴다:
//   account: { available_cash, positions: [{symbol, quantity, sellable, avg_price}], open_orders: [{id, symbol, name, side, price, quantity, created_at}] }
//   loadBook: 호가 조회 함수, fallbackPrice: 호가를 못 받을 때 쓸 현재가
//   guard(side, qty, price): 주문 전 확인 (문제가 있으면 안내 문장 → 주문 버튼 꺼짐)
//   strategyAccount: 자동매매 탭 전략의 주문 계좌 ('paper' | 'kiwoom'), autoBlock: 자동매매를 못 쓰는 이유
//   onOrder(symbol, name, side, qty, opts, idempotencyKey): 주문을 보내는 함수. 실패하면 throw (확인 창 안에 에러 표시)
//   env: 주문이 나가는 곳 ('paper' 가상계좌 | 'mock' 키움 모의 | 'real' 키움 실전) → 확인 창의 띠·배지
//   onBook: 호가를 받을 때마다 호출 (상한가·하한가 배지용)
//   onModify(id, { price, quantity }, idempotencyKey): 미체결 주문 정정. 있으면 '정정' 버튼이 보인다. 실패하면 throw
//   onStale(): 정정하려던 주문이 이미 체결·취소됐을 때 목록 새로고침
//   confirmWarning(order): 주문 확인 창에 띄울 경고 문장 (예: 같은 종목·방향에 확인 중인 주문) 또는 null
export default function TradeBox({
  symbol, name, account, onOrder, onCancel, msg, symbols,
  loadBook, fallbackPrice = 0, guard, strategyAccount = 'paper', autoBlock = null,
  env = 'paper', onBook: onBookUpdate, onModify, onStale, confirmWarning,
}) {
  const [tab, setTab] = useState('buy')
  const [type, setType] = useState('limit')
  const [price, setPrice] = useState(null) // 지정가 (null이면 아직 호가를 못 받음)
  const [qty, setQty] = useState(1)
  const [now, setNow] = useState(0)
  const [tick, setTick] = useState(null) // 호가창이 알려 준 호가 단위
  const [limits, setLimits] = useState(null) // 호가창이 알려 준 { upper, lower }
  const [serverLimit, setServerLimit] = useState(null) // 서버가 가격 제한 에러로 알려 준 범위 { kind, limit, symbol, price }
  // 주문 확인 창: pending = 창을 열 때 고정한 주문 내용, keyRef = 그 주문의 Idempotency-Key
  const [pending, setPending] = useState(null)
  const [busy, setBusy] = useState(false)
  const [dialogError, setDialogError] = useState(null)
  const keyRef = useRef(null)
  const sendingRef = useRef(false)
  const [editing, setEditing] = useState(null) // 정정 창에 띄운 미체결 주문

  // 종목이 바뀌면 주문 가격은 새 호가를 받을 때 현재가로 다시 채운다
  useEffect(() => {
    setPrice(null)
    setNow(0)
    setTick(null)
    setLimits(null)
    setServerLimit(null)
  }, [symbol])

  const onBook = (book) => {
    setNow(book.price)
    setTick(book.tick)
    setLimits(priceLimits(book))
    setPrice((p) => p ?? book.price)
    onBookUpdate?.({ ...book, symbol: book.symbol ?? symbol })
  }

  const side = tab === 'sell' ? 'sell' : 'buy'
  const held = account?.positions.find((p) => p.symbol === symbol)
  const sellable = held?.sellable ?? held?.quantity ?? 0
  const cash = account?.available_cash ?? account?.cash ?? 0
  const current = now || fallbackPrice
  const orderPrice = type === 'market' ? current : price ?? 0
  const ctx = { cash, price: orderPrice, held: sellable }
  const est = estimate(side, orderPrice, qty)
  const unit = tick || tickSize(price || current || 1)
  const priceOk = type === 'market' || validPrice(orderPrice, tick)
  const mine = useMemo(() => (account?.open_orders ?? []).filter((o) => o.symbol === symbol), [account, symbol])
  const openPrices = useMemo(() => new Set(mine.map((o) => o.price)), [mine])
  const problem = guard?.(side, qty, orderPrice) ?? null
  // 지정가가 상한가·하한가를 벗어났는지 (호가창 값, 없으면 서버가 에러로 알려 준 값)
  const violation =
    type !== 'limit'
      ? null
      : limitViolation(price, limits) ??
        (serverLimit?.symbol === symbol && serverLimit.price === price ? serverLimit : null)

  // 호가를 못 받으면(실거래에서 키움 키가 없을 때 등) 현재가로 주문 가격을 채운다
  useEffect(() => {
    if (!now && fallbackPrice) setPrice((p) => p ?? fallbackPrice)
  }, [now, fallbackPrice])

  const step = (n) => setPrice((p) => clampPrice(stepPrice(p ?? current, n, tick), limits))

  // 주문 버튼 → 확인 창. 창이 열릴 때 키를 만들고, 확인·재시도는 같은 키를 쓴다
  const openConfirm = () => {
    keyRef.current = newIdempotencyKey()
    setDialogError(null)
    setPending({
      symbol, name, side, qty, type, price: orderPrice, est,
      opts: type === 'limit' ? { order_type: 'limit', price } : { order_type: 'market' },
    })
  }

  // 창을 닫으면 키를 버린다 (다음 주문은 새 키). 응답을 기다리는 동안은 닫지 않는다
  const closeConfirm = () => {
    if (sendingRef.current) return
    keyRef.current = null
    setPending(null)
    setDialogError(null)
  }

  const confirm = async () => {
    if (sendingRef.current || !pending) return
    sendingRef.current = true
    setBusy(true)
    setDialogError(null)
    try {
      const o = pending
      await sendWithKey((key) => onOrder(o.symbol, o.name, o.side, o.qty, o.opts, key), keyRef.current)
      keyRef.current = null // 성공하면 키를 버린다
      setPending(null)
    } catch (e) {
      const v = limitViolationFromError(e)
      if (v) setServerLimit({ ...v, symbol: pending.symbol, price: pending.opts.price })
      setDialogError(errText(e) || '주문하지 못했어요. 잠시 뒤 다시 시도하세요')
    } finally {
      sendingRef.current = false
      setBusy(false)
    }
  }

  // 상한가·하한가로 맞추기: 주문 내용이 바뀌므로 열려 있던 확인 창은 닫는다 (키도 버림)
  const fitToLimit = (v) => {
    setType('limit')
    setPrice(v.limit)
    setServerLimit(null)
    if (pending) closeConfirm()
  }
  const fitLabel = (v) => `${v.kind === 'upper' ? '상한가' : '하한가'}(${fmtNum(v.limit)}원)로 맞추기`
  const pendingViolation =
    pending && serverLimit?.symbol === pending.symbol && serverLimit.price === pending.opts.price ? serverLimit : null
  const pendingWarning = pending ? confirmWarning?.(pending) ?? null : null

  return (
    <section className="card trade-box">
      <div className="seg trade-tabs" role="tablist" aria-label="주문 종류">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={`${tab === t.key ? 'on' : ''} ${t.key}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'auto' ? (
        <div className="trade-auto">
          {autoBlock && <p className="msg-err small">{autoBlock}</p>}
          <StrategyPanel symbols={symbols} selected={symbol} selectedName={name} beginner fixedSymbol fixedAccount={strategyAccount} disabled={!!autoBlock} />
        </div>
      ) : (
        <div className="trade-split">
          <OrderBook symbol={symbol} load={loadBook} onPick={(p) => (setType('limit'), setPrice(p))} picked={type === 'limit' ? price : null} openPrices={openPrices} onBook={onBook} />

          <div className="order-form">
            <div className="seg small-seg order-type">
              <button className={type === 'limit' ? 'on' : ''} onClick={() => setType('limit')}>지정가</button>
              <button className={type === 'market' ? 'on' : ''} onClick={() => setType('market')}>시장가</button>
            </div>

            <label className="field">
              <span className="muted small"><span className="term" data-explain="tick">가격</span></span>
              {type === 'market' ? (
                <div className="price-input market">{current ? `${fmtNum(current)}원 (지금 가격)` : '-'}</div>
              ) : (
                <div className={`price-input ${violation ? 'tb-price-bad' : ''}`}>
                  <button type="button" aria-label="한 호가 내리기" onClick={() => step(-1)}>−</button>
                  <input
                    type="number"
                    value={price ?? ''}
                    step={unit}
                    min={limits?.lower ?? undefined}
                    max={limits?.upper ?? undefined}
                    onChange={(e) => setPrice(Math.max(0, Math.floor(Number(e.target.value))))}
                    aria-label="주문 가격"
                    aria-invalid={!!violation}
                  />
                  <button type="button" aria-label="한 호가 올리기" onClick={() => step(1)}>+</button>
                </div>
              )}
              {type === 'limit' && price > 0 && !priceOk && (
                <span className="msg-err small">호가 단위({fmtNum(unit)}원)에 맞춰 주세요</span>
              )}
              {type === 'limit' && limits && !violation && (
                <span className="muted small tb-limits">
                  하한가 {fmtNum(limits.lower)}원 ~ 상한가 {fmtNum(limits.upper)}원
                </span>
              )}
            </label>
            {violation && (
              <div className="tb-limit-warn">
                <span className="msg-err small">
                  {violation.kind === 'upper'
                    ? `상한가(${fmtNum(violation.limit)}원)보다 높게 주문할 수 없어요`
                    : `하한가(${fmtNum(violation.limit)}원)보다 낮게 주문할 수 없어요`}
                </span>
                <button type="button" className="btn btn-ghost" onClick={() => fitToLimit(violation)}>{fitLabel(violation)}</button>
              </div>
            )}

            <label className="field">
              <span className="muted small">수량</span>
              <div className="qty-row">
                <input type="number" min={1} value={qty} onChange={(e) => setQty(Math.max(0, Math.floor(Number(e.target.value))))} aria-label="수량" />
                <span>주</span>
              </div>
              <div className="qty-row">
                {[0.1, 0.25, 0.5, 1].map((r) => (
                  <button key={r} className="chip-btn" onClick={() => setQty(quickQty(side, r, ctx))}>
                    {r === 1 ? '최대' : `${r * 100}%`}
                  </button>
                ))}
              </div>
            </label>

            <p className="muted small">
              {side === 'buy'
                ? `주문 가능 ${fmtWon(cash)} · 최대 ${fmtNum(maxBuy(cash, orderPrice))}주`
                : `팔 수 있는 수량 ${fmtNum(sellable)}주${held ? ` · 평단 ${fmtNum(held.avg_price)}원` : ''}`}
            </p>
            {est && (
              <p className="estimate">
                {side === 'buy' ? '예상 결제 금액' : '예상 받을 금액'} <b className="num">{fmtWon(est.total)}</b>
                <small className="muted"> (<span className="term" data-explain="fee">수수료</span> {fmtWon(est.fee)})</small>
              </p>
            )}
            <p className="muted small term" data-explain={type === 'market' ? 'marketOrder' : 'limitOrder'}>
              {type === 'market'
                ? '지금 가격으로 바로 체결돼요'
                : side === 'buy'
                  ? '지금 가격 이상이면 바로 체결, 낮으면 가격이 내려올 때까지 기다려요'
                  : '지금 가격 이하면 바로 체결, 높으면 가격이 올라올 때까지 기다려요'}
            </p>
            <button
              className={`btn ${side === 'buy' ? 'btn-buy' : 'btn-sell'} order-go`}
              disabled={!orderPrice || !qty || !priceOk || !!violation || !!problem || busy}
              onClick={openConfirm}
            >
              {type === 'limit' && price ? `${fmtNum(price)}원 ` : ''}
              {fmtNum(qty)}주 {side === 'buy' ? '매수' : '매도'}
            </button>
            {problem && <p className="msg-err small">{problem}</p>}
            {msg && <p className={msg.ok ? 'msg-ok' : 'msg-err'}>{msg.text}</p>}
          </div>
        </div>
      )}

      <div className="open-orders">
        <div className="card-head"><h3><span className="term" data-explain="openOrders">미체결</span></h3><span className="muted small">{fmtNum(account?.open_orders?.length ?? 0)}건</span></div>
        {(account?.open_orders ?? []).length === 0 ? (
          <p className="empty small">걸어 둔 주문이 없어요</p>
        ) : (
          <table className="table">
            <tbody>
              {account.open_orders.map((o) => (
                <tr key={o.id} className={o.symbol === symbol ? 'active' : ''}>
                  <td className="muted num">{fmtTime(o.created_at)}</td>
                  <td>{o.name}</td>
                  <td className={o.side === 'buy' ? 'up' : 'down'}>{o.side === 'buy' ? '매수' : '매도'}</td>
                  <td className="r num">{fmtNum(o.price)}원</td>
                  <td className="r num">{fmtNum(o.quantity)}주</td>
                  <td className="r tb-row-actions">
                    {openOrderCancelable(o) ? (
                      <>
                        {onModify && openOrderModifiable(o) && <button className="btn btn-ghost small-btn" onClick={() => setEditing(o)}>정정</button>}
                        <button className="btn btn-ghost small-btn" onClick={() => onCancel(o.id)}>취소</button>
                      </>
                    ) : (
                      <span className="muted small" title="확인 중인 주문은 정정·취소할 수 없어요">-</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <ConfirmDialog
        open={!!pending}
        title="주문 확인"
        tone={env === 'real' ? 'real' : 'mock'}
        confirmLabel={pending ? `${pending.side === 'buy' ? '매수' : '매도'} 주문 보내기` : '주문 보내기'}
        busy={busy}
        error={dialogError}
        onConfirm={confirm}
        onCancel={closeConfirm}
      >
        {pending && (
          <div className="cd-order">
            <div className="cd-order-head">
              <span className="cd-order-name"><b>{pending.name}</b><small className="num">{pending.symbol}</small></span>
              <EnvBadge mode={env} />
            </div>
            <dl>
              <dt>주문</dt>
              <dd className={pending.side}>{pending.side === 'buy' ? '매수' : '매도'}</dd>
              <dt>방식</dt>
              <dd>{pending.type === 'limit' ? '지정가' : '시장가'}</dd>
              <dt>가격</dt>
              <dd>{pending.type === 'limit' ? `${fmtNum(pending.price)}원` : `시장가 (지금 ${fmtNum(pending.price)}원)`}</dd>
              <dt>수량</dt>
              <dd>{fmtNum(pending.qty)}주</dd>
              {pending.est && (
                <>
                  <dt>{pending.side === 'buy' ? '예상 결제 금액' : '예상 받을 금액'}</dt>
                  <dd className="total">{fmtWon(pending.est.total)}</dd>
                </>
              )}
            </dl>
            {pending.type === 'market' && <p className="cd-order-note">시장가는 체결 순간 가격에 따라 금액이 달라질 수 있어요</p>}
            {pendingWarning && <p className="tb-confirm-warn" role="alert">{pendingWarning}</p>}
            {pendingViolation && (
              <button type="button" className="btn btn-ghost cd-order-fix" onClick={() => fitToLimit(pendingViolation)} disabled={busy}>
                {fitLabel(pendingViolation)}
              </button>
            )}
          </div>
        )}
      </ConfirmDialog>

      {editing && onModify && (
        <ModifyOrderModal
          order={{ id: editing.id, symbol: editing.symbol, name: editing.name, side: editing.side, price: editing.price, remaining: editing.quantity }}
          env={env}
          loadBook={loadBook ?? api.eduOrderbook}
          onSubmit={onModify}
          onStale={onStale}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  )
}
