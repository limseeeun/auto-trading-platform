import { useEffect, useRef, useState } from 'react'
import { api } from '../../api.js'
import { fmtPct, pctClass } from '../../format.js'
import DailyChart from './DailyChart.jsx'
import MarketEvents from './MarketEvents.jsx'
import MarketPanel from './MarketPanel.jsx'
import ReviewReport, { ReviewModal } from './ReviewReport.jsx'
import { OrderTicket, TravelBag, TravelLog } from './TravelBag.jsx'
import TravelConsole, { SPEEDS } from './TravelConsole.jsx'
import TravelResult from './TravelResult.jsx'
import TravelSetup from './TravelSetup.jsx'
import { CALENDAR_SYMBOL, moneyOf } from './travel.js'
import './TimeTravel.css'

const MARKET_EVERY = 5 // 자동 재생 중에는 5거래일마다 그날의 시장을 다시 받는다

const HISTORY_FROM = '2023-01-02'
const today = () => new Date().toISOString().slice(0, 10)

// 타임머신 직접 매매: 날짜·자금만 정해 과거로 가서 여러 종목을 골라 가며 매매
//   왼쪽: 그날의 시장(검색·등락률), 가운데: 지금 보는 종목 차트·사건, 오른쪽: 여행 가방·주문표
//   나가기 → 출발 화면(여행 기록장)으로. 나간 여행은 기록장에서 이어 할 수 있다
export default function ManualTrading({ market = 'domestic' }) {
  const [view, setView] = useState(null)
  const [result, setResult] = useState(null)
  const [days, setDays] = useState([]) // 달력 종목 거래일 (날짜로 이동 달력)
  const [trips, setTrips] = useState(null) // 여행 기록장
  const [opening, setOpening] = useState(null) // 기록장에서 여는 중인 여행 id
  const [rows, setRows] = useState(null) // 그날의 시장
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(SPEEDS[0].ms)
  const [msg, setMsg] = useState(null)
  const [pending, setPending] = useState(null) // 차트를 여는 중인 종목
  const [ordering, setOrdering] = useState(false)
  const busy = useRef(false)
  const [check, setCheck] = useState(null) // 중간 점검: { loading, review, error, trades, chart, events }
  const money = moneyOf(market)

  const call = async (fn) => {
    if (busy.current) return false
    busy.current = true
    try {
      const v = await fn()
      setView(v)
      setMsg(null)
      if (v.days_left === 0) setPlaying(false)
      return true
    } catch (e) {
      setMsg(e.message)
      setPlaying(false)
      return false
    } finally {
      busy.current = false
    }
  }
  const step = (n = 1) => call(() => api.tmStep(view.id, n))
  const jump = (iso) => call(() => api.tmStep(view.id, 1, iso))
  const order = async (side, qty) => {
    setOrdering(true)
    await call(() => api.tmOrder(view.id, side, qty, view.symbol))
    setOrdering(false)
  }
  const focus = async (symbol) => {
    if (!view || symbol === view.symbol) return
    setPending(symbol)
    await call(() => api.tmFocus(view.id, symbol))
    setPending(null)
  }

  // 자동 재생
  useEffect(() => {
    if (!playing || !view) return
    const id = setInterval(() => step(1), speed)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, view?.id])

  // 그날의 시장: 날짜·매매·담은 종목이 바뀌면 다시 받기 (재생 중에는 가끔만)
  const tradeCount = view?.trades.length
  const watchKey = view?.watch.map((w) => w.symbol).join(',')
  useEffect(() => {
    if (!view || result) return
    if (playing && view.days_passed % MARKET_EVERY !== 0) return
    let alive = true
    api.tmMarket(view.id).then((d) => alive && setRows(d.rows)).catch(() => {})
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view?.id, view?.date, tradeCount, watchKey, playing])

  const finish = async () => {
    setPlaying(false)
    try {
      setResult(await api.tmFinish(view.id))
    } catch (e) {
      setMsg(e.message)
    }
  }
  // 나가기·다시 출발: 출발 화면(기록장)으로. 여행은 저장돼 있어서 이어 할 수 있다
  const exit = () => {
    setPlaying(false)
    setView(null)
    setResult(null)
    setRows(null)
    setCheck(null)
    setMsg(null)
  }

  // 출발 화면에 있을 때 기록장 불러오기
  useEffect(() => {
    if (view) return
    let alive = true
    setTrips(null)
    api.tmList(market).then((list) => alive && setTrips(list)).catch(() => alive && setTrips([]))
    return () => {
      alive = false
    }
  }, [view, market])

  // 날짜로 이동 달력: 여행의 달력 종목 거래일
  const calendarSymbol = view?.calendar
  useEffect(() => {
    if (!calendarSymbol) return
    let alive = true
    const load = market === 'overseas' ? api.overseasHistory(calendarSymbol) : api.history(calendarSymbol, HISTORY_FROM, today())
    load.then((bars) => alive && setDays(bars.map((b) => b.date))).catch(() => alive && setDays([]))
    return () => {
      alive = false
    }
  }, [calendarSymbol, market])

  const resume = async (id) => {
    setOpening(id)
    try {
      setView(await api.tmGet(id))
    } catch (e) {
      setMsg(e.message)
    } finally {
      setOpening(null)
    }
  }
  const openResult = async (id) => {
    setOpening(id)
    try {
      const [v, r] = await Promise.all([api.tmGet(id), api.tmResult(id)])
      setView(v)
      setResult(r)
    } catch (e) {
      setMsg(e.message)
    } finally {
      setOpening(null)
    }
  }
  const removeTrip = async (id) => {
    await api.tmDelete(id)
    setTrips((list) => (list ?? []).filter((t) => t.id !== id))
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

  if (!view) {
    return (
      <>
        {msg && <p className="msg-err tt-msg" role="alert">{msg}</p>}
        <TravelSetup
          market={market}
          onStart={setView}
          trips={trips}
          busyId={opening}
          onResume={resume}
          onResult={openResult}
          onDelete={removeTrip}
        />
      </>
    )
  }
  if (result) return <TravelResult result={result} view={view} market={market} onRestart={exit} />

  const points = view.trades
    .filter((t) => !t.symbol || t.symbol === view.symbol)
    .map((t) => ({ date: t.date, side: t.side, price: t.price }))
  const synthetic = view.source === 'synthetic'
  const tradingSet = new Set(days)

  return (
    <div className="tt-play">
      <TravelConsole
        view={view}
        playing={playing}
        onTogglePlay={() => setPlaying((p) => !p)}
        speed={speed}
        onSpeed={setSpeed}
        onStep={step}
        onJump={jump}
        tradingDays={tradingSet}
        onCheck={midCheck}
        checking={check?.loading}
        onFinish={finish}
        onExit={exit}
      />
      {msg && <p className="msg-err tt-msg" role="alert">{msg}</p>}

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

      <div className="tt-grid">
        <MarketPanel rows={rows} date={view.date} focus={view.symbol} pending={pending} market={market} onFocus={focus} />

        <div className="tt-center">
          <section className="card tt-stage">
            <header className="tt-stage-head">
              <div>
                <h2>{view.name}</h2>
                <span className="muted small">
                  {view.symbol}
                  {synthetic && <span className="tt-badge warn" title="실제 일봉을 받지 못해 교육용 가상 일봉으로 보여 줘요">가상 일봉</span>}
                  {!view.tradable && <span className="tt-badge">오늘 거래 없음</span>}
                </span>
              </div>
              <div className="tt-stage-price">
                <b className="num">{money(view.price)}</b>
                <span className={`tt-pill num ${pctClass(view.change_pct)}`}>{fmtPct(view.change_pct)}</span>
              </div>
            </header>
            <DailyChart rows={view.chart} points={points} anomalies={view.anomalies} events={view.events} />
            <MarketEvents events={view.events} currentDate={view.date} />
          </section>
          <TravelLog trades={view.trades} market={market} onFocus={focus} />
        </div>

        <div className="tt-side">
          <TravelBag account={view.account} focus={view.symbol} market={market} onFocus={focus} />
          <OrderTicket view={view} market={market} busy={ordering} onOrder={order} />
        </div>
      </div>
    </div>
  )
}
