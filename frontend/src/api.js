// 백엔드 API 호출 (nginx / vite 프록시가 /api → backend 로 전달)
//
// 로그인 토큰은 httpOnly 쿠키로만 주고받는다 (backend/app/auth/sessions.py)
//   - 화면 스크립트는 토큰을 읽지도 저장하지도 않는다. 같은 주소라 fetch·WebSocket에 쿠키가 자동으로 붙는다
//   - 접근 토큰(15분)이 만료되면 401 → /auth/refresh로 한 번 새로 받고 같은 요청을 다시 보낸다
//   - 리프레시도 실패하면 로그아웃 상태로 바꾼다
//   - localStorage에는 화면 표시용 아이디만 둔다 (토큰 없음)
const BASE = '/api'
const TOKEN_KEY = 'auth'

// 로그인 상태(아이디)는 이 브라우저에만 저장 (사생활 보호 모드 등에서 실패해도 동작하도록 try/catch)
export const auth = {
  get() {
    try {
      const value = JSON.parse(localStorage.getItem(TOKEN_KEY)) ?? null
      return value?.username ? { username: value.username } : null
    } catch {
      return null
    }
  },
  set(value) {
    const next = value?.username ? { username: value.username } : null // 토큰이 섞여 들어와도 아이디만 남긴다
    try {
      if (next) localStorage.setItem(TOKEN_KEY, JSON.stringify(next))
      else localStorage.removeItem(TOKEN_KEY)
    } catch {
      /* 저장 실패해도 이번 세션은 메모리로 동작 */
    }
    window.dispatchEvent(new CustomEvent('auth:change', { detail: next }))
  },
}

// 접근 토큰 재발급. 동시에 여러 요청이 401을 받아도 한 번만 부른다
let refreshing = null
export function refreshSession() {
  refreshing ??= fetch(BASE + '/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => { refreshing = null })
  return refreshing
}

// 로그인 쿠키를 붙여 보내고, 401이면 한 번만 재발급 후 다시 보낸다 (인증 API 자체는 재시도하지 않음)
async function send(path, init) {
  const go = () => fetch(BASE + path, { credentials: 'same-origin', ...init })
  let res = await go()
  if (res.status === 401 && !path.startsWith('/auth/')) {
    if (await refreshSession()) res = await go()
    if (res.status === 401 && auth.get()) auth.set(null) // 다시 로그인해야 함
  }
  return res
}

async function request(path, options = {}) {
  const res = await send(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  })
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
  const res = await send(path, {})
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
  logout: () => request('/auth/logout', { method: 'POST' }),
  // 비밀번호 변경: 다른 기기는 로그아웃, 지금 브라우저는 새 로그인 쿠키로 유지
  changePassword: (current, next) =>
    request('/auth/password', { method: 'POST', body: JSON.stringify({ current_password: current, new_password: next }) }),
  // 비밀번호 변경 권유 (강제 아님): { due, changed_at, days_since_change, remind_days }
  passwordReminder: () => request('/auth/password/reminder'),
  // "다음에 변경하기": 다시 remind_days(180일) 뒤에 안내
  snoozePasswordReminder: () => request('/auth/password/reminder/snooze', { method: 'POST' }),
  // 회원 탈퇴: 성공하면 서버가 로그인 쿠키를 지운다 (204)
  withdraw: (password, agreed) =>
    request('/auth/withdraw', { method: 'POST', body: JSON.stringify({ password, agreed: !!agreed }) }),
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
  // 같은 종목·기간에 전략 라이브러리 전체를 돌려 비교
  backtestCompare: (body) => request('/backtest/compare', { method: 'POST', body: JSON.stringify(body) }),
  tmCreate: (body) => request('/timemachine/sessions', { method: 'POST', body: JSON.stringify(body) }),
  // 여행 기록장: 내 여행 목록(최근 것부터), 이어 하기, 끝낸 여행 결과, 지우기
  tmList: (market) => request(`/timemachine/sessions${market ? `?market=${market}` : ''}`),
  tmGet: (id) => request(`/timemachine/sessions/${id}`),
  tmResult: (id) => request(`/timemachine/sessions/${id}/result`),
  tmDelete: (id) => request(`/timemachine/sessions/${id}`, { method: 'DELETE' }),
  // toDate(YYYY-MM-DD)를 주면 달력에서 고른 날짜까지 한 번에 이동
  tmStep: (id, days = 1, toDate) =>
    request(`/timemachine/sessions/${id}/step`, { method: 'POST', body: JSON.stringify(toDate ? { to_date: toDate } : { days }) }),
  // symbol을 비우면 지금 보는 종목
  tmOrder: (id, side, quantity, symbol) =>
    request(`/timemachine/sessions/${id}/order`, {
      method: 'POST', body: JSON.stringify(symbol ? { side, quantity, symbol } : { side, quantity }),
    }),
  // 다른 종목 보기 (그날까지의 일봉으로 차트·주문 대상 변경)
  tmFocus: (id, symbol) =>
    request(`/timemachine/sessions/${id}/focus`, { method: 'POST', body: JSON.stringify({ symbol }) }),
  tmUnwatch: (id, symbol) =>
    request(`/timemachine/sessions/${id}/watch/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),
  // 그날의 시장: 담은·보유·과거 시세가 있는 종목을 그날 기준으로 요약
  tmMarket: (id) => request(`/timemachine/sessions/${id}/market`),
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

// 로그인 쿠키가 연결 요청에 자동으로 붙는다 (토큰을 주소에 싣지 않음)
export function alertsSocketUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${window.location.host}${BASE}/ws/alerts`
}
