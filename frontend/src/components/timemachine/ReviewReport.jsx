import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  BadgeCheck, CalendarClock, ClipboardList, Inbox, Info, LoaderCircle, RotateCcw, SlidersHorizontal, TriangleAlert, X,
} from 'lucide-react'
import { api } from '../../api.js'
import DailyChart from './DailyChart.jsx'
import {
  CRITERIA, clampScore, criteriaFromConfig, findingMarks, gaugeDash, gradeTone, isOverseas, linkFindings,
  moneyFormatter, reviewState, ruleCards, sameCriteria, severityLabel, tradeLine, validateCriteria,
} from './reviewReport.js'
import './ReviewReport.css'

const GAUGE_R = 34

function ScoreCard({ summary }) {
  const score = clampScore(summary.score)
  const tone = gradeTone(summary.grade)
  const { dasharray } = gaugeDash(score, GAUGE_R)
  return (
    <div className={`rr-score rr-tone-${tone}`}>
      <div className="rr-gauge" role="img" aria-label={`복기 점수 ${score}점, ${summary.grade}`}>
        <svg viewBox="0 0 84 84" width="96" height="96" aria-hidden="true">
          <circle className="rr-gauge-track" cx="42" cy="42" r={GAUGE_R} />
          <circle
            className="rr-gauge-fill"
            cx="42"
            cy="42"
            r={GAUGE_R}
            strokeDasharray={dasharray}
            transform="rotate(-90 42 42)"
          />
        </svg>
        <div className="rr-gauge-num">
          <b className="num">{score}</b>
          <small>/ 100</small>
        </div>
      </div>
      <div className="rr-score-body">
        <span className="rr-grade">{summary.grade}</span>
        <p className="rr-headline">{summary.headline}</p>
        <div className="rr-counts">
          <span>매매 <b className="num">{summary.trades}</b>건</span>
          <span>매수 <b className="num">{summary.buys}</b>건</span>
          <span>지적 사항 <b className="num">{summary.findings}</b>건</span>
        </div>
      </div>
    </div>
  )
}

function RuleCards({ rules }) {
  return (
    <div className="rr-rules">
      {ruleCards(rules).map((r) => (
        <article key={r.rule} className={`rr-rule${r.quiet ? ' is-quiet' : ''}`}>
          <header>
            <h4>{r.title}</h4>
            <span className="rr-rule-count">{r.quiet ? '이번엔 없었어요' : <><b className="num">{r.count}</b>번</>}</span>
          </header>
          <p className="rr-rule-desc">{r.description}</p>
          <p className="rr-rule-advice">{r.advice}</p>
        </article>
      ))}
    </div>
  )
}

function Timeline({ items, focusKey, onSelect, money }) {
  return (
    <ol className="rr-timeline">
      {items.map((f) => (
        <li key={f.key}>
          <button
            type="button"
            className={`rr-item rr-sev-${f.severity}${focusKey === f.key ? ' is-focus' : ''}`}
            aria-pressed={focusKey === f.key}
            onClick={() => onSelect(f)}
          >
            <span className="rr-item-head">
              <span className="num rr-item-date">{f.date}</span>
              <span className={`rr-badge rr-badge-${f.severity}`}>심각도 {severityLabel(f.severity)}</span>
              <b>{f.title}</b>
              {f.name && <span className="rr-symbol">{f.name}</span>}
            </span>
            <span className="rr-item-msg">{f.message}</span>
            <span className="rr-item-trade">
              {f.trade ? (
                <>
                  <ClipboardList size={13} aria-hidden="true" />
                  <span className="num">{tradeLine(f.trade, money)}</span>
                </>
              ) : f.holding ? (
                <span className="rr-holding">
                  <CalendarClock size={13} aria-hidden="true" />
                  아직 보유 중
                </span>
              ) : null}
              {f.metrics?.stop_price != null && (
                <span className="muted num">손절선 가격 {money(f.metrics.stop_price)}</span>
              )}
            </span>
          </button>
        </li>
      ))}
    </ol>
  )
}

function Criteria({ config, busy, error, onSubmit }) {
  const [input, setInput] = useState(() => criteriaFromConfig(config))
  useEffect(() => setInput(criteriaFromConfig(config)), [config])
  const check = validateCriteria(input)
  const unchanged = check.ok && sameCriteria(check.values, config)
  const submit = (e) => {
    e.preventDefault()
    if (check.ok && !busy) onSubmit(check.values)
  }
  return (
    <form className="rr-criteria" onSubmit={submit}>
      <span className="rr-criteria-title">
        <SlidersHorizontal size={14} aria-hidden="true" />
        기준 조정
      </span>
      {Object.entries(CRITERIA).map(([key, meta]) => (
        <label key={key}>
          {meta.label}(%)
          <input
            type="number"
            min={meta.min}
            max={meta.max}
            step="0.5"
            value={input[key]}
            aria-invalid={Boolean(check.errors[key])}
            onChange={(e) => setInput((prev) => ({ ...prev, [key]: e.target.value }))}
          />
        </label>
      ))}
      <button type="submit" className="btn" disabled={!check.ok || busy || unchanged}>
        {busy ? <LoaderCircle size={14} className="rr-spin" aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}
        다시 분석
      </button>
      {Object.values(check.errors).map((msg) => <p key={msg} className="rr-criteria-err">{msg}</p>)}
      {error && <p className="rr-criteria-err" role="alert">{error}</p>}
    </form>
  )
}

