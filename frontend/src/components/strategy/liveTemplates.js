// 자동매매(모의투자·실거래) 전략 템플릿 (단위 테스트 대상)
//
// 백테스트 전략 라이브러리(backend/app/backtest/presets.py)와 같은 전략을 실시간 자동매매용으로 옮긴 것.
// 다른 점
// - 자동매매 엔진은 일봉이 아니라 '최근 실시간 시세 300개'로 지표를 계산한다 → 기간은 '시세 N개'
// - 매수·매도 신호는 "구간 안에 있는 동안"(<, >)이 아니라 "선을 넘는 순간"(돌파)으로 잡는다.
//   구간 조건이면 그 구간에 머무는 동안 쿨다운마다 주문이 반복되기 때문. 추세 필터(예: 200개 평균 위)만 구간으로 둔다
// - 한 템플릿 = 매수 전략 + 매도 전략 한 쌍. 모의 주문이면 매수 전략에 권장 익절·손절을 함께 건다
import { toFormCondition } from '../../format.js'

const sma = (period) => ({ name: 'SMA', period })
const ema = (period) => ({ name: 'EMA', period })
const rsi = (period) => ({ name: 'RSI', period })
const PRICE = { name: 'PRICE' }
const bb = (band) => ({ name: `BB_${band}`, period: 20 })
const cond = (left, op, right) => ({ left, op, right })

export const MAX_TICKS = 300 // 엔진이 지표 계산에 쓰는 최근 시세 수 (app/strategy/engine.py)

export const CATEGORIES = { trend: '추세 추종', reversal: '역추세', breakout: '돌파' }

