import { useEffect, useState } from 'react'
import {
  ArrowLeft, BarChart3, BookOpen, Check, CircleCheck, Eraser, FlaskConical, Play, RotateCcw, Search, SlidersHorizontal,
  ThumbsDown, ThumbsUp, Trophy,
} from 'lucide-react'
import { api } from '../../api.js'
import { fmtPct, pctClass, toApiConditions, toFormCondition } from '../../format.js'
import { ConditionList, emptyCond } from '../ConditionEditor.jsx'
import DailyChart, { EquityChart } from './DailyChart.jsx'
import MarketEvents from './MarketEvents.jsx'
import { backtestRange, periodLabel } from './overseasRange.js'
import { backtestReady } from './setupCheck.js'
import SymbolSearch from './SymbolSearch.jsx'
import { CASH_CHOICES, moneyOf, shortMoney } from './travel.js'
import {
  CATEGORY_FILTERS, LEVELS, PERIODS, activePeriod, isEdited, periodRange, presetExits, presetsIn, sparkPoints,
} from './backtestLab.js'
import './Backtest.css'

const HISTORY_FROM = '2023-01-02'
const today = () => new Date().toISOString().slice(0, 10)

function Metric({ label, value, cls = '' }) {
  return (
    <div className="ind-card">
      <span>{label}</span>
      <b className={cls}>{value}</b>
    </div>
  )
}

function Level({ level }) {
  return (
    <span className="bt-level" title={`난이도: ${LEVELS[level]}`}>
      {[1, 2, 3].map((i) => <i key={i} className={i <= level ? 'on' : ''} />)}
      <span>{LEVELS[level]}</span>
    </span>
  )
}

