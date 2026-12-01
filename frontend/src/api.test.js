import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alertsSocketUrl, api, apiError, auth } from './api.js'

const res = (status, statusText = '') => ({ status, statusText })

describe('apiError (에러 응답 → Error)', () => {
  it('detail이 객체면 code·data를 담고 message는 detail.message', () => {
    const detail = { code: 'PRICE_ABOVE_UPPER_LIMIT', message: '상한가(93,600원)보다 높게 주문할 수 없어요', upper_limit: 93600 }
    const err = apiError(res(422), { detail })
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toBe('상한가(93,600원)보다 높게 주문할 수 없어요')
    expect(err.code).toBe('PRICE_ABOVE_UPPER_LIMIT')
    expect(err.data).toEqual(detail)
    expect(err.data.upper_limit).toBe(93600)
    expect(err.status).toBe(422)
  })

  it('detail이 문자열이면 따옴표 없이 그대로 message (code 없음)', () => {
    const err = apiError(res(400), { detail: '등록된 키움 키가 없습니다' })
    expect(err.message).toBe('등록된 키움 키가 없습니다')
    expect(err.code).toBeUndefined()
    expect(err.data).toBeUndefined()
    expect(err.status).toBe(400)
  })

  it('FastAPI 422 검증 오류 배열은 "필드: 사유" 한국어로, 원본은 err.data', () => {
    const detail = [
      { type: 'missing', loc: ['body', 'symbol'], msg: 'Field required', input: {} },
      { type: 'date_from_datetime_parsing', loc: ['body', 'start_date'], msg: 'Input should be a valid date', input: '' },
      { type: 'greater_than', loc: ['body', 'initial_cash'], msg: 'Input should be greater than 0', ctx: { gt: 0 } },
    ]
    const err = apiError(res(422), { detail })
    expect(err.message).toBe('종목: 입력해 주세요 · 시작일: 날짜 형식이 아니에요 · 초기 자금: 값이 너무 작아요')
    expect(err.data).toEqual(detail)
    expect(err.code).toBeUndefined()
    expect(err.status).toBe(422)
  })

  it('422 배열에서 모르는 필드는 이름 그대로, 모르는 사유는 기본 문장', () => {
    const err = apiError(res(422), { detail: [{ type: 'weird', loc: ['query', 'foo'], msg: 'x' }, { msg: 'too small' }] })
    expect(err.message).toBe('foo: 올바른 값이 아니에요 · 올바른 값이 아니에요')
    expect(apiError(res(422), { detail: [] }).message).toBe('입력값을 확인해 주세요')
  })

  it('422 배열의 목록 인덱스는 건너뛰고 필드 이름을 찾는다', () => {
    const err = apiError(res(422), { detail: [{ type: 'int_parsing', loc: ['body', 'orders', 0, 'quantity'] }] })
    expect(err.message).toBe('수량: 숫자를 입력해 주세요')
  })

  it('detail이 없으면 상태 코드와 문장', () => {
    expect(apiError(res(500, 'Internal Server Error'), {}).message).toBe('500 Internal Server Error')
    expect(apiError(res(502, 'Bad Gateway'), null).message).toBe('502 Bad Gateway')
  })

  it('message가 빠진 객체면 code를 message로', () => {
    const err = apiError(res(409), { detail: { code: 'ORDER_IN_PROGRESS' } })
    expect(err.message).toBe('ORDER_IN_PROGRESS')
    expect(err.code).toBe('ORDER_IN_PROGRESS')
  })
})