export const LIVE_TEMPLATES = [
  {
    id: 'golden_cross',
    name: '골든크로스 / 데드크로스',
    category: 'trend',
    level: 1,
    explain: 'presetGoldenCross',
    summary: '짧은 평균이 긴 평균을 위로 뚫으면 사고, 아래로 뚫으면 팔아요',
    how: [
      '최근 시세 5개 평균(SMA5)이 20개 평균(SMA20)을 아래에서 위로 넘는 순간 매수해요',
      'SMA5가 SMA20을 위에서 아래로 넘는 순간 매도해요',
    ],
    good_for: '한 방향으로 꾸준히 움직이는 흐름',
    weak_for: '오르내림이 잦으면 두 선이 자주 엇갈려 사고팔기가 반복돼요',
    buy: [cond(sma(5), 'cross_up', sma(20))],
    sell: [cond(sma(5), 'cross_down', sma(20))],
    exits: { take_profit_pct: null, stop_loss_pct: 2 },
  },
  {
    id: 'ma_20_60',
    name: '20·60 평균선 추세',
    category: 'trend',
    level: 1,
    summary: '골든크로스보다 느린 대신 잔흔들림에 덜 속아요',
    how: [
      '최근 시세 20개 평균이 60개 평균을 위로 넘는 순간 매수해요',
      '20개 평균이 60개 평균 아래로 내려가는 순간 매도해요',
    ],
    good_for: '오래 이어지는 큰 흐름',
    weak_for: '흐름이 짧게 끝나면 늦게 사고 늦게 팔게 돼요',
    buy: [cond(sma(20), 'cross_up', sma(60))],
    sell: [cond(sma(20), 'cross_down', sma(60))],
    exits: { take_profit_pct: null, stop_loss_pct: 3 },
  },
  {
    id: 'macd_cross',
    name: 'MACD 0선 돌파 (EMA 12·26)',
    category: 'trend',
    level: 2,
    summary: '지수평균 12개가 26개를 넘는 순간(MACD가 0 위로) 사요',
    how: [
      'EMA12가 EMA26을 위로 넘는 순간, 즉 MACD 선이 0 위로 올라설 때 매수해요',
      'EMA12가 EMA26 아래로 내려가는 순간 매도해요',
      '지수이동평균은 최근 시세에 더 큰 비중을 둬서 반응이 빨라요',
    ],
    good_for: '흐름이 막 바뀌는 구간',
    weak_for: '횡보할 때는 0선 근처를 오가며 매매가 잦아져요',
    buy: [cond(ema(12), 'cross_up', ema(26))],
    sell: [cond(ema(12), 'cross_down', ema(26))],
    exits: { take_profit_pct: null, stop_loss_pct: 2 },
  },
  {
    id: 'ma20_breakout',
    name: '20 평균선 돌파',
    category: 'breakout',
    level: 1,
    summary: '현재가가 20개 평균선을 뚫고 올라서면 사요',
    how: [
      '현재가가 최근 시세 20개 평균선을 아래에서 위로 뚫는 순간 매수해요',
      '현재가가 20개 평균선 아래로 내려가는 순간 매도해요',
    ],
    good_for: '바닥을 다지고 반등이 시작되는 구간',
    weak_for: '평균선 근처에서 오르내리면 매매가 아주 잦아요. 쿨다운을 길게 두세요',
    buy: [cond(PRICE, 'cross_up', sma(20))],
    sell: [cond(PRICE, 'cross_down', sma(20))],
    exits: { take_profit_pct: 3, stop_loss_pct: 1.5 },
  },
  {
    id: 'bollinger_breakout',
    name: '볼린저밴드 상단 돌파',
    category: 'breakout',
    level: 2,
    summary: '평소 범위 위쪽 경계를 뚫으면 힘이 강하다고 보고 사요',
    how: [
      '현재가가 볼린저밴드 상단(20개 평균 + 표준편차 2배)을 위로 뚫는 순간 매수해요',
      '현재가가 중간선(20개 평균) 아래로 내려가는 순간 매도해요',
    ],
    good_for: '좁게 움직이다 한쪽으로 크게 터지는 구간',
    weak_for: '살짝 넘었다가 바로 되돌아오는 가짜 돌파에 자주 걸려요',
    buy: [cond(PRICE, 'cross_up', bb('UPPER'))],
    sell: [cond(PRICE, 'cross_down', bb('MIDDLE'))],
    exits: { take_profit_pct: 4, stop_loss_pct: 2 },
  },
  {
    id: 'rsi_reversal',
    name: 'RSI 역추세 (30·70)',
    category: 'reversal',
    level: 1,
    explain: 'presetRsiBuy',
    summary: '많이 떨어졌다가 돌아설 때 사고, 많이 올랐다가 꺾일 때 팔아요',
    how: [
      'RSI(14)가 30 아래(과매도)에 있다가 30 위로 올라오는 순간 매수해요',
      'RSI(14)가 70 위(과매수)에 있다가 70 아래로 내려오는 순간 매도해요',
    ],
    good_for: '일정한 범위 안에서 오르내리는 박스권',
    weak_for: '강한 하락이 이어지면 반등 신호가 자주 실패해요',
    buy: [cond(rsi(14), 'cross_up', 30)],
    sell: [cond(rsi(14), 'cross_down', 70)],
    exits: { take_profit_pct: null, stop_loss_pct: 2 },
  },
  {
    id: 'rsi2_pullback',
    name: 'RSI(2) 단기 눌림목',
    category: 'reversal',
    level: 3,
    summary: '큰 흐름이 오르는 중에 짧게 밀리면 사고, 바로 회복하면 팔아요',
    how: [
      '현재가가 최근 시세 200개 평균 위에 있을 때만(큰 흐름이 상승) 사요',
      '그 상태에서 RSI(2)가 10 아래로 떨어지는 순간 매수해요',
      '현재가가 5개 평균 위로 다시 올라서는 순간 매도해요',
      '래리 코너스(Larry Connors)가 소개한 단기 전략을 실시간 시세에 맞춘 것이에요',
    ],
    good_for: '꾸준히 오르는 흐름 속의 짧은 눌림',
    weak_for: '흐름이 꺾이는 순간엔 눌림이 아니라 하락의 시작일 수 있어요. 시세가 200개 이상 쌓여야 동작해요',
    buy: [cond(PRICE, '>', sma(200)), cond(rsi(2), 'cross_down', 10)],
    sell: [cond(PRICE, 'cross_up', sma(5))],
    exits: { take_profit_pct: null, stop_loss_pct: 2 },
  },
  {
    id: 'bollinger_rebound',
    name: '볼린저밴드 하단 복귀',
    category: 'reversal',
    level: 1,
    explain: 'presetBollingerBuy',
    summary: '평소 범위 아래로 빠졌다가 돌아오면 사고, 평균까지 오르면 팔아요',
    how: [
      '현재가가 볼린저밴드 하단 아래에 있다가 다시 위로 올라오는 순간 매수해요',
      '현재가가 중간선(20개 평균)을 위로 넘는 순간 매도해요',
    ],
    good_for: '평균으로 되돌아오는 성질이 강한 박스권',
    weak_for: '밴드를 타고 계속 내려가는 하락 흐름에서는 손실이 커져요',
    buy: [cond(PRICE, 'cross_up', bb('LOWER'))],
    sell: [cond(PRICE, 'cross_up', bb('MIDDLE'))],
    exits: { take_profit_pct: null, stop_loss_pct: 2 },
  },
  {
    id: 'trend_pullback',
    name: '추세 속 눌림목',
    category: 'reversal',
    level: 2,
    summary: '60개 평균 위(상승 흐름)에서 잠깐 식을 때 사요',
    how: [
      '현재가가 최근 시세 60개 평균 위에 있을 때만 사요',
      '그 상태에서 RSI(14)가 40 아래로 내려가는 순간 매수해요',
      'RSI가 65 위로 다시 올라서는 순간 매도해요',
    ],
    good_for: '오르면서 쉬어 가는 계단식 흐름',
    weak_for: '60개 평균이 꺾이는 전환기에는 신호가 늦어요',
    buy: [cond(PRICE, '>', sma(60)), cond(rsi(14), 'cross_down', 40)],
    sell: [cond(rsi(14), 'cross_up', 65)],
    exits: { take_profit_pct: 3, stop_loss_pct: 1.5 },
  },
]

