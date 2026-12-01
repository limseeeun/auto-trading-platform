// 키움 연결 가이드 8단계 정의와 문구 (화면 문구는 여기서만 바꾼다)
//   id: 판정 로직(kiwoomGuide.js)과 저장 키에 쓰는 이름 — 바꾸면 저장된 체크가 사라진다
//   manual: true면 사용자가 '했어요'를 눌러 완료 (1~3단계)
//   body: 문단 목록, tips: 작은 목록, link: 새 탭으로 여는 외부 링크, warning: 경고 박스

export const KIWOOM_PORTAL_URL = 'https://openapi.kiwoom.com'

export const GUIDE_STEPS = [
  {
    id: 'account',
    short: '계좌 개설',
    title: '키움증권 계좌 만들기',
    manual: true,
    body: [
      '휴대폰에 키움증권 앱(영웅문S#)을 설치하고, 앱에서 비대면 계좌 개설을 진행해요. 신분증과 본인 명의 은행 계좌가 있으면 돼요.',
      '이미 키움 계좌가 있다면 이 단계는 건너뛰어도 돼요.',
    ],
    tips: [
      '모의투자 서버만 쓸 거라면 키움 홈페이지 > 모의투자 > 상시모의투자 신청도 해 주세요. 신청해야 모의투자 계좌가 생겨요.',
    ],
    checkLabel: '계좌를 만들었어요',
  },
  {
    id: 'apply',
    short: 'API 신청',
    title: '키움 REST API 사용 신청',
    manual: true,
    body: [
      '키움 REST API 포털에 접속해 키움 계정(영웅문 아이디)으로 로그인해요.',
      "로그인한 뒤 'API 사용신청' 메뉴에서 약관에 동의하고 신청해요.",
    ],
    link: { href: KIWOOM_PORTAL_URL, label: '키움 REST API 포털 열기' },
    checkLabel: 'API 사용 신청을 했어요',
  },
  {
    id: 'issue',
    short: '키 발급',
    title: 'App Key·App Secret 발급과 IP 등록',
    manual: true,
    body: [
      '신청이 끝나면 포털에서 App Key와 App Secret 두 가지가 발급돼요. 모의투자용과 실전용은 따로 발급되니, 쓸 서버에 맞는 키를 받아 주세요.',
      '포털에 이 서비스를 쓰는 컴퓨터의 IP 주소도 등록해야 해요. 등록하지 않으면 연결할 때 8010 오류가 나요.',
    ],
    warning: '키는 비밀번호와 같아요. 채팅방·깃허브·캡처에 절대 올리지 마세요',
    link: { href: KIWOOM_PORTAL_URL, label: '포털에서 키 확인하기' },
    checkLabel: '키를 받고 IP도 등록했어요',
  },
  {
    id: 'key',
    short: '키 등록',
    title: '이 서비스에 키 등록하기',
    body: ['발급받은 App Key와 App Secret을 이 서비스에 등록해요. 고른 서버(모의투자/실전)에 맞는 키가 있어야 주문이 나가요.'],
    note: '키는 키 저장소(Vault)에만 보관하고, 화면에는 앞 6자리 식별값만 보여요',
  },
  {
    id: 'server',
    short: '서버 선택',
    title: '주문을 보낼 서버 고르기',
    body: [
      '모의투자 서버는 가짜 돈으로, 실전 서버는 실제 돈으로 거래해요.',
      '처음엔 모의투자 서버를 권장해요. 충분히 연습한 뒤 실전 서버로 바꿔도 늦지 않아요.',
      "서버를 골라 저장한 뒤 '이 서버로 할게요'를 눌러 주세요.",
    ],
  },
  {
    id: 'connect',
    short: '연결 확인',
    title: '키움 계좌 연결 확인',
    body: ["'잔고 불러오기'를 눌러 키움 계좌에서 예수금과 자산을 받아 와요. 불러오면 연결이 된 거예요."],
  },
  {
    id: 'limits',
    short: '한도 설정',
    title: '위험 제한 정하기',
    body: [
      '실수나 급락으로 큰돈을 잃지 않게 한도를 정해요. 한도를 넘는 주문은 키움으로 나가지 않고 막혀요.',
      '처음엔 작은 금액으로 시작하세요.',
      "한도를 정해 저장한 뒤 '이 한도로 할게요'를 눌러 주세요.",
    ],
  },
  {
    id: 'activate',
    short: '활성화',
    title: '실거래 켜기',
    body: ['위험 고지를 읽고 확인 문구를 입력하면 실거래가 켜져요. 켠 뒤에도 언제든 끌 수 있어요.'],
  },
]

export const MANUAL_STEP_IDS = GUIDE_STEPS.filter((s) => s.manual).map((s) => s.id)

// 6단계 연결 실패 원인 힌트
export const CONNECT_HINTS = {
  noKey: '고른 서버에 등록된 키가 없어요. 4단계에서 키를 등록하세요',
  ip: '키움 포털에 이 컴퓨터의 IP가 등록되지 않았어요(8010). 3단계를 다시 확인하세요',
  mismatch: '서버 종류와 키가 맞는지 확인하세요. 모의투자 키는 모의투자 서버에서, 실전 키는 실전 서버에서만 써요',
}

// 앞 단계가 안 끝났을 때 동작 버튼을 잠그는 안내 (n: 아직 안 끝난 첫 단계 번호, 1부터)
export const stepLockText = (n) => `먼저 ${n}단계를 끝내 주세요`

// 8단계 활성화가 잠긴 이유 (앞 단계 미완료는 stepLockText)
export const ACTIVATE_LOCK = {
  killSwitch: '긴급 정지 중이라 실거래를 켤 수 없어요. 화면 위 띠에서 긴급 정지를 먼저 해제하세요',
}
