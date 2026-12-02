import { useEffect, useState } from 'react'
import { Search, X } from 'lucide-react'
import { api } from '../../api.js'
import { fmtPct, pctClass } from '../../format.js'
import { MARKET_SORTS, MARKET_TABS, marketRows, moneyOf } from './travel.js'

// 그날의 시장: 검색으로 새 종목 담기 + 그날 기준 등락률·거래량으로 둘러보기
// rows: GET /timemachine/sessions/{id}/market 의 rows (미래 시세 없음)
export default function MarketPanel({ rows, date, focus, pending, market = 'domestic', onFocus }) {
  const [tab, setTab] = useState('all')
  const [sort, setSort] = useState('change')
  const [q, setQ] = useState('')
  const [found, setFound] = useState([])
  const query = q.trim()
  const money = moneyOf(market)

  useEffect(() => {
    if (!query) return setFound([])
    let alive = true
    const t = setTimeout(() => {
      const load = market === 'overseas' ? api.overseasOverview(query).then((d) => d.stocks) : api.stocksSearch(query)
      load.then((d) => alive && setFound(d.slice(0, 8))).catch(() => alive && setFound([]))
    }, 250)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [market, query])

  const pick = (symbol) => {
    setQ('')
    onFocus(symbol)
  }
  const list = marketRows(rows ?? [], tab, sort)

  return (
    <section className="card tt-market" aria-label="그날의 시장">
      <div className="card-head">
        <h2>그날의 시장</h2>
        <span className="muted small num">{date} 종가</span>
      </div>

      <div className="tt-search">
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          placeholder="종목명·코드로 찾아 담기"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="종목 검색"
        />
        {q && (
          <button type="button" className="icon-btn" onClick={() => setQ('')} aria-label="검색어 지우기"><X size={14} /></button>
        )}
      </div>

      {query ? (
        <ul className="tt-found">
          {found.length === 0 ? (
            <li className="muted small">검색 결과가 없어요</li>
          ) : (
            found.map((r) => (
              <li key={r.symbol}>
                <button type="button" onClick={() => pick(r.symbol)} disabled={pending === r.symbol}>
                  <b>{r.name}</b>
                  <small className="muted">{r.symbol}{r.sector ? ` · ${r.sector}` : ''}</small>
                  <span className="tt-found-cta">{pending === r.symbol ? '불러오는 중...' : '차트 열기'}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : (
        <>
          <div className="tt-tabs" role="tablist">
            {MARKET_TABS.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'is-on' : ''} onClick={() => setTab(t.key)}>
                {t.label}
              </button>
            ))}
          </div>
          <div className="tt-sorts">
            {MARKET_SORTS.map((s) => (
              <button key={s.key} type="button" className={`tt-chip sm${sort === s.key ? ' is-on' : ''}`} onClick={() => setSort(s.key)}>
                {s.label}
              </button>
            ))}
          </div>
          {rows == null ? (
            <p className="empty">그날 시세를 모으는 중...</p>
          ) : list.length === 0 ? (
            <p className="empty">{tab === 'held' ? '아직 보유한 종목이 없어요' : '종목이 없어요. 위에서 검색해 담아 보세요'}</p>
          ) : (
            <ul className="tt-mlist">
              {list.map((r) => (
                <li key={r.symbol}>
                  <button
                    type="button"
                    className={`tt-mrow${r.symbol === focus ? ' is-on' : ''}`}
                    onClick={() => onFocus(r.symbol)}
                    disabled={pending === r.symbol}
                  >
                    <span className="tt-mname">
                      <b>{r.name}</b>
                      <small className="muted">
                        {r.symbol}
                        {r.held && <span className="tt-dot" title="보유 중">보유</span>}
                        {sort === 'volume' && r.volume_ratio != null && <span className="num"> · 거래량 {r.volume_ratio}배</span>}
                        {sort === 'week' && r.return_5d_pct != null && <span className={`num ${pctClass(r.return_5d_pct)}`}> · 5일 {fmtPct(r.return_5d_pct)}</span>}
                        {!r.traded && <span> · 거래 없음</span>}
                      </small>
                    </span>
                    <span className="tt-mprice">
                      <b className="num">{money(r.price)}</b>
                      <span className={`tt-pill num ${pctClass(r.change_pct)}`}>{fmtPct(r.change_pct)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
