import { useEffect, useRef, useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import { api } from '../../api.js'
import { fmtNum, fmtPct, fmtWon, pctClass } from '../../format.js'
import { usd } from '../overseas/fx.js'
import DailyChart, { EquityChart } from './DailyChart.jsx'
import MarketEvents from './MarketEvents.jsx'
import ReviewReport, { ReviewModal } from './ReviewReport.jsx'
import { periodLabel, sessionRange } from './overseasRange.js'
import { tripReady } from './setupCheck.js'
import SymbolSearch from './SymbolSearch.jsx'

const SPEEDS = [
  { label: '1일/초', ms: 1000 },
  { label: '2일/초', ms: 500 },
  { label: '5일/초', ms: 200 },
]

function addDays(iso, n) {
  const d = new Date(iso)
  d.setDate(d.getDate() + n)
  return d.toISOString().slice(0, 10)
}

function Setup({ symbols, onStart, market = 'domestic' }) {
  const [symbol, setSymbol] = useState(symbols[0]?.symbol ?? '')
  const info = symbols.find((s) => s.symbol === symbol)
  const [bounds, setBounds] = useState(null)
  const min = info?.start ? addDays(info.start, 100) : bounds?.min ?? ''
  const max = info?.end ? addDays(info.end, -40) : bounds?.max ?? ''
  const [date, setDate] = useState(market === 'overseas' ? '' : '2024-06-03')
  const [cash, setCash] = useState(market === 'overseas' ? 100000 : 10000000)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const check = tripReady({ symbol, date, cash, min, max })

  useEffect(() => {
    if (market !== 'overseas' || !symbol) return
    setBounds(null)
    setErr(null)
    api.overseasHistory(symbol).then((bars) => {
      const next = sessionRange(bars)
      if (!next) throw new Error('타임머신에 필요한 해외 일봉이 부족합니다')
      setBounds({ ...next, period: periodLabel(bars) })
      setDate(next.start)
    }).catch((e) => setErr(e.message))
  }, [market, symbol])

  const start = async () => {
    if (!check.ok || busy) return
    setBusy(true)
    setErr(null)
    try {
      onStart(await api.tmCreate({ symbol, start_date: date, initial_cash: Number(cash), market }))
    } catch (e) {
      setErr(e.message)
      setBusy(false) // 성공하면 화면이 바뀌므로 실패했을 때만 다시 누를 수 있게
    }
  }

  return (
    <div className="tm-setup">
      <h3>과거 어느 날로 돌아갈까요?</h3>
      <p className="muted">그날까지의 차트만 보고 직접 매매해 보세요. 미래 시세는 하루씩 지나야 공개됩니다.</p>
      <div className="form-grid">
        <label>
          종목
          <SymbolSearch symbols={symbols} value={symbol} onChange={setSymbol} market={market} />
        </label>
        <label>
          시작일
          <input type="date" value={date} min={min} max={max} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          초기 자금({market === 'overseas' ? '달러' : '원'})
          <input type="number" min="1" step={market === 'overseas' ? 10000 : 1000000} value={cash} onChange={(e) => setCash(e.target.value)} />
        </label>
      </div>
      <div className="form-actions">
        <span className="muted small">{check.ok ? '' : check.reason}</span>
        <button className="btn btn-primary" onClick={start} disabled={!check.ok || busy}>
          {busy ? '출발 준비 중...' : '타임머신 출발'}
        </button>
      </div>
      {market === 'overseas' && bounds?.period && (
        <p className="muted small">실제 일봉 {bounds.period} · 시작일은 {bounds.min} ~ {bounds.max} 사이에서 고를 수 있어요</p>
      )}
      {err && <p className="msg-err">{err}</p>}
    </div>
  )
}

function Result({ result, view, market, onRestart }) {
  const max = Math.max(...result.ranking.map((r) => Math.abs(r.return_pct)), 1)
  return (
    <div className="tm-result">
      <div className="card-head">
        <h3>
          결과: {result.period.start} ~ {result.period.end} ({result.period.days}거래일)
        </h3>
        <button className="btn" onClick={onRestart}>다시 하기</button>
      </div>
      <div className="ranking">
        {result.ranking.map((r, i) => (
          <div key={r.name} className={`rank-row ${r.me ? 'me' : ''}`}>
            <span className="rank">{i + 1}</span>
            <span className="rank-name">{r.name}</span>
            <span className="rank-bar">
              <i className={pctClass(r.return_pct)} style={{ width: `${(Math.abs(r.return_pct) / max) * 100}%` }} />
            </span>
            <b className={`num ${pctClass(r.return_pct)}`}>{fmtPct(r.return_pct)}</b>
            <span className="muted num small">MDD {r.max_drawdown_pct == null ? '-' : fmtPct(r.max_drawdown_pct)} · {r.trades}회</span>
          </div>
        ))}
      </div>
      <EquityChart rows={result.equity} label="나의 자산" />
      {result.review && (
        <ReviewReport
          review={result.review}
          trades={view.trades}
          chart={view.chart}
          events={view.events}
          market={market}
          currency={result.currency ?? view.currency}
          sessionId={view.id}
        />
      )}
    </div>
  )
}

export default function ManualTrading({ symbols, market = 'domestic' }) {
  const [view, setView] = useState(null)
  const [result, setResult] = useState(null)
  const [qty, setQty] = useState(10)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(SPEEDS[0].ms)
  const [msg, setMsg] = useState(null)
  const busy = useRef(false)
  const [check, setCheck] = useState(null) // 중간 점검: { loading, review, error, trades, chart, events }

  const call = async (fn) => {
    if (busy.current) return
    busy.current = true
    try {
      const v = await fn()
      setView(v)
      setMsg(null)
      if (v.days_left === 0) setPlaying(false)
    } catch (e) {
      setMsg(e.message)
      setPlaying(false)
    } finally {
      busy.current = false
    }
  }
  const step = (days = 1) => call(() => api.tmStep(view.id, days))
  const order = (side, n) => call(() => api.tmOrder(view.id, side, n))

  // 자동 재생
  useEffect(() => {
    if (!playing || !view) return
    const id = setInterval(() => step(1), speed)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, view?.id])

  const finish = async () => {
    setPlaying(false)
    setResult(await api.tmFinish(view.id))
  }
  const restart = () => {
    setView(null)
    setResult(null)
    setCheck(null)
  }
  // 중간 점검: 지금 날짜까지의 매매로 복기 (그 시점 차트·매매를 같이 고정해 둔다)
  const midCheck = async () => {
    setPlaying(false)
    const snapshot = { trades: view.trades, chart: view.chart, events: view.events }
    setCheck({ loading: true, ...snapshot })
    try {
      const review = await api.tmReview(view.id)
      setCheck((c) => c && { ...c, loading: false, review })
    } catch (e) {
      setCheck((c) => c && { ...c, loading: false, error: e.message })
    }
  }

  if (!view) return <Setup symbols={symbols} onStart={setView} market={market} />
  if (result) return <Result result={result} view={view} market={market} onRestart={restart} />

  const a = view.account
  const maxBuy = Math.floor(a.cash / (view.price * (market === 'overseas' ? 1.0025 : 1.00015)))
  const points = view.trades.map((t) => ({ date: t.date, side: t.side, price: t.price }))
  const money = (value) => market === 'overseas' ? usd(value) : fmtWon(value)

  return (
    <div className="tm-play">
      <div className="tm-bar">
        <div>
          <span className="tm-date num">{view.date}</span>
          <span className="muted">
            {' '}
            {view.name} · D+{view.days_passed} · 남은 거래일 {view.days_left}
          </span>
        </div>
        <div className="tm-controls">
          <button className="btn" onClick={() => setPlaying((p) => !p)} disabled={view.days_left === 0}>
            {playing ? '⏸ 일시정지' : '▶ 재생'}
          </button>
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            {SPEEDS.map((s) => <option key={s.ms} value={s.ms}>{s.label}</option>)}
          </select>
          <button className="btn" onClick={() => step(1)} disabled={playing || view.days_left === 0}>다음 날 ›</button>
          <button className="btn" onClick={() => step(5)} disabled={playing || view.days_left === 0}>+5일 »</button>
          <button className="btn tm-check-btn" onClick={midCheck} disabled={check?.loading}>
            <ClipboardCheck size={15} aria-hidden="true" />
            중간 점검
          </button>
          <button className="btn btn-primary" onClick={finish}>종료하고 결과 보기</button>
        </div>
      </div>

      <ReviewModal open={Boolean(check)} loading={check?.loading} error={check?.error} onClose={() => setCheck(null)}>
        {check?.review && (
          <ReviewReport
            review={check.review}
            trades={check.trades}
            chart={check.chart}
            events={check.events}
            market={market}
            currency={view.currency}
            sessionId={view.id}
            inProgress
            title="지금까지의 거래 복기"
          />
        )}
      </ReviewModal>

      <div className="tm-grid">
        <section className="card">
          <DailyChart rows={view.chart} points={points} anomalies={view.anomalies} events={view.events} />
          <MarketEvents events={view.events} currentDate={view.date} />
        </section>

        <div className="tm-side">
          <section className="card">
            <div className="card-head">
              <h2>내 계좌</h2>
              <b className={`num ${pctClass(a.return_pct)}`}>{fmtPct(a.return_pct)}</b>
            </div>
            <div className="kv">
              <span>평가 자산</span><b className="num">{money(a.equity)}</b>
              <span>현금</span><b className="num">{money(a.cash)}</b>
              <span>보유</span>
              <b className="num">
                {a.qty}주 {a.qty > 0 && <small className={pctClass(a.unrealized_pct)}>({fmtPct(a.unrealized_pct)})</small>}
              </b>
              <span>평균 단가</span><b className="num">{a.qty ? money(a.avg_price) : '-'}</b>
              <span>오늘 종가</span><b className="num">{money(view.price)}</b>
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>주문</h2>
              <span className="muted small">오늘 종가로 체결</span>
            </div>
            <div className="order-box">
              <input type="number" min={1} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
              <button className="btn btn-buy" onClick={() => order('buy', qty)}>매수</button>
              <button className="btn btn-sell" onClick={() => order('sell', qty)}>매도</button>
            </div>
            <div className="order-box">
              <button className="btn btn-ghost" onClick={() => maxBuy > 0 && order('buy', maxBuy)}>최대 매수 ({fmtNum(maxBuy)}주)</button>
              <button className="btn btn-ghost" onClick={() => a.qty > 0 && order('sell', a.qty)}>전량 매도</button>
            </div>
            {msg && <p className="msg-err">{msg}</p>}
          </section>

          <section className="card">
            <div className="card-head">
              <h2>매매 기록</h2>
            </div>
            {view.trades.length === 0 ? (
              <p className="empty">아직 매매 기록이 없어요</p>
            ) : (
              <div className="scroll">
                <table className="table">
                  <tbody>
                    {[...view.trades].reverse().map((t, i) => (
                      <tr key={i}>
                        <td className="muted num">{t.date}</td>
                        <td className={t.side === 'buy' ? 'up' : 'down'}>{t.side === 'buy' ? '매수' : '매도'}</td>
                        <td className="r num">{t.quantity}주</td>
                        <td className="r num">{money(t.price)}</td>
                        <td className={`r num ${pctClass(t.return_pct)}`}>{t.return_pct == null ? '' : fmtPct(t.return_pct)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
