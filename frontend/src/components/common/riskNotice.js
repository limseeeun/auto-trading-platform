// 임시 문구 — 정재영 님 확정 문구로 교체 예정
// 위험 고지 문구는 모두 이 파일에만 둔다. 문구를 바꾸면 RISK_NOTICE_VERSION도 함께 올릴 것
// (동의 기록을 서버에 저장하게 되면 어느 버전에 동의했는지 이 값으로 구분한다)

export const RISK_NOTICE_VERSION = 'draft-2026-11-30'

// 회원가입 시 동의
export const SIGNUP_NOTICE = {
  title: '투자 위험 고지',
  lead: '가입 전에 아래 내용을 꼭 읽어 주세요.',
  summary: [
    '이 서비스는 보조지표 조건으로 주문을 자동으로 내 보는 자동매매 연습 플랫폼이에요.',
    '처음에는 가상계좌로만 주문해요. 키움 실전 서버로 실제 돈이 움직이는 주문은 직접 따로 켜야만 나가요.',
    '주식 가격은 아무도 정확히 예측할 수 없어요. 과거 성과나 AI 분석 결과가 앞으로의 수익을 뜻하지 않아요.',
    '자동매매도 시세 지연, 서버 장애, 설정 실수 때문에 생각과 다르게 움직일 수 있어요.',
  ],
  allLabel: '아래 필수 항목에 모두 동의해요',
  items: [
    { id: 'loss', label: '주식 투자는 원금 손실이 생길 수 있고, 투자 판단과 결과의 책임은 본인에게 있어요' },
    { id: 'no-guarantee', label: '자동매매 전략·AI 분석·타임머신 결과는 미래 수익을 보장하지 않아요' },
    { id: 'education', label: '이 서비스는 교육·연습용이며 특정 종목의 매수·매도를 권유하지 않아요' },
  ],
}

// 실거래 활성화 시 경고 (모의투자 서버·실전 서버 공통)
export const LIVE_COMMON_POINTS = [
  '켜면 내 전략이 조건에 맞을 때 자동으로 주문을 내요.',
  '설정한 한도(1회 주문·하루 손실·종목 비중·하루 주문 횟수) 안에서만 주문해요.',
  "언제든 화면 위 헤더의 '긴급 정지'로 모두 멈출 수 있어요.",
]

// 실전 서버일 때만 덧붙이는 경고
export const LIVE_REAL_POINTS = [
  '실제 내 돈으로 키움증권에 주문이 들어가고, 체결되면 되돌릴 수 없어요.',
  '시세 지연이나 서버 장애로 예상과 다른 가격에 체결될 수 있어요.',
  '처음에는 모의투자 서버로 충분히 연습한 뒤에 켜길 권해요.',
]

const LIVE_ACK = [{ id: 'ack', label: '위 내용을 이해했어요' }]

export const LIVE_MOCK_NOTICE = {
  title: '모의 실거래를 켜기 전에',
  lead: '키움 모의투자 서버로 주문해요. 실제 돈은 움직이지 않지만 실전과 같은 방식으로 주문이 나가요.',
  warnings: [],
  points: LIVE_COMMON_POINTS,
  items: LIVE_ACK,
}

export const LIVE_REAL_NOTICE = {
  title: '실거래를 켜기 전에 꼭 확인하세요',
  lead: '키움 실전 서버로 주문해요. 실제 돈이 움직여요.',
  warnings: LIVE_REAL_POINTS,
  points: LIVE_COMMON_POINTS,
  items: LIVE_ACK,
}

// 실거래 활성화 확인 버튼 문구
export const LIVE_CONFIRM_LABEL = { mock: '모의 실거래 시작', real: '실거래 시작' }