export const LEVELS = { 1: '입문', 2: '중급', 3: '응용' }

// 템플릿이 쓰는 가장 긴 지표 기간 (시세가 이만큼 쌓여야 신호가 나기 시작)
export function longestPeriod(t) {
  const periods = [...t.buy, ...t.sell].flatMap((c) => [c.left, c.right]).map((x) => (typeof x === 'object' ? x.period ?? 0 : 0))
  return Math.max(0, ...periods)
}

// 폼에 불러오기: side의 조건을 ConditionEditor 형식으로 + 이름·매매·(모의 매수면) 익절·손절
export function templateForm(t, side, account = 'paper') {
  const exits = side === 'buy' && account !== 'kiwoom' ? t.exits : { take_profit_pct: null, stop_loss_pct: null }
  return {
    name: `${t.name} ${side === 'buy' ? '매수' : '매도'}`,
    side,
    conditions: t[side].map(toFormCondition),
    take_profit_pct: exits.take_profit_pct ?? '',
    stop_loss_pct: exits.stop_loss_pct ?? '',
  }
}

// 한 쌍으로 등록할 API 요청 두 개 (매수 → 매도 순서)
//   base: { symbol, quantity, cooldown_sec, account }
export function templatePair(t, base) {
  const account = base.account === 'kiwoom' ? 'kiwoom' : 'paper'
  const common = {
    symbol: base.symbol,
    quantity: Number(base.quantity),
    cooldown_sec: Number(base.cooldown_sec),
    enabled: true,
    account,
  }
  const exits = account === 'paper' ? t.exits : { take_profit_pct: null, stop_loss_pct: null }
  return [
    { ...common, name: `${t.name} 매수`, side: 'buy', conditions: t.buy, take_profit_pct: exits.take_profit_pct, stop_loss_pct: exits.stop_loss_pct },
    { ...common, name: `${t.name} 매도`, side: 'sell', conditions: t.sell, take_profit_pct: null, stop_loss_pct: null },
  ]
}
