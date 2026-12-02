import { useEffect, useMemo, useRef, useState } from 'react'
import { CrosshairMode, LineStyle, createChart } from 'lightweight-charts'
import { Maximize2, RotateCcw } from 'lucide-react'
import { fmtNum } from '../../../format.js'
import ChartModal from '../../chart/ChartModal.jsx'
import IndicatorPicker from '../../chart/IndicatorPicker.jsx'
import { COLORS, INDICATORS, computeAll, indicatorName, toLine } from '../../chart/indicators.js'
import { createSync } from '../../chart/sync.js'
import useIndicatorPrefs from '../../chart/useIndicatorPrefs.js'
import '../../chart/chart.css'

const UP = COLORS.up
const DOWN = COLORS.down
const PANE_PX = 96 // 아래 칸(RSI·MACD·스토캐스틱) 하나의 높이
const AXIS_W = 72 // 가격 차트와 아래 칸의 오른쪽 축 폭을 맞춘다
const day = (t) => (typeof t === 'string' ? t : t && `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`)
const fmt2 = (v) => (v == null ? '-' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 2 }))
const priceText = (v, decimals = 0) =>
  v == null ? '-' : Number(v).toLocaleString('ko-KR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })

function applyTheme(c, theme = document.documentElement.dataset.theme) {
  const light = theme === 'light'
  c.applyOptions({
    layout: { background: { color: 'transparent' }, textColor: light ? '#65748a' : '#8b95a5', fontSize: 11 },
    grid: { vertLines: { color: light ? '#e6eaf0' : '#1f252f' }, horzLines: { color: light ? '#e6eaf0' : '#1f252f' } },
    rightPriceScale: { borderColor: light ? '#cbd3df' : '#262d39' },
    timeScale: { borderColor: light ? '#cbd3df' : '#262d39' },
  })
}

// 차트 하나 만들기 (가격 차트·아래 칸 공용). 테마가 바뀌면 따라 바뀐다
// logo: TradingView 표시(라이선스 출처 표기)는 가격 차트에 한 번만
function makeChart(el, { formatter, timeVisible, logo = true }) {
  const c = createChart(el, {
    autoSize: true,
    layout: { attributionLogo: logo },
    crosshair: { mode: CrosshairMode.Normal },
    rightPriceScale: { minimumWidth: AXIS_W },
    timeScale: { rightOffset: 4, minBarSpacing: 2, visible: timeVisible },
    localization: { locale: 'ko-KR', priceFormatter: formatter },
  })
  applyTheme(c)
  const onTheme = (event) => applyTheme(c, event.detail)
  window.addEventListener('theme:change', onTheme)
  return {
    c,
    dispose: () => {
      window.removeEventListener('theme:change', onTheme)
      c.remove()
    },
  }
}

const line = (c, color, extra = {}) =>
  c.addLineSeries({ color, lineWidth: 1.5, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, ...extra })

// 기준선 (RSI 70/30, 스토캐스틱 80/20, MACD 0)
const guide = (s, price) => s.createPriceLine({ price, color: 'rgba(125,135,148,0.55)', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true })
const fixed100 = { autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) }

