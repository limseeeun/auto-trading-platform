import { describe, expect, it } from 'vitest'
import {
  GUIDE_STORAGE_KEY, activationLock, balanceOk, clampStep, collapsedSummary, connectHints, connectedSummary, doneCount,
  firstIncomplete, firstOpenStep, guideCollapsed, limitsConfirmed, limitsSnapshot, limitsValid, loadGuideStore, sanitizeChecks,
  sanitizeCollapsed, sanitizeGuideStore, sanitizeLimits, saveGuideStore, serverConfirmed, serverKey, stepDone, stepLock, stepStatus,
} from './kiwoomGuide.js'
import { ACTIVATE_LOCK, CONNECT_HINTS, GUIDE_STEPS, MANUAL_STEP_IDS, stepLockText } from './kiwoomGuideSteps.js'

const settings = (over = {}) => ({
  env: 'mock', enabled: false, confirm_text: '모의투자를 시작합니다',
  max_order_amount: 1_000_000, daily_loss_limit: 100_000, max_position_pct: 30, max_daily_orders: 20,
  keys: { mock: { registered: true, key_id: 'abc123' }, real: { registered: false, key_id: null } },
  ...over,
})
// settings() 기본 한도와 같은 값
const lim = { max_order_amount: 1_000_000, daily_loss_limit: 100_000, max_position_pct: 30, max_daily_orders: 20 }

const ids = GUIDE_STEPS.map((s) => s.id)
// 앞에서부터 n개 단계 조건 충족 (extra로 일부 덮어쓰기)
const upTo = (n, extra = {}) => ({ ...Object.fromEntries(ids.map((id, i) => [id, i < n])), ...extra })
const all = upTo(8)

// 메모리 storage (Web Storage와 같은 메서드)
const memStorage = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m }
}

describe('단계 정의', () => {
  it('8단계이고 id가 겹치지 않는다', () => {
    expect(GUIDE_STEPS).toHaveLength(8)
    expect(new Set(ids).size).toBe(8)
  })
  it('사용자가 체크하는 단계는 1~3단계', () => {
    expect(MANUAL_STEP_IDS).toEqual(['account', 'apply', 'issue'])
  })
  it('외부 링크는 키움 포털', () => {
    expect(GUIDE_STEPS[1].link.href).toBe('https://openapi.kiwoom.com')
  })
})

describe('가이드 저장 (localStorage)', () => {
  const empty = { checks: {}, server: null, limits: null, collapsed: null }
  it('1~3단계 체크만 남기고 나머지는 버린다', () => {
    expect(sanitizeChecks({ account: true, apply: false, issue: 'yes', key: true, appKey: 'secret' })).toEqual({ account: true })
    expect(sanitizeChecks(null)).toEqual({})
    expect(sanitizeChecks('x')).toEqual({})
  })
  it('확인한 서버는 mock·real만, 확인한 한도는 숫자 4개일 때만 남긴다', () => {
    expect(sanitizeGuideStore({ checks: { apply: true }, server: 'real', limits: lim })).toEqual({ checks: { apply: true }, server: 'real', limits: lim, collapsed: null })
    expect(sanitizeGuideStore({ server: 'prod', limits: { ...lim, max_daily_orders: 'x' } })).toEqual(empty)
    expect(sanitizeGuideStore(null)).toEqual(empty)
  })
  it('저장한 뒤 다시 읽으면 같은 체크·서버·한도', () => {
    const s = memStorage()
    const store = { checks: { account: true, issue: true }, server: 'mock', limits: lim, collapsed: true }
    saveGuideStore(s, store)
    expect(loadGuideStore(s)).toEqual(store)
    expect(JSON.parse(s.map.get(GUIDE_STORAGE_KEY))).toEqual(store)
  })
  it('예전 형식({ checks }만 있음)도 읽는다', () => {
    const s = memStorage({ [GUIDE_STORAGE_KEY]: '{"checks":{"account":true}}' })
    expect(loadGuideStore(s)).toEqual({ checks: { account: true }, server: null, limits: null, collapsed: null })
  })
  it('키 값 같은 다른 필드가 섞여 와도 저장하지 않는다', () => {
    const s = memStorage()
    saveGuideStore(s, { checks: { account: true, appKey: 'AK-123' }, server: 'mock', limits: { ...lim, appSecret: 'SEC-456' }, appSecret: 'SEC-456' })
    expect(s.map.get(GUIDE_STORAGE_KEY)).not.toMatch(/AK-123|SEC-456|appKey|appSecret/)
  })
  it('저장소가 없거나, 깨졌거나, 예외를 던져도 빈 값으로', () => {
    expect(loadGuideStore(undefined)).toEqual(empty)
    expect(loadGuideStore(memStorage({ [GUIDE_STORAGE_KEY]: '{깨짐' }))).toEqual(empty)
    const throwing = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    expect(loadGuideStore(throwing)).toEqual(empty)
    expect(() => saveGuideStore(throwing, { checks: { account: true }, server: 'mock' })).not.toThrow()
  })
})

