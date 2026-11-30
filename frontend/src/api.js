// 백엔드 API 호출 (nginx / vite 프록시가 /api → backend 로 전달)
const BASE = '/api'
const TOKEN_KEY = 'auth'

// 로그인 정보는 이 브라우저에만 저장 (사생활 보호 모드 등에서 실패해도 동작하도록 try/catch)
export const auth = {
  get() {
    try {
      return JSON.parse(localStorage.getItem(TOKEN_KEY)) ?? null
    } catch {
      return null
    }
  },
  set(value) {
    try {
      if (value) localStorage.setItem(TOKEN_KEY, JSON.stringify(value))
      else localStorage.removeItem(TOKEN_KEY)
    } catch {
      /* 저장 실패해도 이번 세션은 메모리로 동작 */
    }
    window.dispatchEvent(new CustomEvent('auth:change', { detail: value }))
  },
}

async function request(path, options = {}) {
  const token = auth.get()?.access_token
  const res = await fetch(BASE + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  })
  if (res.status === 401 && token) auth.set(null) // 토큰 만료 → 로그아웃
  if (!res.ok) throw apiError(res, await res.json().catch(() => ({})))
  return res.status === 204 ? null : res.json()
}

// FastAPI 422 검증 오류의 필드 이름 → 화면 문장
const FIELD_LABELS = {
  symbol: '종목',
  start_date: '시작일',
  end_date: '종료일',
  start: '시작일',
  end: '종료일',
  initial_cash: '초기 자금',
  quantity: '수량',
  price: '가격',
  target_price: '목표 가격',
}

// 검증 오류 종류(pydantic type) → 사유 문장. 모르는 종류는 기본 문장
function reasonText(type = '') {
  if (type === 'missing' || type.endsWith('.missing')) return '입력해 주세요'
  if (type.startsWith('date') || type.startsWith('datetime') || type.includes('.date')) return '날짜 형식이 아니에요'
  if (type.startsWith('int') || type.startsWith('float') || type.includes('number') || type.includes('integer')) return '숫자를 입력해 주세요'
  if (type.startsWith('greater_than') || type.includes('greater')) return '값이 너무 작아요'
  if (type.startsWith('less_than') || type.includes('less')) return '값이 너무 커요'
  if (type.startsWith('string_too_short')) return '너무 짧아요'
  if (type.startsWith('string_too_long')) return '너무 길어요'
  return '올바른 값이 아니에요'
}

// 422 detail 배열 → "종목: 입력해 주세요 · 시작일: 날짜 형식이 아니에요"
function validationText(items) {
  const lines = items.map((item) => {
    const field = [...(item?.loc ?? [])].reverse().find((part) => typeof part === 'string' && part !== 'body' && part !== 'query')
    const reason = reasonText(item?.type)
    return field ? `${FIELD_LABELS[field] ?? field}: ${reason}` : reason
  })
  return [...new Set(lines)].join(' · ') || '입력값을 확인해 주세요'
}

// 에러 응답 → Error (docs/api-spec-trading-core.md 0번)
//   detail이 객체 { code, message, ... }면 err.code·err.data를 담고 message는 detail.message
//   detail이 문자열이면 그대로 message
//   detail이 배열(FastAPI 422 검증 오류)이면 항목별 "필드: 사유" 한국어 문장, 원본 배열은 err.data
export function apiError(res, body) {
  const d = body?.detail
  const coded = typeof d === 'object' && d !== null && !Array.isArray(d)
  let message
  if (coded) message = d.message ?? d.code ?? `${res.status}`
  else if (typeof d === 'string' && d) message = d
  else if (Array.isArray(d)) message = validationText(d)
  else message = d ? JSON.stringify(d) : `${res.status} ${res.statusText}`
  const err = new Error(message)
  if (coded) {
    err.code = d.code
    err.data = d
  } else if (Array.isArray(d)) {
    err.data = d
  }
  err.status = res.status
  return err
}

// 주문 API의 중복 주문 방지 헤더 (명세 4번). 키가 없으면 헤더도 없다
const idem = (key) => (key ? { headers: { 'Idempotency-Key': key } } : {})

function queryString(values = {}) {
  const query = new URLSearchParams()
  Object.entries(values).forEach(([key, value]) => {
    if (value !== '' && value != null) query.set(key, value)
  })
  return query.size ? `?${query}` : ''
}

async function download(path) {
  const token = auth.get()?.access_token
  const res = await fetch(BASE + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (res.status === 401 && token) auth.set(null)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.detail ? JSON.stringify(body.detail) : `${res.status} ${res.statusText}`)
  }
  return res.blob()
}

