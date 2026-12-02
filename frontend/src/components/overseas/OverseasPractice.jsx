import { useCallback, useEffect, useState } from 'react'
import { Bell, Check, TriangleAlert } from 'lucide-react'
import { api } from '../../api.js'
import { fmtDateTime, fmtNum, fmtPct, fmtShortDateTime, pctClass } from '../../format.js'
import ExplainPanel, { useExplain } from '../ExplainPanel.jsx'
import AlertFeed from '../AlertFeed.jsx'
import AnomalyPanel from '../AnomalyPanel.jsx'
import TvChart from '../education/practice/TvChart.jsx'
import { RANGES, periodChange } from '../education/practice/trade.js'
import { fxAdvice, rateChange, rateText, signedUsd, signedWon, totalAssetsWon, usd, won } from './fx.js'

export default function OverseasPractice({ alerts = [] }) {
  const [overview, setOverview] = useState(null)
  const [account, setAccount] = useState(null)
  const [symbol, setSymbol] = useState('AAPL')
  const [chart, setChart] = useState([])
  const [side, setSide] = useState('buy')
  const [tradeTab, setTradeTab] = useState('buy')
  const [quantity, setQuantity] = useState(1)
  const [range, setRange] = useState('3M')
  const [chartKind, setChartKind] = useState('line')
  const [query, setQuery] = useState('')
  const [listTab, setListTab] = useState('all')
  const [exchange, setExchange] = useState('')
  const [watch, setWatch] = useState([])
  const [message, setMessage] = useState(null)
  const [anomalies, setAnomalies] = useState([])
  const [busy, setBusy] = useState(false)
  const explain = useExplain()

  const load = useCallback(async () => {
    const [market, wallet] = await Promise.all([api.overseasOverview(query, exchange), api.overseasAccount()])
    setOverview(market)
    setAccount(wallet)
  }, [query, exchange])

  useEffect(() => {
    const id = setTimeout(
      () => load().catch((error) => setMessage({ ok: false, text: error.message })),
      query ? 350 : 0,
    )
    return () => clearTimeout(id)
  }, [load])

  useEffect(() => {
    setChart([])
    setAnomalies([])
    Promise.all([api.overseasChart(symbol), api.overseasAnomalies(symbol)])
      .then(([bars, found]) => { setChart(bars); setAnomalies(found) })
      .catch(() => { setChart([]); setAnomalies([]) })
  }, [symbol])

  const overseasAlerts = alerts.filter((item) => item.market === 'overseas')

  useEffect(() => {
    if (overview?.stocks?.length && !overview.stocks.some((row) => row.symbol === symbol)) {
      setSymbol(overview.stocks[0].symbol)
    }
  }, [overview, symbol])

  const stock = overview?.stocks?.find((row) => row.symbol === symbol)
  const rows = overview?.stocks?.filter((row) => {
    if (listTab === 'watch' && !watch.includes(row.symbol)) return false
    const needle = query.trim().toLowerCase()
    return !needle || row.symbol.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle)
  }) ?? []
  const positions = account?.positions ?? []
  const held = positions.find((row) => row.symbol === symbol)?.quantity ?? 0
  const estimate = (stock?.price ?? 0) * Number(quantity || 0)
  const shown = chart.slice(-RANGES.find((item) => item.key === range).days)
  const periodReturn = periodChange(shown)
  const stockWeight = account?.total_assets ? account.stock_value / account.total_assets * 100 : 0
  const cashWeight = 100 - stockWeight
  const highestWeight = positions.reduce(
    (max, row) => Math.max(max, account?.total_assets ? row.value / account.total_assets * 100 : 0),
    0,
  )
  const fx = account?.fx ?? null
  const fxChange = rateChange(fx)
  const bookStep = Math.max((stock?.price ?? 1) * 0.001, 0.01)
  const asks = [3, 2, 1].map((step) => (stock?.price ?? 0) + bookStep * step)
  const bids = [1, 2, 3].map((step) => (stock?.price ?? 0) - bookStep * step)

  const order = async () => {
    setBusy(true)
    try {
      await api.overseasOrder(symbol, side, Number(quantity))
      setMessage({ ok: true, text: `${symbol} ${quantity}주 ${side === 'buy' ? '매수' : '매도'}가 체결됐어요.` })
      await load()
    } catch (error) {
      setMessage({ ok: false, text: error.message })
    } finally {
      setBusy(false)
    }
  }

  const reset = async () => {
    if (!window.confirm('해외주식 가상계좌를 $100,000로 초기화할까요?')) return
    setAccount(await api.overseasReset())
    setMessage(null)
  }

  if (!overview || !account) return <p className="empty">해외주식 가상계좌 불러오는 중...</p>

  return (
    <div className="paper-content practice overseas-practice">
      <div className="feed-status real">
        <span className="dot" /> 한국투자 미국주식 지연 시세
        <span className="muted small">· 미국장 {overview.market_open ? '운영 중' : '마감'} · 실제 주문은 나가지 않아요</span>
      </div>

      <section className="card account-bar">
        <div className="ind-cards five">
          <div className="ind-card"><span>총 자산</span><b>{usd(account.total_assets)}</b></div>
          <div className="ind-card"><span>수익률</span><b className={pctClass(account.profit_rate)}>{fmtPct(account.profit_rate)}</b></div>
          <div className="ind-card"><span>달러 현금</span><b>{usd(account.cash)}</b></div>
          <div className="ind-card"><span>주식 평가금액</span><b>{usd(account.stock_value)}</b></div>
          <div className="ind-card"><span>원화 환산</span><b>{won(totalAssetsWon(account, overview.usd_krw))}</b></div>
        </div>
        <div className="fx-summary">
          <div className="portfolio-summary">
            <div><span>원화 기준 손익</span><b className={pctClass(fx?.profit_krw)}>{signedWon(fx?.profit_krw)}</b>{fx && <small className={pctClass(fx.profit_rate_krw)}>{fmtPct(fx.profit_rate_krw)}</small>}</div>
            <div><span>주식 손익 (달러 손익 환산)</span><b className={pctClass(fx?.price_profit_krw)}>{signedWon(fx?.price_profit_krw)}</b></div>
            <div><span>환차손익 (환율 변화)</span><b className={pctClass(fx?.fx_profit_krw)}>{signedWon(fx?.fx_profit_krw)}</b></div>
            <div><span>환율 (시작 → 현재)</span><b>{fxChange ? `${rateText(fxChange.from)} → ${rateText(fxChange.to)}` : '-'}</b>{fxChange && <small className={pctClass(fxChange.diff)}>{fmtPct(fxChange.pct)}</small>}</div>
          </div>
          <p className="muted small">원화 기준 손익 = 주식 손익 + 환차손익 · {fxAdvice(fx)}</p>
        </div>
        <div className="account-foot">
          <p className="muted small">가상 달러 $100,000로 시작 · 수수료 0.25% · 환율 {rateText(fx?.usd_krw ?? overview.usd_krw)}{(fx?.rate_date || overview.rate_date) ? ` (${fx?.rate_date || overview.rate_date} 기준환율)` : ''}</p>
          <button className="btn btn-ghost" onClick={reset}>초기화</button>
        </div>
      </section>

      <section className="card portfolio-analysis">
        <div className="card-head">
          <div><h2>포트폴리오 분석</h2><p className="muted small">현재 총자산을 기준으로 계산한 비중이에요</p></div>
          <span className={`portfolio-risk ${highestWeight >= 50 ? 'danger' : highestWeight >= 30 ? 'caution' : 'good'}`}>
            {highestWeight >= 50 ? '집중 위험' : highestWeight >= 30 ? '집중 주의' : '분산 양호'}
          </span>
        </div>
        <div className="portfolio-summary">
          <div><span>현금 비중</span><b>{cashWeight.toFixed(2)}%</b></div>
          <div><span>주식 비중</span><b>{stockWeight.toFixed(2)}%</b></div>
          <div><span>보유 종목</span><b>{account.positions.length}개</b></div>
          <div><span>평가손익</span><b className={pctClass(account.profit)}>{signedUsd(account.profit)}</b></div>
        </div>
        <p className={`portfolio-advice ${highestWeight >= 50 ? 'danger' : highestWeight >= 30 ? 'caution' : 'good'}`}>한 종목에 자금이 지나치게 몰리지 않았는지 확인하며 연습해 보세요.</p>
        <div className="portfolio-performance">
          <div className="portfolio-performance-head"><h3>기간별 성과</h3><span className="muted small">내 계좌와 NASDAQ 비교</span></div>
          <div className="portfolio-performance-grid">
            {['1일', '1주', '1개월'].map((label) => <div key={label}><b>{label}</b><p className="muted small">내 계좌 기록 쌓는 중</p><p>NASDAQ 연결 준비 중</p></div>)}
          </div>
          <p className="muted portfolio-performance-note">오늘부터 계좌 가치를 기록하면 기간별 수익률을 비교할 수 있어요.</p>
        </div>
      </section>

      <div className="practice-grid" {...explain.handlers}>
        <section className="card stock-browser">
          <div className="card-head"><h2>종목 찾기</h2><div className="seg small-seg"><button className={listTab === 'all' ? 'on' : ''} onClick={() => setListTab('all')}>전체</button><button className={listTab === 'watch' ? 'on' : ''} onClick={() => setListTab('watch')}>★ 관심 {watch.length}</button></div></div>
          <input className="stock-search" type="search" placeholder="종목명 또는 코드 검색 (예: Apple, AAPL)" value={query} onChange={(event) => setQuery(event.target.value)} />
          <div className="browse-filters"><div className="seg small-seg"><button className={exchange === '' ? 'on' : ''} onClick={() => setExchange('')}>미국 전체</button><button className={exchange === 'NAS' ? 'on' : ''} onClick={() => setExchange('NAS')}>나스닥</button><button className={exchange === 'NYS' ? 'on' : ''} onClick={() => setExchange('NYS')}>뉴욕</button><button className={exchange === 'AMS' ? 'on' : ''} onClick={() => setExchange('AMS')}>아멕스</button></div><select aria-label="업종" disabled><option>전체 업종</option></select><select aria-label="정렬" disabled><option>검색순</option></select></div>
          <p className="muted small list-caption">한국투자 공식 미국 종목 마스터 · 화면 표시 종목만 현재가 조회</p>
          <div className="stock-list">
            <table className="table clickable">
              <tbody>{rows.map((row) => (
                <tr key={row.symbol} className={symbol === row.symbol ? 'active' : ''} onClick={() => setSymbol(row.symbol)}>
                  <td className="star-cell"><button className={`star ${watch.includes(row.symbol) ? 'on' : ''}`} onClick={(event) => { event.stopPropagation(); setWatch((items) => items.includes(row.symbol) ? items.filter((item) => item !== row.symbol) : [...items, row.symbol]) }}>{watch.includes(row.symbol) ? '★' : '☆'}</button></td>
                  <td className="stock-name"><b>{row.name}</b><small>{row.symbol} · {row.exchange}</small></td>
                  <td className="r num">{usd(row.price)}</td>
                  <td className={`r num ${pctClass(row.change_pct)}`}>{fmtPct(row.change_pct)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </section>

        <section className="card stock-detail">
          <div className="detail-head">
            <div><div className="detail-name"><h2>{stock?.name}</h2><button className={`star big ${watch.includes(symbol) ? 'on' : ''}`} onClick={() => setWatch((items) => items.includes(symbol) ? items.filter((item) => item !== symbol) : [...items, symbol])}>{watch.includes(symbol) ? '★' : '☆'}</button></div><span className="muted small">{symbol} · {stock?.exchange} · 미국주식</span></div>
            <div className="detail-price"><b>{usd(stock?.price)}</b><span className={pctClass(stock?.change_pct)}>{fmtPct(stock?.change_pct)}</span></div>
          </div>
          <div className="ind-cards four"><div className="ind-card"><span>시가</span><b>{usd(stock?.open)}</b></div><div className="ind-card"><span>고가</span><b className="up">{usd(stock?.high)}</b></div><div className="ind-card"><span>저가</span><b className="down">{usd(stock?.low)}</b></div><div className="ind-card"><span>거래량</span><b>{fmtNum(stock?.volume)}</b></div></div>
          <div className="fundamentals-wrap"><div className="fundamentals-head"><b>종목 기본정보</b><small className="muted">해외 정보 연동 준비 중</small></div><div className="fundamentals-grid"><div><span>시가총액</span><b>-</b></div><div><span>PER</span><b>-</b></div><div><span>PBR</span><b>-</b></div><div><span>52주 최고</span><b>-</b></div><div><span>52주 최저</span><b>-</b></div></div></div>
          <div className="card-head chart-head"><span className="muted small">일봉 차트 {periodReturn != null && <>· 기간 수익률 <b className={pctClass(periodReturn)}>{fmtPct(periodReturn)}</b></>}</span><div className="chart-tools"><div className="seg small-seg"><button className={chartKind === 'line' ? 'on' : ''} onClick={() => setChartKind('line')}>선</button><button className={chartKind === 'candle' ? 'on' : ''} onClick={() => setChartKind('candle')}>캔들</button></div><div className="seg small-seg">{RANGES.map((item) => <button key={item.key} className={range === item.key ? 'on' : ''} onClick={() => setRange(item.key)}>{item.label}</button>)}</div></div></div>
          <div className="overseas-chart">
            {chart.length ? (
              <TvChart bars={chart} kind={chartKind} days={RANGES.find((item) => item.key === range).days} title={`${stock?.name ?? symbol} (${symbol}) 일봉`} decimals={2} />
            ) : <p className="empty">일봉 차트를 불러오는 중입니다.</p>}
          </div>
        </section>

        <ExplainPanel explain={explain} />

        <section className="card trade-box">
          <div className="seg trade-tabs"><button className={tradeTab === 'buy' ? 'on buy' : ''} onClick={() => { setTradeTab('buy'); setSide('buy') }}>매수</button><button className={tradeTab === 'sell' ? 'on sell' : ''} onClick={() => { setTradeTab('sell'); setSide('sell') }}>매도</button><button className={tradeTab === 'auto' ? 'on auto' : ''} onClick={() => setTradeTab('auto')}>자동매매</button></div>
          {tradeTab === 'auto' ? <div className="trade-auto"><p className="msg-err small">해외주식 자동매매는 다음 기능에서 연결됩니다.</p><div className="empty">해외 종목 자동매매 전략 준비 중</div></div> : <div className="trade-split">
            <div className="orderbook"><div className="ob-head muted small"><span>잔량</span><span>호가</span></div><div className="ob-list">{asks.map((price, index) => <div className="ob-row ask" key={price}><span className="ob-qty">{(index + 1) * 120}</span><span className="ob-price">{usd(price)}</span></div>)}{bids.map((price, index) => <div className="ob-row bid" key={price}><span className="ob-qty">{(index + 1) * 140}</span><span className="ob-price">{usd(price)}</span></div>)}</div><div className="ob-foot muted small"><span>매도 720</span><span>매수 840</span></div><p className="muted small ob-note">현재 지연 시세를 기준으로 만든 연습용 호가예요</p></div>
          <div className="order-form order-panel">
            <div className="seg small-seg order-type"><button disabled>지정가</button><button className="on">시장가</button></div>
            <p className="muted small">시장가 · 현재 지연 시세로 바로 체결</p>
            <div className="quote"><span>현재가</span><b className="big-price">{usd(stock?.price)}</b></div>
            <label className="qty-row">수량 <input type="number" min="1" max="10000" value={quantity} onChange={(event) => setQuantity(event.target.value)} /> 주</label>
            <p className="estimate">예상 주문금액 <b>{usd(estimate)}</b></p>
            <button className={`btn-primary order-go ${side}`} disabled={busy || !stock?.price || Number(quantity) < 1} onClick={order}>
              {stock?.name} {quantity}주 {side === 'buy' ? '매수' : '매도'}
            </button>
            {message && <p className={message.ok ? 'msg-ok' : 'msg-err'}>{message.text}</p>}
          </div>
          </div>}
          <div className="open-orders"><div className="card-head"><h3>미체결</h3><span className="muted small">0건</span></div><p className="empty small">걸어 둔 주문이 없어요</p></div>
        </section>
      </div>

      <div className="practice-bottom overseas-bottom">
        <section className="card">
          <div className="card-head"><h2>보유 종목</h2><span className="muted small">{account.positions.length}종목</span></div>
          {account.positions.length ? <table className="table clickable"><thead><tr><th>종목</th><th className="r">수량</th><th className="r">평단 · 매수 환율</th><th className="r">평가손익 · 원화</th></tr></thead><tbody>{account.positions.map((row) => (
            <tr key={row.symbol} onClick={() => setSymbol(row.symbol)}>
              <td>{row.symbol}</td>
              <td className="r">{row.quantity}</td>
              <td className="r">{usd(row.avg_price)}<small className="fx-sub muted">{rateText(row.avg_fx_rate)}</small></td>
              <td className={`r ${pctClass(row.profit)}`}>{signedUsd(row.profit)} ({fmtPct(row.profit_rate)})<small className={`fx-sub ${pctClass(row.profit_krw)}`}>{signedWon(row.profit_krw)}{row.fx_profit_krw != null && ` (환차 ${signedWon(row.fx_profit_krw)})`}</small></td>
            </tr>
          ))}</tbody></table> : <p className="empty">아직 보유 종목이 없습니다.</p>}
        </section>
        <section className="card">
          <div className="card-head"><h2>연습 미션</h2><span className="muted small">{account.trades.length ? '1/3' : '0/3'}</span></div>
          <ul className="missions"><li className={account.trades.length ? 'done' : ''}><span className="check">{account.trades.length > 0 && <Check size={13} strokeWidth={3} aria-hidden />}</span><div><b>첫 해외주식 매수</b><p className="muted small">미국 종목을 1주 이상 사 보세요</p></div></li><li><span className="check"/><div><b>두 종목 분산투자</b><p className="muted small">서로 다른 미국 종목을 보유해 보세요</p></div></li><li><span className="check"/><div><b>수익 실현</b><p className="muted small">보유 종목을 매도해 보세요</p></div></li></ul>
        </section>
        <section className="card trade-log-card">
          <div className="card-head"><h2>거래 기록</h2><span className="muted small">최근 30건</span></div>
          {account.trades.length ? (
            <div className="trade-log-scroll">
              <table className="table trade-log">
                <thead>
                  <tr><th>날짜</th><th>종목</th><th>구분</th><th className="r">수량</th><th className="r">체결가 · 환율</th><th className="r">실현손익</th></tr>
                </thead>
                <tbody>{account.trades.map((row) => (
                  <tr key={row.id}>
                    <td className="tl-date muted num" title={fmtDateTime(row.created_at)}>{fmtShortDateTime(row.created_at)}</td>
                    <td className="tl-name" title={row.symbol}>{row.symbol}</td>
                    <td className={`tl-side ${row.side === 'buy' ? 'up' : 'down'}`}>{row.side === 'buy' ? '매수' : '매도'}</td>
                    <td className="tl-qty r num">{fmtNum(row.quantity)}주</td>
                    <td className="tl-price r num" title={row.amount_krw != null ? `체결금액 약 ${won(row.amount_krw)}` : undefined}>{usd(row.price)}<small className="fx-sub muted">{rateText(row.fx_rate)}</small></td>
                    <td className={`tl-pnl r num ${pctClass(row.realized_pnl)}`}>
                      {row.realized_pnl == null ? '' : signedUsd(row.realized_pnl)}
                      {row.realized_pnl_krw != null && <small className={`fx-sub ${pctClass(row.realized_pnl_krw)}`}>{signedWon(row.realized_pnl_krw)}</small>}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p className="empty">아직 거래 기록이 없습니다.</p>}
        </section>
      </div>

      <div className="practice-folds">
        <details className="beginner-fold card">
          <summary><span><Bell size={15} aria-hidden /> 실시간 알림</span><small>{overseasAlerts.length ? `${fmtNum(overseasAlerts.length)}건 · ` : ''}클릭해서 펼치기</small></summary>
          <div className="beginner-fold-body"><AlertFeed alerts={overseasAlerts} /></div>
        </details>
        <details className="beginner-fold card">
          <summary><span><TriangleAlert size={15} aria-hidden /> AI 이상거래 탐지</span><small>{anomalies.length ? `${fmtNum(anomalies.length)}건 · ` : ''}클릭해서 펼치기</small></summary>
          <div className="beginner-fold-body">
            <AnomalyPanel anomalies={anomalies} onSelect={setSymbol} subtitle="해외 일봉 룰 분석 · 40점 주의 · 60점 경고 · 80점 위험" />
          </div>
        </details>
      </div>
    </div>
  )
}