describe('단계 조건', () => {
  it('고른 서버의 키 등록 여부와 앞 6자리', () => {
    expect(serverKey(settings())).toEqual({ registered: true, keyId: 'abc123' })
    expect(serverKey(settings({ env: 'real' }))).toEqual({ registered: false, keyId: null })
    expect(serverKey(settings({ keys: { mock: { registered: true, key_id: 'abcdefghij' } } })).keyId).toBe('abcdef')
    expect(serverKey(null).registered).toBe(false)
  })
  it('한도 4개 유효성', () => {
    expect(limitsValid(settings())).toBe(true)
    expect(limitsValid(settings({ max_order_amount: 0 }))).toBe(false)
    expect(limitsValid(settings({ daily_loss_limit: null }))).toBe(false)
    expect(limitsValid(settings({ max_position_pct: 101 }))).toBe(false)
    expect(limitsValid(settings({ max_daily_orders: 0 }))).toBe(false)
    expect(limitsValid(settings({ max_daily_orders: undefined }))).toBe(false) // 예전 서버
    expect(limitsValid(null)).toBe(false)
  })
  it('잔고 조회: 지금 서버 기준, 최근 버튼 결과가 우선', () => {
    expect(balanceOk({ check: null, account: null, env: 'mock' })).toBe(false)
    expect(balanceOk({ check: null, account: { env: 'mock' }, env: 'mock' })).toBe(true)
    expect(balanceOk({ check: null, account: { env: 'mock' }, env: 'real' })).toBe(false)
    expect(balanceOk({ check: { ok: true, env: 'mock' }, account: null, env: 'mock' })).toBe(true)
    expect(balanceOk({ check: { ok: false, env: 'mock' }, account: { env: 'mock' }, env: 'mock' })).toBe(false)
    // 서버를 바꾸면 예전 서버의 성공은 인정하지 않는다
    expect(balanceOk({ check: { ok: true, env: 'mock' }, account: null, env: 'real' })).toBe(false)
  })
  it('설정·체크·잔고·확인 값으로 단계별 조건', () => {
    const d = stepDone({
      checks: { account: true, apply: true }, settings: settings(), balance: true, confirmedServer: 'mock', confirmedLimits: lim,
    })
    expect(d).toEqual({
      account: true, apply: true, issue: false, key: true, server: true, connect: true, limits: true, activate: false,
    })
    expect(stepDone({ settings: settings({ enabled: true }) }).activate).toBe(true)
    expect(Object.values(stepDone())).toEqual(Array(8).fill(false))
  })
  it('5단계: 지금 서버를 확인해야 완료, 서버를 바꾸면 다시 미완료', () => {
    expect(serverConfirmed(settings(), null)).toBe(false) // 기본 설정만 있으면 미완료
    expect(serverConfirmed(settings(), 'mock')).toBe(true)
    expect(serverConfirmed(settings({ env: 'real' }), 'mock')).toBe(false)
    expect(serverConfirmed(settings({ env: 'real' }), 'real')).toBe(true)
    expect(serverConfirmed(settings(), 'prod')).toBe(false)
    expect(serverConfirmed(null, 'mock')).toBe(false)
    expect(stepDone({ settings: settings({ env: 'real' }), confirmedServer: 'mock' }).server).toBe(false)
  })
  it('5단계: 실거래가 켜져 있으면 확인 없이도 완료', () => {
    expect(serverConfirmed(settings({ enabled: true }), null)).toBe(true)
    expect(stepDone({ settings: settings({ enabled: true }) }).server).toBe(true)
  })
  it('7단계: 기본값만 있으면 미완료, 확인한 한도와 같아야 완료', () => {
    expect(limitsConfirmed(settings(), null)).toBe(false) // 백엔드 기본값
    expect(stepDone({ settings: settings() }).limits).toBe(false)
    expect(limitsConfirmed(settings(), lim)).toBe(true)
    expect(limitsConfirmed(settings(), limitsSnapshot(settings()))).toBe(true)
    expect(limitsConfirmed(null, lim)).toBe(false)
  })
  it('7단계: 한도를 바꿔 저장하면 다시 미완료', () => {
    expect(limitsConfirmed(settings({ max_order_amount: 500_000 }), lim)).toBe(false)
    expect(limitsConfirmed(settings({ max_daily_orders: 21 }), lim)).toBe(false)
  })
  it('7단계: 확인한 값과 같아도 저장된 한도가 잘못됐으면 미완료', () => {
    expect(limitsConfirmed(settings({ max_position_pct: 0 }), { ...lim, max_position_pct: 0 })).toBe(false)
  })
  it('7단계: 실거래가 켜져 있으면 확인 없이도 완료', () => {
    expect(limitsConfirmed(settings({ enabled: true }), null)).toBe(true)
    expect(stepDone({ settings: settings({ enabled: true }) }).limits).toBe(true)
  })
  it('한도 스냅샷: 4개가 모두 숫자일 때만', () => {
    expect(limitsSnapshot(settings())).toEqual(lim)
    expect(limitsSnapshot(settings({ max_daily_orders: undefined }))).toBeNull()
    expect(limitsSnapshot(null)).toBeNull()
    expect(sanitizeLimits({ ...lim, max_order_amount: '1000' })).toBeNull()
    expect(sanitizeLimits({ ...lim, extra: 9 })).toEqual(lim)
  })
  it('단계 번호는 0~7로 자른다', () => {
    expect(clampStep(-1)).toBe(0)
    expect(clampStep(9)).toBe(7)
    expect(clampStep('3')).toBe(3)
    expect(clampStep(undefined)).toBe(0)
  })
})