export const api = {
  register: (username, password) =>
    request('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  login: (username, password) => request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  health: () => request('/health/deps'),
  prices: () => request('/market/prices'),
  chart: (symbol, limit = 120) => request(`/market/chart/${symbol}?limit=${limit}`),
  indicators: (symbol) => request(`/indicators/${symbol}`),
  strategies: () => request('/strategies'),
  createStrategy: (body) => request('/strategies', { method: 'POST', body: JSON.stringify(body) }),
  updateStrategy: (id, body) => request(`/strategies/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteStrategy: (id) => request(`/strategies/${id}`, { method: 'DELETE' }),
  orders: (limit = 30) => request(`/orders?limit=${limit}`),
  alerts: (limit = 30) => request(`/alerts?limit=${limit}`),
  anomalies: (limit = 30) => request(`/anomalies?limit=${limit}`),
  // 교육
  eduProgress: () => request('/edu/progress'),
  eduComplete: (lessonId, correct, total) =>
    request(`/edu/lessons/${lessonId}/complete`, { method: 'POST', body: JSON.stringify({ correct, total }) }),
  eduAccount: () => request('/edu/account'),
  eduPortfolio: () => request('/edu/account/portfolio'),
  eduTrades: (filters = {}) => request(`/edu/account/trades${queryString(filters)}`),
  eduTradesCsv: (filters = {}) => download(`/edu/account/trades/export.csv${queryString(filters)}`),
  // opts: { order_type: 'market' | 'limit', price } (지정가는 price 필수)
  // idempotencyKey: 주문 확인 창을 열 때 만든 키 (재시도해도 같은 키)
  eduOrder: (symbol, side, quantity, opts = {}, idempotencyKey) =>
    request('/edu/account/orders', {
      method: 'POST', body: JSON.stringify({ symbol, side, quantity, ...opts }), ...idem(idempotencyKey),
    }),
  eduCancelOrder: (id) => request(`/edu/account/orders/${id}`, { method: 'DELETE' }),
  // 미체결 주문 정정 (명세 3-1): body { price, quantity } (수량은 줄이기만). 응답은 eduOrder와 같은 형식
  eduModifyOrder: (id, body, idempotencyKey) =>
    request(`/edu/account/orders/${id}`, { method: 'PATCH', body: JSON.stringify(body), ...idem(idempotencyKey) }),
  eduOrderbook: (code) => request(`/edu/orderbook/${code}`),
  eduReset: () => request('/edu/account/reset', { method: 'POST' }),
  eduWatchlist: () => request('/edu/watchlist'),
  eduWatchAdd: (code) => request(`/edu/watchlist/${code}`, { method: 'PUT' }),
  eduWatchRemove: (code) => request(`/edu/watchlist/${code}`, { method: 'DELETE' }),
  // 종목 (가상계좌 연습)
  stocksStatus: () => request('/stocks/status'),
  stocksMarkets: () => request('/stocks/markets'),
  stocksSectors: (market) => request(`/stocks/sectors?market=${market}`),
  stocksSearch: (q) => request(`/stocks/search?q=${encodeURIComponent(q)}`),
  stocksBrowse: ({ market, sector, sort, limit = 30 }) => {
    const query = new URLSearchParams({ market, sort, limit: String(limit) })
    if (sector) query.set('sector', sector)
    return request(`/stocks/browse?${query}`)
  },
  stock: (code) => request(`/stocks/${code}`),
  stockFundamentals: (code) => request(`/stocks/${code}/fundamentals`),
  priceAlerts: (symbol, active = true) => request(`/price-alerts?symbol=${encodeURIComponent(symbol)}&active=${active}`),
  createPriceAlert: (body) => request('/price-alerts', { method: 'POST', body: JSON.stringify(body) }),
  deletePriceAlert: (id) => request(`/price-alerts/${id}`, { method: 'DELETE' }),
  stockDaily: (code, limit = 120) => request(`/stocks/${code}/daily?limit=${limit}`),
  overseasOverview: (q = '', exchange = '', limit = 20) =>
    request(`/overseas/overview${queryString({ q, exchange, limit })}`),
  overseasAccount: () => request('/overseas/account'),
  overseasOrder: (symbol, side, quantity) =>
    request('/overseas/orders', { method: 'POST', body: JSON.stringify({ symbol, side, quantity }) }),
  overseasReset: () => request('/overseas/account/reset', { method: 'POST' }),
  overseasChart: (symbol) => request(`/overseas/chart/${symbol}`),
  overseasAnomalies: (symbol) => request(`/overseas/anomalies/${symbol}`),
  history: (symbol, start, end) => request(`/history/${symbol}?start=${start}&end=${end}`),
  historyEvents: (symbol, start, end) => {
    const query = new URLSearchParams()
    if (start) query.set('start', start)
    if (end) query.set('end', end)
    return request(`/history/${symbol}/events${query.size ? `?${query}` : ''}`)
  },
  overseasHistory: (symbol) => request(`/overseas/history/${encodeURIComponent(symbol)}`),
  overseasHistoryEvents: (symbol, start, end) => {
    const query = new URLSearchParams()
    if (start) query.set('start', start)
    if (end) query.set('end', end)
    return request(`/overseas/history/${encodeURIComponent(symbol)}/events${query.size ? `?${query}` : ''}`)
  },
  disclosurePreview: (rceptNo) => request(`/history/events/${rceptNo}/preview`),
  // 타임머신
  historySymbols: () => request('/history/symbols'),
  backtestPresets: () => request('/backtest/presets'),
  backtest: (body) => request('/backtest', { method: 'POST', body: JSON.stringify(body) }),
  tmCreate: (body) => request('/timemachine/sessions', { method: 'POST', body: JSON.stringify(body) }),
  tmStep: (id, days = 1) => request(`/timemachine/sessions/${id}/step`, { method: 'POST', body: JSON.stringify({ days }) }),
  tmOrder: (id, side, quantity) =>
    request(`/timemachine/sessions/${id}/order`, { method: 'POST', body: JSON.stringify({ side, quantity }) }),
  tmFinish: (id) => request(`/timemachine/sessions/${id}/finish`, { method: 'POST' }),
  // 거래 복기 리포트 (진행 중 세션은 지금 날짜까지). 기준값은 있을 때만 쿼리로 보낸다
  tmReview: (id, { stopLossPct, concentrationPct } = {}) => {
    const query = new URLSearchParams()
    if (stopLossPct != null && stopLossPct !== '') query.set('stop_loss_pct', stopLossPct)
    if (concentrationPct != null && concentrationPct !== '') query.set('concentration_pct', concentrationPct)
    return request(`/timemachine/sessions/${id}/review${query.size ? `?${query}` : ''}`)
  },
  // 실거래 화면 현재가 (보는 동안 실시간 구독 대상)
  quote: (symbol) => request(`/market/quote/${symbol}`),
  watch: (symbol) => request(`/market/watch/${symbol}`, { method: 'POST' }),
  marketSession: () => request('/market/session'), // 장 운영 상태 (로그인 불필요, 1분 캐시해도 됨)
  // 실거래 (사용자 키움 계좌)
  kwSettings: () => request('/trading/kiwoom/settings'),
  kwSaveSettings: (body) => request('/trading/kiwoom/settings', { method: 'PUT', body: JSON.stringify(body) }),
  // 키 원문은 이 요청 본문에만 실린다. 응답에는 key_id(해시 앞부분)만 온다
  kwSaveKey: (env, appKey, secretKey) =>
    request(`/trading/kiwoom/keys/${env}`, { method: 'PUT', body: JSON.stringify({ app_key: appKey, secret_key: secretKey }) }),
  kwDeleteKey: (env) => request(`/trading/kiwoom/keys/${env}`, { method: 'DELETE' }),
  kwActivate: (confirm) => request('/trading/kiwoom/activate', { method: 'POST', body: JSON.stringify({ confirm }) }),
  kwDeactivate: () => request('/trading/kiwoom/deactivate', { method: 'POST' }),
  kwAccount: () => request('/trading/kiwoom/account'),
  kwOrders: (limit = 30) => request(`/trading/kiwoom/orders?limit=${limit}`),
  kwOrder: (body, idempotencyKey) =>
    request('/trading/kiwoom/orders', { method: 'POST', body: JSON.stringify(body), ...idem(idempotencyKey) }),
  kwCancel: (id) => request(`/trading/kiwoom/orders/${id}/cancel`, { method: 'POST' }),
  // 미체결 주문 정정 (명세 3-2): 키움은 새 주문번호를 만든다 → 응답은 새 주문 (modified_from = 원래 주문 id)
  kwModifyOrder: (id, body, idempotencyKey) =>
    request(`/trading/kiwoom/orders/${id}/modify`, { method: 'POST', body: JSON.stringify(body), ...idem(idempotencyKey) }),
  // 긴급 정지 (명세 6): 모든 자동매매·실거래를 한 번에 멈춘다
  killSwitchOn: (cancelOpenOrders = true) =>
    request('/trading/kill-switch', { method: 'POST', body: JSON.stringify({ cancel_open_orders: !!cancelOpenOrders }) }),
  killSwitchStatus: () => request('/trading/kill-switch'),
  killSwitchOff: () => request('/trading/kill-switch', { method: 'DELETE' }),
  kwOrderbook: (code) => request(`/market/orderbook/${code}`), // 키움 실시간 호가
}

export function alertsSocketUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const token = auth.get()?.access_token
  return `${proto}://${window.location.host}${BASE}/ws/alerts${token ? `?token=${encodeURIComponent(token)}` : ''}`
}
