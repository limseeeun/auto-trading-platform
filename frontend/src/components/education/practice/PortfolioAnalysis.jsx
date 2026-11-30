import { fmtWon, pctClass } from '../../../format.js'

const allocationPct = (value) => `${Number(value ?? 0).toFixed(2)}%`

function AllocationRows({ rows, kind }) {
  if (!rows.length) return <p className="empty compact">보유 종목이 생기면 비중을 분석해 드려요.</p>
  return (
    <div className="portfolio-rows">
      {rows.map((row) => {
        const key = kind === 'stock' ? row.symbol : row.sector
        const label = kind === 'stock' ? row.name : row.sector
        return (
          <div className="portfolio-row" key={key}>
            <div><b>{label}</b><span className="muted num">{fmtWon(row.value)} · {allocationPct(row.weight_pct)}</span></div>
            <div className="portfolio-track"><i style={{ width: `${Math.min(row.weight_pct, 100)}%` }} /></div>
            {kind === 'stock' && <small className={pctClass(row.pnl)}>평가손익 {row.pnl > 0 ? '+' : ''}{fmtWon(row.pnl)}</small>}
          </div>
        )
      })}
    </div>
  )
}

export default function PortfolioAnalysis({ data }) {
  if (!data) return <section className="card portfolio-analysis"><p className="empty">포트폴리오 분석 중...</p></section>
  return (
    <section className="card portfolio-analysis">
      <div className="card-head">
        <div><h2>포트폴리오 분석</h2><p className="muted small">현재 총자산을 기준으로 계산한 비중이에요</p></div>
        <span className={`portfolio-risk ${data.concentration.level}`}>{data.concentration.label}</span>
      </div>
      <div className="portfolio-summary">
        <div><span>현금 비중</span><b>{allocationPct(data.cash_weight_pct)}</b></div>
        <div><span>주식 비중</span><b>{allocationPct(data.stock_weight_pct)}</b></div>
        <div><span>보유 종목</span><b>{data.position_count}개</b></div>
        <div><span>평가손익</span><b className={pctClass(data.unrealized_pnl)}>{data.unrealized_pnl > 0 ? '+' : ''}{fmtWon(data.unrealized_pnl)}</b></div>
      </div>
      <p className={`portfolio-advice ${data.concentration.level}`}>{data.concentration.message}</p>
      <div className="portfolio-performance">
        <div className="portfolio-performance-head">
          <h3>기간별 성과</h3>
          <span className="muted small">내 계좌와 KOSPI 비교</span>
        </div>
        <div className="portfolio-performance-grid">
          {(data.performance ?? []).map((row) => (
            <div key={row.days}>
              <b>{row.label}</b>
              {row.portfolio_return_pct == null ? (
                <p className="muted small">내 계좌 기록 쌓는 중</p>
              ) : (
                <p>내 계좌 <strong className={pctClass(row.portfolio_return_pct)}>{row.portfolio_return_pct > 0 ? '+' : ''}{row.portfolio_return_pct.toFixed(2)}%</strong></p>
              )}
              <p>KOSPI <span className={pctClass(row.benchmark_return_pct)}>{row.benchmark_return_pct == null ? '연결 안 됨' : `${row.benchmark_return_pct > 0 ? '+' : ''}${row.benchmark_return_pct.toFixed(2)}%`}</span></p>
              {row.excess_return_pct != null && <small className={pctClass(row.excess_return_pct)}>시장 대비 {row.excess_return_pct > 0 ? '+' : ''}{row.excess_return_pct.toFixed(2)}%p</small>}
            </div>
          ))}
        </div>
        <p className="muted portfolio-performance-note">오늘부터 하루 한 번 계좌 가치를 기록해요. 1일·1주·1개월이 지나면 해당 기간 수익률이 표시됩니다.</p>
      </div>
      <div className="portfolio-columns">
        <div><h3>종목별 비중</h3><AllocationRows rows={data.stocks} kind="stock" /></div>
        <div><h3>업종별 비중</h3><AllocationRows rows={data.sectors} kind="sector" /></div>
      </div>
    </section>
  )
}