describe('순차 완료', () => {
  it('앞 단계가 모두 끝나야 완료, 조건만 된 뒷 단계는 자물쇠(locked)', () => {
    // 1·2단계 완료, 3단계 미완료, 4·6단계는 조건만 충족
    expect(stepStatus(upTo(2, { key: true, connect: true }))).toEqual({
      account: 'done', apply: 'done', issue: 'todo', key: 'locked', server: 'todo', connect: 'locked', limits: 'todo', activate: 'todo',
    })
  })
  it('조건이 하나도 없으면 모두 todo, 모두 충족하면 모두 done', () => {
    expect(Object.values(stepStatus(upTo(0)))).toEqual(Array(8).fill('todo'))
    expect(Object.values(stepStatus(undefined))).toEqual(Array(8).fill('todo'))
    expect(Object.values(stepStatus(all))).toEqual(Array(8).fill('done'))
  })
  it('1단계만 안 끝나면 나머지가 다 충족돼도 완료 0개, 나머지 7개는 자물쇠', () => {
    const met = { ...all, account: false }
    expect(doneCount(met)).toBe(0)
    expect(Object.values(stepStatus(met)).filter((s) => s === 'locked')).toHaveLength(7)
  })
  it('n / 8 완료 숫자는 순차 기준', () => {
    expect(doneCount(upTo(0))).toBe(0)
    expect(doneCount(upTo(3, { connect: true, limits: true }))).toBe(3)
    expect(doneCount(all)).toBe(8)
    expect(firstIncomplete(upTo(5))).toBe(5)
    expect(firstIncomplete(all)).toBe(8)
  })
  it('처음 펼칠 단계는 안 끝난 첫 단계, 다 끝났으면 마지막', () => {
    expect(firstOpenStep(stepDone())).toBe(0)
    const three = { account: true, apply: true, issue: true }
    expect(firstOpenStep(stepDone({ checks: three, settings: settings() }))).toBe(4) // 서버 확인 전
    expect(firstOpenStep(stepDone({ checks: three, settings: settings(), confirmedServer: 'mock' }))).toBe(5)
    expect(firstOpenStep(all)).toBe(7)
  })
  it('동작 잠금: 안 끝난 첫 단계보다 뒤면 "먼저 N단계를 끝내 주세요"', () => {
    const met = upTo(4) // 5단계(index 4)가 안 끝남
    expect(stepLock(3, met)).toBeNull()
    expect(stepLock(4, met)).toBeNull() // 지금 해야 할 단계는 잠그지 않는다
    expect(stepLock(5, met)).toBe('먼저 5단계를 끝내 주세요')
    expect(stepLock(6, met)).toBe(stepLockText(5))
    expect(stepLock(7, all)).toBeNull()
    expect(stepLock(2, upTo(0))).toBe('먼저 1단계를 끝내 주세요')
  })
})

describe('8단계 활성화 잠금', () => {
  const before8 = upTo(7)
  it('1~7단계가 모두 끝나면 잠금 없음', () => {
    expect(activationLock({ done: before8 })).toBeNull()
  })
  it('앞 단계 하나라도 안 끝나면 안 끝난 첫 단계를 안내', () => {
    expect(activationLock({ done: { ...before8, key: false } })).toBe('먼저 4단계를 끝내 주세요')
    expect(activationLock({ done: { ...before8, connect: false, limits: false } })).toBe('먼저 6단계를 끝내 주세요')
    expect(activationLock({ done: { ...before8, limits: false } })).toBe('먼저 7단계를 끝내 주세요')
    expect(activationLock({ done: { ...before8, account: false } })).toBe('먼저 1단계를 끝내 주세요')
    expect(activationLock({ done: undefined })).toBe('먼저 1단계를 끝내 주세요')
  })
  it('긴급 정지 중이면 다른 단계가 끝나도 잠금 (가장 먼저 안내)', () => {
    expect(activationLock({ done: before8, killSwitchActive: true })).toBe(ACTIVATE_LOCK.killSwitch)
    expect(activationLock({ done: {}, killSwitchActive: true })).toBe(ACTIVATE_LOCK.killSwitch)
  })
})