// 아래 칸 하나: 자기 축을 가진 작은 차트. 가격 차트와 확대·이동·십자선이 함께 움직인다
function IndicatorPane({ id, bars, values, params, sync, height, showTime, onHover, label }) {
  const box = useRef(null)

  useEffect(() => {
    const { c, dispose } = makeChart(box.current, { formatter: (v) => fmt2(v), timeVisible: showTime, logo: false })
    c.priceScale('right').applyOptions({ scaleMargins: { top: 0.14, bottom: 0.08 } })
    // 가격 차트와 같은 날짜 칸을 갖도록 모든 날짜를 빈 값으로 먼저 넣는다
    c.addLineSeries({ lastValueVisible: false, priceLineVisible: false, visible: false }).setData(bars.map((b) => ({ time: b.date })))
    let main
    let mainValues
    if (id === 'rsi') {
      main = line(c, COLORS.rsi, fixed100)
      mainValues = values.rsi
      main.setData(toLine(bars, values.rsi))
      guide(main, params.rsi.upper)
      guide(main, params.rsi.lower)
    } else if (id === 'macd') {
      c.addHistogramSeries({ lastValueVisible: false, priceLineVisible: false }).setData(
        bars.flatMap((b, i) => {
          const v = values.macd.hist[i]
          return v == null ? [] : [{ time: b.date, value: v, color: v >= 0 ? 'rgba(242,85,90,0.55)' : 'rgba(76,143,245,0.55)' }]
        }),
      )
      main = line(c, COLORS.macd)
      mainValues = values.macd.line
      main.setData(toLine(bars, values.macd.line))
      line(c, COLORS.signal).setData(toLine(bars, values.macd.signal))
      guide(main, 0)
    } else {
      main = line(c, COLORS.stochK, fixed100)
      mainValues = values.stoch.k
      main.setData(toLine(bars, values.stoch.k))
      line(c, COLORS.stochD, fixed100).setData(toLine(bars, values.stoch.d))
      guide(main, params.stoch.upper)
      guide(main, params.stoch.lower)
    }
    const index = new Map(bars.map((b, i) => [b.date, i]))
    const leave = sync.add({ chart: c, series: main, valueAt: (t) => mainValues[index.get(day(t))] ?? null, onHover })
    return () => {
      leave()
      dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, bars, values, params, showTime])

  return (
    <div className="ci-pane" style={{ height }}>
      <span className="ci-pane-label num">{label}</span>
      <div ref={box} style={{ height: '100%' }} />
    </div>
  )
}

// 일봉 차트 (TradingView lightweight-charts) + 보조지표 + 크게 보기
//   마우스 휠 → 시간축 확대·축소, 끌기 → 좌우 이동, 가격축 끌기 → 세로로 늘이기·줄이기
//   작은 차트: (끌지 않고) 누르면 크게 보기 창 / 크게 보기 창: 더블클릭 → 처음 보기로
//   보조지표: 이동평균선·볼린저밴드·거래량은 가격 위에, RSI·MACD·스토캐스틱은 아래 칸(따로 축을 가진 차트)에
// bars: [{date: 'YYYY-MM-DD', open, high, low, close, volume}], kind: 'line' | 'candle', days: 처음 보여 줄 거래일 수
// title: 크게 보기 창 제목, expanded: 크게 보기 창 안의 차트인지, decimals: 가격 소수 자릿수 (해외주식 2)
export default function TvChart({ bars, kind, days, height = 260, title, expanded = false, decimals = 0 }) {
  const box = useRef(null)
  const chart = useRef(null)
  const series = useRef({})
  const sync = useMemo(() => createSync(), [])
  const [hover, setHover] = useState(null)
  const [big, setBig] = useState(false)
  const { ids, toggle, set, params, setParams, resetParams } = useIndicatorPrefs()
  const won = (v) => priceText(v, decimals)
  const panes = INDICATORS.filter((x) => x.kind === 'pane' && ids.includes(x.id)).map((x) => x.id)
  const paneH = expanded ? Math.min(150, Math.max(PANE_PX, Math.round(height * 0.16))) : PANE_PX
  const mainH = expanded ? height - panes.length * paneH : height
  const values = useMemo(() => computeAll(bars, ids, params), [bars, ids, params])
  const index = useMemo(() => new Map(bars.map((b, i) => [b.date, i])), [bars])
  const hoverAt = (t) => setHover(t ? day(t) : null)

  // 가격 차트는 한 번 만들고, 종류·데이터·지표가 바뀌면 시리즈만 바꾼다
  useEffect(() => {
    const { c, dispose } = makeChart(box.current, { formatter: (p) => priceText(p, decimals), timeVisible: true })
    chart.current = c
    return () => {
      dispose()
      chart.current = null
      series.current = {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 시간축은 맨 아래 차트에만
  useEffect(() => {
    chart.current?.applyOptions({ timeScale: { visible: panes.length === 0 } })
  }, [panes.length])

  // 작은 차트를 (끌지 않고) 누르면 크게 보기
  useEffect(() => {
    const c = chart.current
    if (!c || expanded) return undefined
    const onClick = (param) => param.point && setBig(true)
    c.subscribeClick(onClick)
    return () => c.unsubscribeClick(onClick)
  }, [expanded])

  useEffect(() => {
    const c = chart.current
    if (!c) return undefined
    for (const s of Object.values(series.current)) c.removeSeries(s)
    const made = {}
    const main =
      kind === 'candle'
        ? c.addCandlestickSeries({ upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN })
        : c.addAreaSeries({ lineColor: '#7c6cf2', topColor: 'rgba(124,108,242,0.35)', bottomColor: 'rgba(124,108,242,0)', lineWidth: 2 })
    main.setData(
      bars.map((b) =>
        kind === 'candle'
          ? { time: b.date, open: b.open || b.close, high: b.high || b.close, low: b.low || b.close, close: b.close }
          : { time: b.date, value: b.close },
      ),
    )
    made.main = main
    const withVolume = ids.includes('volume')
    if (withVolume) {
      made.volume = c.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume', lastValueVisible: false, priceLineVisible: false })
      made.volume.setData(bars.map((b) => ({ time: b.date, value: b.volume ?? 0, color: b.close >= b.open ? 'rgba(242,85,90,0.45)' : 'rgba(76,143,245,0.45)' })))
      c.priceScale('volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })
    }
    c.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: withVolume ? 0.24 : 0.06 } })
    for (const id of ['ma5', 'ma20', 'ma60', 'ma120']) {
      if (!values[id]) continue
      made[id] = line(c, COLORS[id])
      made[id].setData(toLine(bars, values[id]))
    }
    if (values.bb) {
      made.bbU = line(c, COLORS.band, { lineWidth: 1 })
      made.bbM = line(c, COLORS.band, { lineWidth: 1, lineStyle: LineStyle.Dotted })
      made.bbL = line(c, COLORS.band, { lineWidth: 1 })
      made.bbU.setData(toLine(bars, values.bb.upper))
      made.bbM.setData(toLine(bars, values.bb.mid))
      made.bbL.setData(toLine(bars, values.bb.lower))
    }
    series.current = made
    return sync.add({ chart: c, series: main, valueAt: (t) => bars[index.get(day(t))]?.close ?? null, onHover: hoverAt })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars, kind, values])

  // 기간 버튼·종목 변경·처음 보기: 최근 days개 거래일이 보이게 (아래 칸도 함께)
  const reset = () => {
    const c = chart.current
    if (!c || !bars.length) return
    c.priceScale('right').applyOptions({ autoScale: true })
    sync.setRange({ from: Math.max(0, bars.length - days), to: bars.length + 3 })
  }
  useEffect(reset, [bars, days, panes.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // 범례: 마우스가 가리키는 날 (없으면 마지막 날)
  const i = hover != null && index.has(hover) ? index.get(hover) : bars.length - 1
  const b = bars[i]
  const at = (arr) => (arr ? arr[i] : null)
  const mas = ['ma5', 'ma20', 'ma60', 'ma120'].filter((id) => values[id])
  const paneLabel = (id) => {
    if (id === 'rsi') return <><b style={{ color: COLORS.rsi }}>{indicatorName('rsi', params)}</b> {fmt2(at(values.rsi))}</>
    if (id === 'macd') {
      return (
        <>
          <b style={{ color: COLORS.macd }}>{indicatorName('macd', params)}</b> {fmt2(at(values.macd.line))}
          <span style={{ color: COLORS.signal }}>시그널 {fmt2(at(values.macd.signal))}</span>
        </>
      )
    }
    return (
      <>
        <b style={{ color: COLORS.stochK }}>{indicatorName('stoch', params)} %K</b> {fmt2(at(values.stoch.k))}
        <span style={{ color: COLORS.stochD }}>%D {fmt2(at(values.stoch.d))}</span>
      </>
    )
  }

  return (
    <div className={`tv-chart${expanded ? ' is-expanded' : ' is-compact'}`} onDoubleClick={expanded ? reset : undefined}>
      {b && (
        <div className="tv-legend num">
          <span className="muted">{b.date}</span>
          {kind === 'candle' ? (
            <>
              <span>시 {won(b.open)}</span>
              <span className="up">고 {won(b.high)}</span>
              <span className="down">저 {won(b.low)}</span>
              <span>종 {won(b.close)}</span>
            </>
          ) : (
            <span>종가 {won(b.close)}</span>
          )}
          {ids.includes('volume') && b.volume != null && <span className="muted">거래량 {fmtNum(b.volume)}</span>}
          {mas.map((id) => (
            <span key={id} style={{ color: COLORS[id] }}>{params[id].period}일 {won(at(values[id]))}</span>
          ))}
          {values.bb && (
            <span style={{ color: COLORS.band }}>BB({params.bb.period},{params.bb.mult}) {won(at(values.bb.lower))}~{won(at(values.bb.upper))}</span>
          )}
        </div>
      )}

      <div className="ci-tools">
        <IndicatorPicker ids={ids} onToggle={toggle} onReset={set} params={params} onParams={setParams} onResetParams={resetParams} />
        <button type="button" className="ci-tool" onClick={reset} title="처음 보기로" aria-label="처음 보기로">
          <RotateCcw size={14} />
        </button>
        {!expanded && (
          <button type="button" className="ci-tool" onClick={() => setBig(true)} title="크게 보기" aria-label="크게 보기">
            <Maximize2 size={14} /> 크게
          </button>
        )}
      </div>

      <div className="tv-canvas" style={{ height: mainH }}>
        <div ref={box} style={{ height: '100%' }} />
      </div>
      {panes.map((id, k) => (
        <IndicatorPane
          key={id}
          id={id}
          bars={bars}
          values={values}
          params={params}
          sync={sync}
          height={paneH}
          showTime={k === panes.length - 1}
          onHover={hoverAt}
          label={paneLabel(id)}
        />
      ))}
      {!expanded && <p className="muted small tv-help">휠: 확대·축소 · 끌기: 이동 · 차트를 누르면 크게 보기</p>}

      {!expanded && (
        <ChartModal open={big} title={title} onClose={() => setBig(false)}>
          <TvChart bars={bars} kind={kind} days={Math.max(days, 125)} height={Math.max(420, window.innerHeight - 170)} decimals={decimals} expanded />
        </ChartModal>
      )}
    </div>
  )
}