describe('request() 에러 변환과 Idempotency-Key 헤더', () => {
  afterEach(() => vi.unstubAllGlobals())

  const stubFetch = (status, body) => {
    const fetch = vi.fn().mockResolvedValue({
      ok: status < 400, status, statusText: '', json: () => Promise.resolve(body),
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('코드가 있는 에러는 err.code·err.data로 던진다', async () => {
    stubFetch(409, { detail: { code: 'MARKET_CLOSED', message: '장이 닫혀 있어요', next_open_at: '2026-12-02T09:00:00+09:00' } })
    const err = await api.kwOrder({ symbol: '005930', side: 'buy', quantity: 1 }).catch((e) => e)
    expect(err.message).toBe('장이 닫혀 있어요')
    expect(err.code).toBe('MARKET_CLOSED')
    expect(err.data.next_open_at).toBe('2026-12-02T09:00:00+09:00')
    expect(err.status).toBe(409)
  })

  it('주문 키를 넘기면 Idempotency-Key 헤더로 보낸다', async () => {
    const fetch = stubFetch(201, { status: 'open' })
    await api.eduOrder('005930', 'buy', 1, { order_type: 'market' }, 'key-123')
    const [, init] = fetch.mock.calls[0]
    expect(init.headers['Idempotency-Key']).toBe('key-123')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual({ symbol: '005930', side: 'buy', quantity: 1, order_type: 'market' })
  })

  it('키가 없으면 헤더도 없다 (기존 호출 호환)', async () => {
    const fetch = stubFetch(201, { id: 1 })
    await api.kwOrder({ symbol: '005930', side: 'sell', quantity: 2 })
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('Idempotency-Key')
  })

  it('정정: 가상계좌는 PATCH, 키움은 POST .../modify (둘 다 Idempotency-Key)', async () => {
    const fetch = stubFetch(200, { status: 'open' })
    await api.eduModifyOrder(12, { price: 71500, quantity: 5 }, 'k-edu')
    let [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/edu/account/orders/12')
    expect(init.method).toBe('PATCH')
    expect(init.headers['Idempotency-Key']).toBe('k-edu')
    expect(JSON.parse(init.body)).toEqual({ price: 71500, quantity: 5 })

    await api.kwModifyOrder(87, { price: 71500, quantity: 5 }, 'k-kw')
    ;[url, init] = fetch.mock.calls[1]
    expect(url).toBe('/api/trading/kiwoom/orders/87/modify')
    expect(init.method).toBe('POST')
    expect(init.headers['Idempotency-Key']).toBe('k-kw')
  })

  it('정정 에러 MODIFY_QTY_INCREASE는 max_quantity를 data로', async () => {
    stubFetch(422, { detail: { code: 'MODIFY_QTY_INCREASE', message: '수량을 늘릴 수 없어요', max_quantity: 3 } })
    const err = await api.kwModifyOrder(87, { price: 71500, quantity: 9 }, 'k').catch((e) => e)
    expect(err.code).toBe('MODIFY_QTY_INCREASE')
    expect(err.data.max_quantity).toBe(3)
  })

  it('긴급 정지: 켜기 POST(cancel_open_orders), 상태 GET, 해제 DELETE', async () => {
    const fetch = stubFetch(200, { active: true })
    await api.killSwitchOn(true)
    await api.killSwitchOn(false)
    await api.killSwitchStatus()
    await api.killSwitchOff()
    const calls = fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET', init.body && JSON.parse(init.body)])
    expect(calls).toEqual([
      ['/api/trading/kill-switch', 'POST', { cancel_open_orders: true }],
      ['/api/trading/kill-switch', 'POST', { cancel_open_orders: false }],
      ['/api/trading/kill-switch', 'GET', undefined],
      ['/api/trading/kill-switch', 'DELETE', undefined],
    ])
  })

  it('장 상태는 GET /market/session', async () => {
    const fetch = stubFetch(200, { status: 'open', accepting_orders: true })
    await expect(api.marketSession()).resolves.toEqual({ status: 'open', accepting_orders: true })
    expect(fetch.mock.calls[0][0]).toBe('/api/market/session')
  })

  it('거래 복기: GET .../review, 기준값은 있을 때만 쿼리', async () => {
    const fetch = stubFetch(200, { summary: {} })
    await api.tmReview('abc')
    await api.tmReview('abc', { stopLossPct: 5 })
    await api.tmReview('abc', { stopLossPct: 10, concentrationPct: 30 })
    const calls = fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET'])
    expect(calls).toEqual([
      ['/api/timemachine/sessions/abc/review', 'GET'],
      ['/api/timemachine/sessions/abc/review?stop_loss_pct=5', 'GET'],
      ['/api/timemachine/sessions/abc/review?stop_loss_pct=10&concentration_pct=30', 'GET'],
    ])
  })
})

describe('쿠키 로그인 (토큰은 httpOnly 쿠키로만)', () => {
  const store = {}
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v }, removeItem: (k) => { delete store[k] },
    })
    vi.stubGlobal('window', { dispatchEvent: vi.fn(), location: { protocol: 'http:', host: 'localhost:3000' } })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    for (const k of Object.keys(store)) delete store[k]
  })

  const reply = (status, body = {}) => ({ ok: status < 400, status, statusText: '', json: () => Promise.resolve(body) })

  it('Authorization 헤더 없이 쿠키(same-origin)로 보낸다', async () => {
    const fetch = vi.fn().mockResolvedValue(reply(200, { active: false }))
    vi.stubGlobal('fetch', fetch)
    await api.killSwitchStatus()
    const [, init] = fetch.mock.calls[0]
    expect(init.credentials).toBe('same-origin')
    expect(init.headers).not.toHaveProperty('Authorization')
  })

  it('401이면 한 번 재발급하고 같은 요청을 다시 보낸다', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply(401))
      .mockResolvedValueOnce(reply(200, { username: 'alice' })) // /auth/refresh
      .mockResolvedValueOnce(reply(200, { active: true }))
    vi.stubGlobal('fetch', fetch)
    auth.set({ username: 'alice' })
    expect(await api.killSwitchStatus()).toEqual({ active: true })
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET'])).toEqual([
      ['/api/trading/kill-switch', 'GET'], ['/api/auth/refresh', 'POST'], ['/api/trading/kill-switch', 'GET'],
    ])
    expect(auth.get()).toEqual({ username: 'alice' })
  })

  it('재발급도 실패하면 로그아웃 상태로 바꾼다', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(401))
    vi.stubGlobal('fetch', fetch)
    auth.set({ username: 'alice' })
    await expect(api.killSwitchStatus()).rejects.toMatchObject({ status: 401 })
    expect(auth.get()).toBeNull()
  })

  it('로그인 실패(401)는 재발급하지 않는다', async () => {
    const fetch = vi.fn().mockResolvedValue(reply(401, { detail: '아이디 또는 비밀번호가 올바르지 않습니다' }))
    vi.stubGlobal('fetch', fetch)
    await expect(api.login('alice', 'wrong-pass')).rejects.toThrow('아이디 또는 비밀번호')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('저장소에는 아이디만 남고 토큰은 남지 않는다', () => {
    auth.set({ username: 'alice', access_token: 'secret-token' })
    expect(store.auth).toBe(JSON.stringify({ username: 'alice' }))
    store.auth = JSON.stringify({ username: 'bob', access_token: 'old-token' }) // 예전 버전이 남긴 값
    expect(auth.get()).toEqual({ username: 'bob' })
  })

  it('WebSocket 주소에 토큰을 싣지 않는다', () => {
    auth.set({ username: 'alice' })
    expect(alertsSocketUrl()).toBe('ws://localhost:3000/api/ws/alerts')
  })
})