// 거래 복기 리포트
//   review: tmFinish 응답의 review 또는 tmReview 응답
//   trades: 세션 trades (trade_index 연결용), chart: 세션 일봉(view.chart), events: 차트 사건 표시
//   sessionId가 있으면 기준 조정(GET 재분석) 가능, inProgress면 "지금 날짜까지" 안내
export default function ReviewReport({
  review, trades = [], chart = [], events = [], market, currency, sessionId, inProgress = false, title = '거래 복기',
}) {
  const [current, setCurrent] = useState(review)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [focus, setFocus] = useState(null) // { key, date }
  const [chartSym, setChartSym] = useState(null) // 여러 종목 세션: 차트에 보여 줄 종목
  const chartRef = useRef(null)

  useEffect(() => {
    setCurrent(review)
    setFocus(null)
    setChartSym(null)
  }, [review])

  const money = moneyFormatter(isOverseas({ market, currency }))
  const items = useMemo(() => linkFindings(current?.findings, trades), [current, trades])
  // 여러 종목 세션이면 응답의 charts·events를 종목별로 쓰고, 아니면 넘겨받은 chart·events
  const symbolTabs = current?.charts ? current.symbols ?? [] : []
  const shownSym = chartSym ?? symbolTabs[0]?.symbol ?? null
  const chartRows = (shownSym && current?.charts?.[shownSym]) || chart
  const chartEvents = (shownSym && current?.events?.[shownSym]) || events
  const ofShown = (x) => !shownSym || !x.symbol || x.symbol === shownSym
  const marks = useMemo(
    () => findingMarks((current?.findings ?? []).filter((f) => !shownSym || !f.symbol || f.symbol === shownSym)),
    [current, shownSym],
  )
  const state = reviewState(current)

  const reanalyze = async (values) => {
    setBusy(true)
    setError(null)
    try {
      setCurrent(await api.tmReview(sessionId, values))
      setFocus(null)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const select = (f) => {
    setFocus((prev) => (prev?.key === f.key ? null : { key: f.key, date: f.date }))
    if (f.symbol && current?.charts?.[f.symbol]) setChartSym(f.symbol)
    chartRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }

  if (!current) return null
  const cfg = current.config

  return (
    <section className="rr" aria-label={title}>
      <div className="rr-head">
        <h3>{title}</h3>
        {current.period && (
          <span className="muted small num">{current.period.start} ~ {current.period.end}</span>
        )}
      </div>

      {inProgress && (
        <p className="rr-note">
          <Info size={14} aria-hidden="true" />
          지금 날짜({current.period?.end ?? '-'})까지의 매매로 분석했어요. 앞으로의 시세는 보지 않아요.
        </p>
      )}

      {state === 'empty' ? (
        <div className="rr-empty">
          <Inbox size={22} aria-hidden="true" />
          <p>매매 기록이 없어서 복기할 내용이 없어요</p>
        </div>
      ) : (
        <>
          {sessionId && <Criteria config={cfg} busy={busy} error={error} onSubmit={reanalyze} />}
          {cfg && (
            <p className="muted small">
              지금 기준: 손절선 -{cfg.stop_loss_pct}% · 한 번 매수가 총자산의 {cfg.concentration_pct}% 이상이면 집중
            </p>
          )}

          <ScoreCard summary={current.summary} />
          <RuleCards rules={current.rules} />

          {state === 'clean' ? (
            <div className="rr-clean">
              <BadgeCheck size={24} aria-hidden="true" />
              <div>
                <b>돌아볼 매매 습관이 발견되지 않았어요</b>
                <p>정한 원칙대로 매매했어요. 다음에도 같은 기준으로 해 보세요.</p>
              </div>
            </div>
          ) : (
            <div className="rr-findings">
              <h4 className="rr-sub">
                <TriangleAlert size={15} aria-hidden="true" />
                지적 사항 <span className="num">{items.length}</span>건
                <span className="muted small"> · 항목을 누르면 차트에서 그 날짜를 보여 줘요</span>
              </h4>
              {symbolTabs.length > 1 && (
                <div className="rr-symbols" role="tablist" aria-label="차트 종목">
                  {symbolTabs.map((x) => (
                    <button
                      key={x.symbol}
                      type="button"
                      role="tab"
                      aria-selected={x.symbol === shownSym}
                      className={x.symbol === shownSym ? 'is-on' : ''}
                      onClick={() => setChartSym(x.symbol)}
                    >
                      {x.name}
                    </button>
                  ))}
                </div>
              )}
              {chartRows.length > 0 && (
                <div ref={chartRef} className="rr-chart">
                  <DailyChart
                    rows={chartRows}
                    points={trades.filter(ofShown).map((t) => ({ date: t.date, side: t.side, price: t.price }))}
                    events={chartEvents}
                    marks={marks}
                    focusDate={focus?.date ?? null}
                    height={240}
                  />
                </div>
              )}
              <Timeline items={items} focusKey={focus?.key} onSelect={select} money={money} />
            </div>
          )}
        </>
      )}

      {current.disclaimer && <p className="rr-disclaimer">{current.disclaimer}</p>}
    </section>
  )
}

// 진행 중 중간 점검 창
export function ReviewModal({ open, onClose, loading, error, children }) {
  const titleId = useId()
  const panelRef = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return undefined
    const before = document.activeElement
    panelRef.current?.focus()
    const onKey = (e) => e.key === 'Escape' && closeRef.current?.()
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (before instanceof HTMLElement) before.focus()
    }
  }, [open])

  if (!open) return null
  return createPortal(
    <div className="rr-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panelRef} className="rr-modal-panel" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="rr-modal-head">
          <h2 id={titleId}>중간 점검</h2>
          <button type="button" className="rr-modal-close" onClick={onClose} aria-label="닫기">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="rr-modal-body">
          {loading ? (
            <p className="rr-loading">
              <LoaderCircle size={16} className="rr-spin" aria-hidden="true" />
              지금까지의 매매를 분석하고 있어요
            </p>
          ) : error ? (
            <p className="msg-err" role="alert">{error}</p>
          ) : (
            children
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
