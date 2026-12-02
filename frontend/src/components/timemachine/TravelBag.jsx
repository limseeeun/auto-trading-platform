import { useEffect, useState } from 'react'
import { Briefcase } from 'lucide-react'
import { fmtNum, fmtPct, pctClass } from '../../format.js'
import { FEE, allocation, journal, moneyOf, qtyForRatio } from './travel.js'

// 여행 가방: 총자산·수익률, 자산 구성 막대, 보유 종목 (누르면 그 종목 차트)
export function TravelBag({ account, focus, market = 'domestic', onFocus }) {
  const money = moneyOf(market)
  const parts = allocation(account)
  return (
    <section className="card tt-bag" aria-label="여행 가방">
      <div className="card-head">
        <h2><Briefcase size={15} aria-hidden="true" /> 여행 가방</h2>
        <span className={`tt-pill num ${pctClass(account.return_pct)}`}>{fmtPct(account.return_pct)}</span>
      </div>
      <b className="num tt-equity">{money(account.equity)}</b>
      <div className="tt-alloc" aria-hidden="true">
        {parts.map((p, i) => (
          <i key={p.key} className={p.cash ? 'cash' : `tt-s${i}`} style={{ width: `${p.pct}%` }} title={`${p.label} ${p.pct}%`} />
        ))}
      </div>
      <ul className="tt-alloc-legend">
        {parts.map((p, i) => (
          <li key={p.key}><i className={p.cash ? 'cash' : `tt-s${i}`} />{p.label} <span className="num muted">{p.pct}%</span></li>
        ))}
      </ul>
      <div className="kv tt-bag-kv">
        <span>현금</span><b className="num">{money(account.cash)}</b>
        <span>주식</span><b className="num">{money(account.stock_value)}</b>
      </div>
      {account.positions.length > 0 && (
        <ul className="tt-holdings">
          {account.positions.map((p) => (
            <li key={p.symbol}>
              <button type="button" className={p.symbol === focus ? 'is-on' : ''} onClick={() => onFocus(p.symbol)}>
                <span><b>{p.name}</b><small className="muted num">{fmtNum(p.qty)}주 · 평단 {money(p.avg_price)}</small></span>
                <span className="r">
                  <b className={`num ${pctClass(p.pnl)}`}>{money(p.pnl)}</b>
                  <small className={`num ${pctClass(p.pnl_pct)}`}>{fmtPct(p.pnl_pct)}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const RATIOS = [
  { label: '10%', v: 0.1 },
  { label: '25%', v: 0.25 },
  { label: '50%', v: 0.5 },
  { label: '최대', v: 1 },
]

// 주문표: 지금 보는 종목을 오늘 종가로 사고판다
export function OrderTicket({ view, market = 'domestic', busy, onOrder }) {
  const [qty, setQty] = useState(10)
  const money = moneyOf(market)
  const fee = FEE[market] ?? FEE.domestic
  const held = view.account.positions.find((p) => p.symbol === view.symbol)
  const amount = qty > 0 ? qty * view.price : 0

  useEffect(() => setQty(10), [view.symbol])

  return (
    <section className="card tt-ticket-order" aria-label="주문">
      <div className="card-head">
        <h2>{view.name} 주문</h2>
        <span className="muted small">오늘 종가로 바로 체결</span>
      </div>
      {!view.tradable && <p className="notice">오늘은 이 종목의 거래가 없었어요 (휴장·거래정지). 다른 날에 주문해 주세요.</p>}
      <div className="tt-qty">
        <button type="button" className="btn" onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="1주 줄이기">−</button>
        <input type="number" min={1} value={qty} onChange={(e) => setQty(Math.max(0, Math.floor(Number(e.target.value) || 0)))} aria-label="수량" />
        <button type="button" className="btn" onClick={() => setQty((q) => q + 1)} aria-label="1주 늘리기">+</button>
        <span className="muted">주</span>
      </div>
      <div className="tt-chips">
        {RATIOS.map((r) => (
          <button key={r.label} type="button" className="tt-chip sm" onClick={() => setQty(Math.max(1, qtyForRatio(view.account.cash, view.price, fee, r.v)))}>
            현금 {r.label}
          </button>
        ))}
        {held && (
          <button type="button" className="tt-chip sm" onClick={() => setQty(held.qty)}>보유 전부 ({fmtNum(held.qty)}주)</button>
        )}
      </div>
      <div className="kv">
        <span>주문 금액</span><b className="num">{money(amount)}</b>
        <span>보유</span><b className="num">{held ? `${fmtNum(held.qty)}주 (${fmtPct(held.pnl_pct)})` : '-'}</b>
      </div>
      <div className="tt-order-btns">
        <button type="button" className="btn btn-buy" disabled={busy || !view.tradable || !(qty > 0)} onClick={() => onOrder('buy', qty)}>매수</button>
        <button type="button" className="btn btn-sell" disabled={busy || !view.tradable || !held || !(qty > 0)} onClick={() => onOrder('sell', qty)}>매도</button>
      </div>
    </section>
  )
}

// 여행 일지: 날짜별 매매 기록 (최근 날짜부터)
export function TravelLog({ trades, market = 'domestic', onFocus }) {
  const money = moneyOf(market)
  const days = journal(trades)
  return (
    <section className="card tt-log" aria-label="여행 일지">
      <div className="card-head">
        <h2>여행 일지</h2>
        <span className="muted small">{trades.length}건</span>
      </div>
      {days.length === 0 ? (
        <p className="empty">아직 매매 기록이 없어요. 종목을 골라 첫 매수를 해 보세요</p>
      ) : (
        <ol className="tt-days">
          {days.map((d) => (
            <li key={d.date}>
              <span className="num tt-day">{d.date.replaceAll('-', '.')}</span>
              <ul>
                {d.items.map((t) => (
                  <li key={t.index} className="tt-entry">
                    <span className={`tt-side ${t.side === 'buy' ? 'up' : 'down'}`}>{t.side === 'buy' ? '매수' : '매도'}</span>
                    <button type="button" className="tt-entry-name" onClick={() => t.symbol && onFocus(t.symbol)}>{t.name ?? t.symbol}</button>
                    <span className="num muted">{fmtNum(t.quantity)}주 × {money(t.price)}</span>
                    {t.pnl != null && <b className={`num ${pctClass(t.pnl)}`}>{money(t.pnl)} ({fmtPct(t.return_pct)})</b>}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