describe('연결 실패 힌트', () => {
  it('키 미등록', () => {
    expect(connectHints('등록된 키움 키가 없습니다. 먼저 키를 등록하세요', settings())).toEqual([CONNECT_HINTS.noKey])
    expect(connectHints('아무 오류', settings({ env: 'real' }))).toEqual([CONNECT_HINTS.noKey])
  })
  it('IP 미등록(8010)', () => {
    expect(connectHints('키움 조회 실패: [8010] 허용되지 않은 IP', settings())).toEqual([CONNECT_HINTS.ip])
  })
  it('서버와 키 불일치', () => {
    expect(connectHints('키의 서버가 요청과 다릅니다 (mock)', settings())).toEqual([CONNECT_HINTS.mismatch])
  })
  it('원인을 모르면 세 가지 모두', () => {
    expect(connectHints('500 Internal Server Error', settings())).toEqual([CONNECT_HINTS.noKey, CONNECT_HINTS.ip, CONNECT_HINTS.mismatch])
    expect(connectHints(undefined, settings())).toHaveLength(3)
  })
})

describe('연결 완료 요약', () => {
  it('서버 이름과 키 앞자리', () => {
    expect(connectedSummary(settings({ enabled: true }))).toBe('모의투자 서버 · 키 abc123')
    expect(connectedSummary(settings({ env: 'real', enabled: true }))).toBe('실전 서버')
    expect(connectedSummary(null)).toBe('')
  })
})

describe('접기·펼치기', () => {
  it('사용자 선택은 true·false만 남긴다', () => {
    expect(sanitizeCollapsed(true)).toBe(true)
    expect(sanitizeCollapsed(false)).toBe(false)
    expect(sanitizeCollapsed('true')).toBeNull()
    expect(sanitizeCollapsed(undefined)).toBeNull()
  })
  it('고른 적 없으면 기본값: 실거래 꺼짐 → 펼침, 켜짐 → 접힘', () => {
    expect(guideCollapsed(null, settings())).toBe(false)
    expect(guideCollapsed(null, settings({ enabled: true }))).toBe(true)
    expect(guideCollapsed(undefined, null)).toBe(false)
  })
  it('고른 적 있으면 실거래 상태와 상관없이 그 선택', () => {
    expect(guideCollapsed(true, settings())).toBe(true)
    expect(guideCollapsed(false, settings({ enabled: true }))).toBe(false)
  })
  it('접기 선택은 저장했다가 새로고침 뒤에도 그대로 읽힌다', () => {
    const s = memStorage()
    saveGuideStore(s, { checks: {}, collapsed: false })
    expect(guideCollapsed(loadGuideStore(s).collapsed, settings({ enabled: true }))).toBe(false)
    saveGuideStore(s, { checks: {}, collapsed: 'x' })
    expect(loadGuideStore(s).collapsed).toBeNull()
  })
})

describe('접힌 카드 요약', () => {
  it('진행 중: 순차 완료 수와 다음 단계', () => {
    expect(collapsedSummary(settings(), upTo(0))).toEqual({ connected: false, text: '0 / 8 완료 · 다음: 1단계 계좌 개설' })
    // 4·6단계 조건만 된 것은 세지 않는다
    expect(collapsedSummary(settings(), upTo(3, { connect: true, limits: true })).text).toBe('3 / 8 완료 · 다음: 4단계 키 등록')
    expect(collapsedSummary(settings(), upTo(7)).text).toBe('7 / 8 완료 · 다음: 8단계 활성화')
  })
  it('실거래가 켜져 있으면 연결 완료 요약', () => {
    expect(collapsedSummary(settings({ enabled: true }), upTo(2))).toEqual({
      connected: true, text: '키움 연결 완료 · 모의투자 서버 · 키 abc123',
    })
    expect(collapsedSummary(settings({ env: 'real', enabled: true }), all).text).toBe('키움 연결 완료 · 실전 서버')
  })
  it('설정이 없으면 진행 요약', () => {
    expect(collapsedSummary(null, undefined).text).toBe('0 / 8 완료 · 다음: 1단계 계좌 개설')
  })
})
