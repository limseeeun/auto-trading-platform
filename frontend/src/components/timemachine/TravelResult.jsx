import { Archive, Trophy } from 'lucide-react'
import { fmtNum, fmtPct, pctClass } from '../../format.js'
import { EquityChart } from './DailyChart.jsx'
import ReviewReport from './ReviewReport.jsx'
import { moneyOf, travelDate } from './travel.js'

// 여행 결과: 내 수익률 vs 첫 종목 단순 보유·대표 전략, 자산 곡선, 종목별 성적, 거래 복기
export default function TravelResult({ result, view, market = 'domestic', onRestart }) {
  const money = moneyOf(market)
  const me = result.ranking.find((r) => r.me)
  const rank = result.ranking.findIndex((r) => r.me) + 1
  const base = result.ranking.find((r) => !r.me && r.name.endsWith('단순 보유'))
  const max = Math.max(...result.ranking.map((r) => Math.abs(r.return_pct)), 1)
  const from = travelDate(result.period.start)
  const to = travelDate(result.period.end)

  return (
    <div className="tt-result">
      <section className="tt-result-hero">
        <div>
          <span className="tt-kicker">여행을 마쳤어요</span>
          <h3 className="num">{from.dots} → {to.dots}</h3>
          <p className="muted">{result.period.days}거래일 · 매매 {view.trades.length}건 · {result.by_symbol.length}종목</p>
        </div>
        <div className="tt-result-score">
          <span className="muted small">나의 수익률</span>
          <b className={`num ${pctClass(me?.return_pct)}`}>{fmtPct(me?.return_pct)}</b>
          <span className="muted small num">
            최종 자산 {money(result.metrics.final_equity)}
            {base && <> · {result.benchmark} 그냥 들고 있었다면 {fmtPct(base.return_pct)}</>}
          </span>
        </div>
        <div className="tt-result-rank">
          <Trophy size={18} aria-hidden="true" />
          <b className="num">{rank}위</b>
          <span className="muted small">/ {result.ranking.length}</span>
        </div>
        <button type="button" className="btn" onClick={onRestart}><Archive size={14} aria-hidden="true" /> 기록장 · 새 여행</button>
      </section>

      <div className="tt-result-grid">
        <section className="card">
          <div className="card-head"><h2>같은 기간 비교</h2><span className="muted small">전략은 {result.benchmark} 기준</span></div>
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
        </section>

        <section className="card">
          <div className="card-head"><h2>종목별 성적</h2></div>
          {result.by_symbol.length === 0 ? (
            <p className="empty">매매한 종목이 없어요</p>
          ) : (
            <table className="table">
              <thead>
                <tr><th>종목</th><th className="r">매매</th><th className="r">실현</th><th className="r">보유 평가</th><th className="r">합계</th></tr>
              </thead>
              <tbody>
                {result.by_symbol.map((r) => (
                  <tr key={r.symbol}>
                    <td><b>{r.name}</b> <small className="muted">{r.qty ? `${fmtNum(r.qty)}주 보유` : ''}</small></td>
                    <td className="r num">{r.trades}회</td>
                    <td className={`r num ${pctClass(r.realized_pnl)}`}>{money(r.realized_pnl)}</td>
                    <td className={`r num ${pctClass(r.unrealized_pnl)}`}>{money(r.unrealized_pnl)}</td>
                    <td className={`r num ${pctClass(r.total_pnl)}`}><b>{money(r.total_pnl)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <section className="card">
        <div className="card-head"><h2>자산 흐름</h2><span className="muted small">점선: {result.benchmark} 단순 보유</span></div>
        <EquityChart rows={result.equity} label="나의 자산" />
      </section>

      {result.review && (
        <section className="card">
          <ReviewReport
            review={result.review}
            trades={view.trades}
            chart={view.chart}
            events={view.events}
            market={market}
            currency={result.currency ?? view.currency}
            sessionId={view.id}
          />
        </section>
      )}
    </div>
  )
}
