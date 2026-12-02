import { useEffect, useState } from 'react'
import { CalendarDays, Coins, History, Play, Rocket, Sparkles } from 'lucide-react'
import { api } from '../../api.js'
import Calendar from './Calendar.jsx'
import { sessionRange } from './overseasRange.js'
import { tripReady } from './setupCheck.js'
import TripArchive from './TripArchive.jsx'
import { CALENDAR_SYMBOL, CASH_CHOICES, momentsInRange, moneyOf, shortMoney, travelDate } from './travel.js'

const HISTORY_FROM = '2023-01-02' // 백엔드 SEED_START
const today = () => new Date().toISOString().slice(0, 10)

// 출발 화면: 언제로(역사적 순간 또는 달력) · 얼마로 → 도착하면 그날의 시장에서 종목을 골라 투자
// 아래 여행 기록장에서 나갔던 여행을 이어 하거나 끝낸 여행 결과를 다시 본다
export default function TravelSetup({ market = 'domestic', onStart, trips, busyId, onResume, onResult, onDelete }) {
  const symbol = CALENDAR_SYMBOL[market] // 거래일 달력 기준
  const [range, setRange] = useState(null) // { min, max, start }
  const [days, setDays] = useState([]) // 이 종목의 거래일 (달력에서 누를 수 있는 날)
  const [date, setDate] = useState(market === 'overseas' ? '' : '2024-06-03')
  const [cash, setCash] = useState(market === 'overseas' ? 100000 : 10000000)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const money = moneyOf(market)

  // 종목을 바꾸면 그 종목 일봉으로 고를 수 있는 날짜 범위를 다시 잡는다
  useEffect(() => {
    let alive = true
    setRange(null)
    setErr(null)
    const load = market === 'overseas' ? api.overseasHistory(symbol) : api.history(symbol, HISTORY_FROM, today())
    load
      .then((bars) => {
        if (!alive) return
        const next = sessionRange(bars)
        if (!next) throw new Error('과거 시세가 부족해서 출발할 수 없어요')
        setRange(next)
        setDays(bars.map((b) => b.date))
        setDate((d) => (d && d >= next.min && d <= next.max ? d : next.start))
      })
      .catch((e) => alive && setErr(e.message))
    return () => {
      alive = false
    }
  }, [market, symbol])

  const moments = momentsInRange(market, range?.min, range?.max)
  const check = range ? tripReady({ symbol, date, cash, min: range.min, max: range.max }) : { ok: false, reason: '날짜 범위를 확인하는 중이에요' }
  const when = travelDate(date)
  const ongoing = (trips ?? []).filter((t) => t.status === 'active')
  const tradingDays = new Set(days)
  const marks = Object.fromEntries(moments.map((m) => [m.date, m.title]))

  const start = async () => {
    if (!check.ok || busy) return
    setBusy(true)
    setErr(null)
    try {
      onStart(await api.tmCreate({ start_date: date, initial_cash: Number(cash), market }))
    } catch (e) {
      setErr(e.message)
      setBusy(false) // 성공하면 화면이 바뀌므로 실패했을 때만 다시 누를 수 있게
    }
  }

  return (
    <div className="tt-gate">
      <header className="tt-gate-head">
        <span className="tt-kicker"><History size={13} aria-hidden="true" /> TIME MACHINE</span>
        <h3>언제로 돌아갈까요?</h3>
        <p>날짜와 자금만 정하고 떠나세요. 도착하면 그날의 시장에서 종목을 골라 투자를 시작해요. 내일 시세는 하루가 지나야 공개돼요.</p>
      </header>

      {ongoing.length > 0 && (
        <div className="tt-resume">
          <span>
            진행 중인 여행이 <b>{ongoing.length}개</b> 있어요 · 가장 최근{' '}
            <b className="num">{ongoing[0].start_date.replaceAll('-', '.')} → {ongoing[0].current_date.replaceAll('-', '.')}</b>
          </span>
          <button type="button" className="btn" onClick={() => onResume(ongoing[0].id)} disabled={busyId === ongoing[0].id}>
            <Play size={13} aria-hidden="true" /> 이어 하기
          </button>
        </div>
      )}

      <section className="tt-moments" aria-label="역사적 순간">
        <h4><Sparkles size={14} aria-hidden="true" /> 역사적 순간으로 바로 가기</h4>
        {moments.length === 0 ? (
          <p className="muted small">{range ? '이 종목의 기간에 맞는 순간이 없어요. 달력에서 날짜를 골라 주세요.' : '기간을 확인하는 중...'}</p>
        ) : (
          <div className="tt-moment-grid">
            {moments.map((m) => (
              <button
                key={m.date}
                type="button"
                className={`tt-moment${date === m.date ? ' is-on' : ''}`}
                aria-pressed={date === m.date}
                onClick={() => setDate(m.date)}
              >
                <span className="num tt-moment-date">{m.date.replaceAll('-', '.')}</span>
                <b>{m.title}</b>
                <span className="tt-moment-desc">{m.desc}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <div className="tt-gate-body">
        <section className="tt-cal-card" aria-label="도착 날짜 달력">
          <h4><CalendarDays size={14} aria-hidden="true" /> 달력에서 도착 날짜 고르기</h4>
          {range ? (
            <Calendar value={date} onPick={setDate} min={range.min} max={range.max} tradingDays={tradingDays} marks={marks} />
          ) : (
            <p className="empty">{err ? '날짜 범위를 불러오지 못했어요' : '거래일을 불러오는 중...'}</p>
          )}
        </section>

        <section className="tt-ticket" aria-label="출발 설정">
          <div className="tt-ticket-when">
            <span className="muted small">도착 날짜</span>
            <b className="num">{when.dots}</b>
            <span className="muted small">{when.weekday}</span>
          </div>

          <div className="tt-field">
            <span><Coins size={13} aria-hidden="true" /> 여행 자금</span>
            <div className="tt-chips">
              {CASH_CHOICES[market].map((n) => (
                <button key={n} type="button" className={`tt-chip${Number(cash) === n ? ' is-on' : ''}`} onClick={() => setCash(n)}>
                  {shortMoney(n, market)}
                </button>
              ))}
            </div>
            <input
              type="number"
              min="1"
              step={market === 'overseas' ? 10000 : 1000000}
              value={cash}
              onChange={(e) => setCash(e.target.value)}
              aria-label={`여행 자금(${market === 'overseas' ? '달러' : '원'})`}
            />
            <small className="muted num">{money(Number(cash) || 0)}</small>
          </div>

          <p className="muted small tt-ticket-note">도착하면 왼쪽 '그날의 시장'에서 종목을 검색하거나 골라 바로 투자할 수 있어요.</p>

          <button className="btn btn-primary tt-go" onClick={start} disabled={!check.ok || busy}>
            <Rocket size={16} aria-hidden="true" />
            {busy ? '출발 준비 중...' : '타임머신 출발'}
          </button>
          {!check.ok && <p className="muted small tt-go-hint">{check.reason}</p>}
          {err && <p className="msg-err">{err}</p>}
        </section>
      </div>

      <TripArchive trips={trips} market={market} busyId={busyId} onResume={onResume} onResult={onResult} onDelete={onDelete} />
    </div>
  )
}
