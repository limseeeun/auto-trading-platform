import { Clock3, Earth, RefreshCw } from 'lucide-react'
import { fmtNum, fmtPct, pctClass } from '../../format.js'
import { usePolling } from '../../hooks.js'
import { api } from '../../api.js'

export default function OverseasPage({ context = 'paper' }) {
  const { data, error } = usePolling(api.overseasOverview, 30000)

  return (
    <div className="tm-main overseas-page">
      <section className="overseas-hero card">
        <div>
          <span className="overseas-kicker"><Earth size={15} /> 미국시장</span>
          <h2>{context === 'timemachine' ? '해외주식 타임머신' : '해외주식 모의투자'}</h2>
          <p>한국투자 지연 시세를 달러와 원화 환산 금액으로 함께 확인합니다.</p>
        </div>
        <div className="overseas-statuses">
          <span className={`overseas-status ${data?.market_open ? 'open' : ''}`}>
            미국장 {data?.market_open ? '운영 중' : '마감'}
          </span>
          <span className="overseas-rate">
            USD/KRW {data?.usd_krw ? `${fmtNum(data.usd_krw)}원` : '환율 확인 불가'}
            {data?.rate_date && <small>{data.rate_date} 기준</small>}
          </span>
        </div>
      </section>

      <div className="overseas-notice">
        <Clock3 size={15} /> 무료 지연 시세이며 실제 주문 가격과 다를 수 있습니다. 미국 휴장일은 시세 제공 여부로도 확인하세요.
      </div>

      {error && <div className="error">해외주식 정보를 불러오지 못했습니다: {error}</div>}
      {!data && !error && <div className="empty"><RefreshCw size={16} /> 해외주식 정보를 불러오는 중입니다.</div>}

      <section className="overseas-grid">
        {data?.stocks?.map((stock) => (
          <article className="card overseas-stock" key={stock.symbol}>
            <header>
              <div>
                <b>{stock.symbol}</b>
                <span>{stock.name}</span>
              </div>
              <small>NASDAQ</small>
            </header>
            {stock.price ? (
              <>
                <strong>${fmtNum(stock.price)}</strong>
                <span className={pctClass(stock.change_pct)}>
                  {stock.change > 0 ? '+' : ''}{fmtNum(stock.change)} · {fmtPct(stock.change_pct)}
                </span>
                <footer>약 {fmtNum(stock.price_krw)}원</footer>
              </>
            ) : (
              <div className="overseas-unavailable">
                한국투자 API 키를 등록하면 시세가 표시됩니다.
              </div>
            )}
          </article>
        ))}
      </section>

      <section className="card overseas-next">
        <b>{context === 'timemachine' ? '해외 과거 시세 준비 단계예요' : '현재는 해외 시세 조회 단계예요'}</b>
        <p>
          {context === 'timemachine'
            ? '미국 주식 과거 시세 재생과 당시 사건 연결은 다음 기능으로 추가합니다.'
            : '달러 가상 잔고와 미국 주식 매수·매도는 다음 기능으로 추가합니다.'}
        </p>
      </section>
    </div>
  )
}
