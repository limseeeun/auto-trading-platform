// 여러 lightweight-charts 차트를 한 차트처럼: 확대·이동(보이는 범위)과 십자선을 함께 움직인다
//   member: { chart, series, valueAt(time) → 그 시점 십자선 높이(값) 또는 null, onHover(time) }
//   모든 차트가 같은 날짜 칸을 가져야 범위가 맞는다 (빈 칸은 { time }만 넣은 시리즈로 채운다)
export function createSync() {
  const members = new Set()
  let busy = false

  const others = (m, fn) => {
    if (busy) return
    busy = true
    try {
      for (const o of members) if (o !== m) fn(o)
    } finally {
      busy = false
    }
  }

  return {
    add(m) {
      members.add(m)
      const onRange = (range) => range && others(m, (o) => o.chart.timeScale().setVisibleLogicalRange(range))
      const onMove = (param) => {
        if (busy) return
        m.onHover?.(param.time ?? null)
        others(m, (o) => {
          const v = param.time != null ? o.valueAt(param.time) : null
          if (v != null) o.chart.setCrosshairPosition(v, param.time, o.series)
          else o.chart.clearCrosshairPosition()
        })
      }
      m.chart.timeScale().subscribeVisibleLogicalRangeChange(onRange)
      m.chart.subscribeCrosshairMove(onMove)
      const lead = [...members].find((o) => o !== m)
      const range = lead?.chart.timeScale().getVisibleLogicalRange()
      if (range) m.chart.timeScale().setVisibleLogicalRange(range)
      return () => {
        m.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange)
        m.chart.unsubscribeCrosshairMove(onMove)
        members.delete(m)
      }
    },
    // 가격 차트의 보이는 범위를 모두에게 (처음 보기·기간 변경)
    setRange(range) {
      for (const o of members) o.chart.timeScale().setVisibleLogicalRange(range)
    },
  }
}
