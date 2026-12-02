import { useEffect, useState } from 'react'
import { api } from '../../../api.js'
import { fmtNum, fmtPct, pctClass } from '../../../format.js'
import PriceLimitBadge from '../../common/PriceLimitBadge.jsx'
import { RANGES, periodChange } from './trade.js'
import PriceAlertBox from './PriceAlertBox.jsx'
import TvChart from './TvChart.jsx'

const CHART_KEY = 'chartKind' // 선/캔들 선택을 이 브라우저에 기억

function loadKind() {
  try {
    return localStorage.getItem(CHART_KEY) === 'candle' ? 'candle' : 'line'
  } catch {
    return 'line'
  }
}

function fmtMarketCap(value) {
  if (!value) return '-'
  const trillion = value / 1_000_000_000_000
  if (trillion >= 1) return `${trillion.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}조원`
  return `${Math.round(value / 100_000_000).toLocaleString('ko-KR')}억원`
}

// 선택한 종목: 현재가, 일봉 차트 (주문은 TradeBox)
// limitHit: 현재가가 상한가·하한가에 닿았으면 'upper' | 'lower' (종목명 옆 배지)
export default function StockDetail({ symbol, info, watched, onToggleWatch, source, limitHit = null }) {
  const [bars, setBars] = useState(null)
  const [barsError, setBarsError] = useState(null)
  const [range, setRange] = useState('3M')
  const [kind, setKind] = useState(loadKind)
  const [fundamentals, setFundamentals] = useState(null)
  const pickKind = (k) => {
    setKind(k)
    try {
      localStorage.setItem(CHART_KEY, k)
    } catch {
      /* 저장 못 해도 이번 화면에서는 바뀐다 */
    }
  }

  // 일봉: 실패하면 이유를 보여 주고 15초 뒤 다시 시도. 시세 출처가 바뀌면 다시 받기
  useEffect(() => {
    let alive = true
    let timer
    setBars(null)
    setBarsError(null)
    const load = () =>
      api
        .stockDaily(symbol, 250)
        .then((d) => alive && (setBars(d), setBarsError(null)))
        .catch((e) => {
          if (!alive) return
          setBars([])
          setBarsError(e.message)
          timer = setTimeout(load, 15000)
        })
    load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [symbol, source])

  useEffect(() => {
    let alive = true
    setFundamentals(null)
    api.stockFundamentals(symbol).then((data) => alive && setFundamentals(data)).catch(() => alive && setFundamentals({}))
    return () => { alive = false }
  }, [symbol])

  const price = info?.price ?? 0
  const shown = bars?.slice(-RANGES.find((r) => r.key === range).days) ?? []
  const pc = periodChange(shown)

  if (!info) return <section className="card stock-detail"><p className="empty">종목 정보 불러오는 중...</p></section>

  return (
    <section className="card stock-detail">
      <div className="detail-head">
        <div>
          <div className="detail-name">
            <h2>{info.name}</h2>
            <button className={`star big ${watched ? 'on' : ''}`} onClick={() => onToggleWatch(symbol)} aria-label="관심종목">
              {watched ? '★' : '☆'}
            </button>
            <PriceLimitBadge hit={limitHit} />
            {info.warning && <span className="warn-tag">{info.warning}</span>}
          </div>
          <small className="muted">
            {symbol} · {info.market === 'KOSDAQ' ? '코스닥' : '코스피'} · {info.sector}
          </small>
        </div>
        <div className="detail-price">
          <b className={`num ${pctClass(info.change_pct)}`} data-explain="price">{price ? `${fmtNum(price)}원` : '-'}</b>
          {info.change_pct != null && (
            <span className={`num ${pctClass(info.change_pct)}`} data-explain="change">
              {info.change > 0 ? '▲' : info.change < 0 ? '▼' : ''} {fmtNum(Math.abs(info.change ?? 0))} ({fmtPct(info.change_pct)})
            </span>
          )}
        </div>
      </div>

      {info.open ? (
        <div className="ind-cards four">
          <div className="ind-card"><span>시가</span><b>{fmtNum(info.open)}</b></div>
          <div className="ind-card"><span>고가</span><b className="up">{fmtNum(info.high)}</b></div>
          <div className="ind-card"><span>저가</span><b className="down">{fmtNum(info.low)}</b></div>
          <div className="ind-card" data-explain="volume"><span className="term">거래량</span><b>{fmtNum(info.volume)}</b></div>
        </div>
      ) : null}

      <div className="fundamentals-wrap">
        <div className="fundamentals-head">
          <b>종목 기본정보</b>
          <small className="muted">
            {fundamentals == null
              ? '불러오는 중...'
              : fundamentals.source === 'kis'
                ? '한국투자 기준'
                : fundamentals.source === 'public_data' ? '공공데이터 기준' : '정보 없음'}
          </small>
        </div>
        <div className="fundamentals-grid">
          <div title="현재 주가에 발행주식수를 곱한 회사 전체의 시장 가치"><span>시가총액</span><b>{fundamentals ? fmtMarketCap(fundamentals.market_cap) : '-'}</b></div>
          <div title="주가를 주당순이익으로 나눈 값. 같은 업종끼리 비교할 때 사용해요"><span>PER</span><b>{fundamentals?.per ? `${fmtNum(fundamentals.per)}배` : '-'}</b></div>
          <div title="주가를 주당순자산으로 나눈 값. 회사의 장부 가치와 비교하는 지표예요"><span>PBR</span><b>{fundamentals?.pbr ? `${fmtNum(fundamentals.pbr)}배` : '-'}</b></div>
          <div title="최근 52주 동안 거래된 가격 중 가장 높은 값"><span>52주 최고</span><b className="up">{fundamentals?.high_52w ? `${fmtNum(fundamentals.high_52w)}원` : '-'}</b></div>
          <div title="최근 52주 동안 거래된 가격 중 가장 낮은 값"><span>52주 최저</span><b className="down">{fundamentals?.low_52w ? `${fmtNum(fundamentals.low_52w)}원` : '-'}</b></div>
        </div>
        {fundamentals && (!fundamentals.per || !fundamentals.pbr) && (
          <p className="muted fundamentals-note">PER·PBR은 한국투자 기본정보가 연결된 경우에만 표시돼요.</p>
        )}
      </div>

      <PriceAlertBox symbol={symbol} name={info.name} price={price} />

      <div className="card-head chart-head">
        <span className="muted small">
          일봉 차트{pc != null && <> · 기간 수익률 <b className={pctClass(pc)}>{fmtPct(pc)}</b></>}
        </span>
        <div className="chart-tools">
        <div className="seg small-seg" role="group" aria-label="차트 종류">
          <button className={kind === 'line' ? 'on' : ''} onClick={() => pickKind('line')}>선</button>
          <button className={kind === 'candle' ? 'on' : ''} onClick={() => pickKind('candle')}>캔들</button>
        </div>
        <div className="seg small-seg">
          {RANGES.map((r) => (
            <button key={r.key} className={range === r.key ? 'on' : ''} onClick={() => setRange(r.key)}>{r.label}</button>
          ))}
        </div>
        </div>
      </div>
      {bars == null ? (
        <p className="empty">차트 불러오는 중...</p>
      ) : shown.length === 0 ? (
        <p className="empty">
          {barsError ? `${barsError} · 잠시 후 다시 시도해요` : '과거 일봉 데이터가 없어요'}
        </p>
      ) : (
        <>
          <TvChart bars={bars} kind={kind} days={RANGES.find((r) => r.key === range).days} title={`${info.name} (${symbol}) 일봉`} />
        </>
      )}

    </section>
  )
}
