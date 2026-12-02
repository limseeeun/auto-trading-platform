import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_PARAMS, normalizeParams, normalizeSelection, toggleIndicator } from './indicators.js'

const KEY = 'chartIndicators' // 켠 지표
const PARAMS_KEY = 'chartIndicatorParams' // 지표 설정값 (기간·배수·기준선)
const EVENT = 'chart-indicators:change'

const read = (key, normalize) => {
  try {
    return normalize(JSON.parse(localStorage.getItem(key)))
  } catch {
    return normalize(null)
  }
}
const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 저장 못 해도 이번 화면에서는 바뀐다 */
  }
}

// 고른 보조지표와 설정값: 이 브라우저에 기억하고, 같은 화면의 다른 차트(크게 보기 창 등)와 함께 바뀐다
export default function useIndicatorPrefs() {
  const [ids, setIds] = useState(() => read(KEY, normalizeSelection))
  const [params, setParamsState] = useState(() => read(PARAMS_KEY, normalizeParams))

  useEffect(() => {
    const sync = () => {
      setIds(read(KEY, normalizeSelection))
      setParamsState(read(PARAMS_KEY, normalizeParams))
    }
    window.addEventListener(EVENT, sync)
    return () => window.removeEventListener(EVENT, sync)
  }, [])

  const notify = () => window.dispatchEvent(new Event(EVENT))

  const set = useCallback((next) => {
    write(KEY, normalizeSelection(next))
    notify()
  }, [])
  const toggle = useCallback((id) => set(toggleIndicator(read(KEY, normalizeSelection), id)), [set])

  // 지표 하나의 설정 바꾸기 / 기본값으로
  const setParams = useCallback((id, patch) => {
    const cur = read(PARAMS_KEY, normalizeParams)
    write(PARAMS_KEY, normalizeParams({ ...cur, [id]: { ...cur[id], ...patch } }))
    notify()
  }, [])
  const resetParams = useCallback((id) => setParams(id, DEFAULT_PARAMS[id]), [setParams])

  return { ids, toggle, set, params, setParams, resetParams }
}