function Spark({ values, up }) {
  return (
    <svg className={`bt-spark ${up ? 'up' : 'down'}`} viewBox="0 0 120 32" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={sparkPoints(values)} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

// 자동 백테스트 실험실: 종목·기간 → [매매 규칙 | 전략 라이브러리] 나란히 → 실행 또는 전체 비교
//   라이브러리에서 고르면 왼쪽 규칙 칸에 조건·익절·손절이 채워지고, 그 자리에서 설명이 펼쳐진다
export default function Backtest({ symbols, market = 'domestic' }) {
  const money = moneyOf(market)
  const [presets, setPresets] = useState([])
  const [category, setCategory] = useState('all')
  const [picked, setPicked] = useState(null) // 고른 템플릿 id (null이면 직접 만들기)
  const [form, setForm] = useState({
    symbol: symbols[0]?.symbol ?? (market === 'overseas' ? 'AAPL' : '005930'),
    start: '',
    end: '',
    initial_cash: market === 'overseas' ? 100000 : 10000000,
    take_profit_pct: '',
    stop_loss_pct: '',
    position_pct: 100,
    buy: [emptyCond()],
    sell: [{ ...emptyCond(), op: '>', rightValue: 70 }],
  })
  const [range, setRange] = useState(null)
  const [name, setName] = useState('')
  const [result, setResult] = useState(null)
  const [compare, setCompare] = useState(null)
  const [events, setEvents] = useState([])
  const [err, setErr] = useState(null)
  const [loading, setLoading] = useState(null) // 'run' | 'compare'
  const set = (patch) => setForm((f) => ({ ...f, ...patch }))
  const preset = presets.find((p) => p.id === picked)
  const edited = isEdited(form, preset, toApiConditions)
  const check = backtestReady({ ...form, min: range?.min, max: range?.max })
  const period = activePeriod(form, range)

  const choose = (p) => {
    setPicked(p.id)
    set({ buy: p.buy_conditions.map(toFormCondition), sell: p.sell_conditions.map(toFormCondition), ...presetExits(p) })
  }

  useEffect(() => {
    api.backtestPresets().then((list) => {
      setPresets(list)
      if (list[0]) choose(list[0])
    }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 종목이 바뀌면 고를 수 있는 기간을 다시 잡고 결과는 지운다
  useEffect(() => {
    let alive = true
    setRange(null)
    setErr(null)
    setResult(null)
    setCompare(null)
    const load = market === 'overseas' ? api.overseasHistory(form.symbol) : api.history(form.symbol, HISTORY_FROM, today())
    load.then((bars) => {
      if (!alive) return
      const next = backtestRange(bars)
      if (!next) throw new Error('백테스트에 필요한 일봉이 부족해요')
      setRange({ ...next, period: periodLabel(bars) })
      set(periodRange('1y', next))
    }).catch((e) => alive && setErr(e.message))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, form.symbol])

  const run = async () => {
    if (!check.ok || loading) return
    setLoading('run')
    setErr(null)
    try {
      const num = (v) => (v === '' || v == null ? null : Number(v))
      const next = await api.backtest({
        symbol: form.symbol,
        market,
        start: form.start,
        end: form.end || null,
        initial_cash: Number(form.initial_cash),
        position_pct: Number(form.position_pct) || 100,
        take_profit_pct: num(form.take_profit_pct),
        stop_loss_pct: num(form.stop_loss_pct),
        buy_conditions: toApiConditions(form.buy),
        sell_conditions: toApiConditions(form.sell),
      })
      setResult({ ...next, strategy: preset && !edited ? preset.name : '내가 만든 전략' })
      setEvents(await (market === 'overseas'
        ? api.overseasHistoryEvents(form.symbol, form.start, form.end || undefined)
        : api.historyEvents(form.symbol, form.start, form.end || undefined)).catch(() => []))
    } catch (e) {
      setErr(e.message)
    } finally {
      setLoading(null)
    }
  }

  const runCompare = async () => {
    if (!check.ok || loading) return
    setLoading('compare')
    setErr(null)
    try {
      setCompare(await api.backtestCompare({
        symbol: form.symbol, market, start: form.start, end: form.end || null, initial_cash: Number(form.initial_cash),
      }))
    } catch (e) {
      setErr(e.message)
    } finally {
      setLoading(null)
    }
  }

  const m = result?.metrics
  const beat = m && m.total_return_pct - m.buy_and_hold_pct
  const list = presetsIn(presets, category)

  const clearRules = () => {
    setPicked(null)
    set({ buy: [emptyCond()], sell: [], take_profit_pct: '', stop_loss_pct: '', position_pct: 100 })
  }
  const ruleSource = preset ? (edited ? `${preset.name} (고침)` : preset.name) : '직접 만든 규칙'

  return (
    <div className="bt-lab">
      {/* 1. 종목·기간·자금 */}
      <section className="card bt-setup">
        <div className="bt-setup-stock">
          <span className="bt-step">1</span>
          <label>
            <span><Search size={13} aria-hidden="true" /> 어떤 종목으로 실험할까요?</span>
            <SymbolSearch symbols={symbols} value={form.symbol} onChange={(symbol, n) => (set({ symbol }), setName(n ?? ''))} market={market} />
          </label>
        </div>
        <div className="bt-setup-period">
          <span className="bt-step">2</span>
          <div>
            <span className="bt-label">기간</span>
            <div className="tt-chips">
              {PERIODS.map((p) => (
                <button key={p.key} type="button" className={`tt-chip sm${period === p.key ? ' is-on' : ''}`} disabled={!range} onClick={() => set(periodRange(p.key, range))}>
                  {p.label}
                </button>
              ))}
            </div>
            <div className="bt-dates">
              <input type="date" value={form.start} min={range?.min} max={range?.max} onChange={(e) => set({ start: e.target.value })} aria-label="시작일" />
              <span className="muted">~</span>
              <input type="date" value={form.end} min={range?.min} max={range?.max} onChange={(e) => set({ end: e.target.value })} aria-label="종료일" />
            </div>
            {range?.period && <small className="muted">고를 수 있는 일봉: {range.period}</small>}
          </div>
        </div>
        <div className="bt-setup-cash">
          <span className="bt-step">3</span>
          <div>
            <span className="bt-label">초기 자금</span>
            <div className="tt-chips">
              {CASH_CHOICES[market].map((n) => (
                <button key={n} type="button" className={`tt-chip sm${Number(form.initial_cash) === n ? ' is-on' : ''}`} onClick={() => set({ initial_cash: n })}>
                  {shortMoney(n, market)}
                </button>
              ))}
            </div>
            <small className="muted num">{money(Number(form.initial_cash) || 0)}</small>
          </div>
        </div>
      </section>

      {/* 2. 전략 만들기: 매매 규칙(왼쪽) + 전략 라이브러리(오른쪽) */}
      <section className="card bt-builder" aria-label="전략 만들기">
        <div className="bt-rules">
          <header className="bt-rules-head">
            <span className="bt-step">4</span>
            <div>
              <h2><SlidersHorizontal size={15} aria-hidden="true" /> 매매 규칙</h2>
              <span className="muted small">지금 규칙: <b className={preset && !edited ? 'bt-src' : ''}>{ruleSource}</b></span>
            </div>
            <div className="bt-rules-tools">
              {preset && edited && (
                <button type="button" className="btn btn-ghost" onClick={() => choose(preset)}><RotateCcw size={13} aria-hidden="true" /> 템플릿으로 되돌리기</button>
              )}
              <button type="button" className="btn btn-ghost" onClick={clearRules}><Eraser size={13} aria-hidden="true" /> 비우고 직접 만들기</button>
            </div>
          </header>

          <div className="bt-rule-block buy">
            <span className="bt-rule-title">매수 조건 <small className="muted">모두 만족하는 날 종가로 매수</small></span>
            <ConditionList conditions={form.buy} onChange={(buy) => set({ buy })} />
          </div>
          <div className="bt-rule-block sell">
            <span className="bt-rule-title">매도 조건 <small className="muted">모두 만족하는 날 종가로 매도</small></span>
            <ConditionList conditions={form.sell} onChange={(sell) => set({ sell })} />
          </div>
          <div className="bt-exits">
            <label>익절 %<input type="number" min="0" placeholder="없음" value={form.take_profit_pct} onChange={(e) => set({ take_profit_pct: e.target.value })} /></label>
            <label>손절 %<input type="number" min="0" placeholder="없음" value={form.stop_loss_pct} onChange={(e) => set({ stop_loss_pct: e.target.value })} /></label>
            <label>투자 비중 %<input type="number" min="1" max="100" value={form.position_pct} onChange={(e) => set({ position_pct: e.target.value })} /></label>
          </div>

          <div className="bt-run">
            <span className="muted small">종가 체결 · 거래비용 {market === 'overseas' ? '0.25%' : '0.015%'} · 지표 계산에는 시작일 이전 일봉도 써요</span>
            <button className="btn btn-primary" onClick={run} disabled={!check.ok || Boolean(loading)}>
              <Play size={14} aria-hidden="true" /> {loading === 'run' ? '계산 중...' : '이 규칙으로 백테스트'}
            </button>
          </div>
          {!check.ok && <p className="muted small">{check.reason}</p>}
          {err && <p className="msg-err">{err}</p>}
        </div>

        <aside className="bt-library" aria-label="전략 라이브러리">
          <header className="bt-library-head">
            <h2><BookOpen size={15} aria-hidden="true" /> 전략 라이브러리</h2>
            <span className="muted small"><ArrowLeft size={12} aria-hidden="true" /> 고르면 왼쪽 규칙에 채워져요</span>
          </header>
          <div className="tt-tabs">
            {CATEGORY_FILTERS.map((c) => (
              <button key={c.key} type="button" className={category === c.key ? 'is-on' : ''} onClick={() => setCategory(c.key)}>{c.label}</button>
            ))}
          </div>
          <ul className="bt-cards">
            {list.map((p) => {
              const on = picked === p.id
              return (
                <li key={p.id} className={`bt-card${on ? ' is-on' : ''}`}>
                  <button type="button" className="bt-card-btn" onClick={() => choose(p)} aria-expanded={on}>
                    <span className="bt-card-top">
                      <span className={`bt-cat ${p.category}`}>{p.category_label}</span>
                      <Level level={p.level} />
                      {on && <span className="bt-applied"><Check size={12} aria-hidden="true" /> {edited ? '불러온 뒤 고침' : '규칙에 적용됨'}</span>}
                    </span>
                    <b>{p.name}</b>
                    <span className="bt-card-desc">{p.description}</span>
                  </button>
                  {on && (
                    <div className="bt-card-more">
                      <h4><FlaskConical size={13} aria-hidden="true" /> 이렇게 설정돼요</h4>
                      <ol>{p.how.map((line) => <li key={line}>{line}</li>)}</ol>
                      <p><ThumbsUp size={13} aria-hidden="true" /> <b>잘 맞는 장</b> {p.good_for}</p>
                      <p><ThumbsDown size={13} aria-hidden="true" /> <b>약점</b> {p.weak_for}</p>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          <button type="button" className="btn bt-compare-btn" onClick={runCompare} disabled={!check.ok || Boolean(loading)}>
            <Trophy size={15} aria-hidden="true" /> {loading === 'compare' ? '모든 전략 계산 중...' : '이 종목에 전략 전부 돌려 보기'}
          </button>
        </aside>
      </section>

      {/* 전략 전체 비교 */}
      {compare && (
        <section className="card bt-compare">
          <div className="card-head">
            <h2><BarChart3 size={15} aria-hidden="true" /> {compare.name} 전략 비교</h2>
            <span className="muted small num">
              {compare.period.start} ~ {compare.period.end} · 그냥 들고 있었다면 <b className={pctClass(compare.buy_and_hold_pct)}>{fmtPct(compare.buy_and_hold_pct)}</b>
            </span>
          </div>
          <table className="table clickable bt-compare-table">
            <thead>
              <tr><th /><th>전략</th><th>자산 흐름</th><th className="r">수익률</th><th className="r">보유 대비</th><th className="r">MDD</th><th className="r">매매</th><th className="r">승률</th></tr>
            </thead>
            <tbody>
              {compare.rows.map((r, i) => (
                <tr
                  key={r.id}
                  className={picked === r.id ? 'active' : ''}
                  onClick={() => {
                    const p = presets.find((x) => x.id === r.id)
                    if (p) choose(p)
                  }}
                  title="눌러서 이 전략 설명 보기"
                >
                  <td className="num muted">{i === 0 ? <Trophy size={14} className="bt-gold" aria-label="1위" /> : i + 1}</td>
                  <td><b>{r.name}</b> <small className="muted">{r.category_label}</small></td>
                  <td><Spark values={r.equity} up={r.return_pct >= 0} /></td>
                  <td className={`r num ${pctClass(r.return_pct)}`}><b>{fmtPct(r.return_pct)}</b></td>
                  <td className={`r num ${pctClass(r.beat_hold_pct)}`}>{fmtPct(r.beat_hold_pct)}p</td>
                  <td className="r num down">{fmtPct(r.max_drawdown_pct)}</td>
                  <td className="r num">{r.trades}회</td>
                  <td className="r num">{r.win_rate_pct == null ? '-' : `${r.win_rate_pct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">각 전략의 권장 익절·손절을 적용한 결과예요. 과거에 잘 맞았다고 앞으로도 잘 맞는다는 뜻은 아니에요.</p>
        </section>
      )}

      {/* 단일 전략 결과 */}
      <section className="card bt-result">
        <div className="card-head">
          <h2>{result ? `${result.name} · ${result.strategy}` : '백테스트 결과'}</h2>
          {m && (
            <span className={`tt-pill num ${beat >= 0 ? 'up' : 'down'}`}>
              {beat >= 0 ? <CircleCheck size={12} aria-hidden="true" /> : null} 단순 보유 대비 {fmtPct(beat)}p
            </span>
          )}
        </div>
        {!result ? (
          <p className="empty">{name || '종목'}에 전략을 골라 실행하면 여기에 결과가 나와요</p>
        ) : (
          <>
            <div className="ind-cards">
              <Metric label="전략 수익률" value={fmtPct(m.total_return_pct)} cls={pctClass(m.total_return_pct)} />
              <Metric label="단순 보유" value={fmtPct(m.buy_and_hold_pct)} cls={pctClass(m.buy_and_hold_pct)} />
              <Metric label="최대 낙폭(MDD)" value={fmtPct(m.max_drawdown_pct)} cls="down" />
              <Metric label="매매 횟수" value={`${m.trades}회`} />
              <Metric label="승률" value={m.win_rate_pct == null ? '-' : `${m.win_rate_pct}%`} />
              <Metric label="최종 자산" value={money(m.final_equity)} />
            </div>
            <EquityChart rows={result.equity} label="전략 자산" />
            <DailyChart rows={result.chart} points={result.points} events={events} height={240} />
            <MarketEvents events={events} currentDate={form.end || result.chart.at(-1)?.date} />
            <div className="scroll">
              <table className="table">
                <thead>
                  <tr><th>매수일</th><th className="r">매수가</th><th>매도일</th><th className="r">매도가</th><th className="r">수익률</th><th>사유</th></tr>
                </thead>
                <tbody>
                  {result.trades.map((t, i) => (
                    <tr key={i}>
                      <td className="num">{t.entry_date}</td>
                      <td className="r num">{money(t.entry_price)}</td>
                      <td className="num">{t.exit_date ?? '-'}</td>
                      <td className="r num">{t.exit_price == null ? '-' : money(t.exit_price)}</td>
                      <td className={`r num ${pctClass(t.return_pct)}`}>{fmtPct(t.return_pct)}</td>
                      <td className="muted">{t.exit_reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
