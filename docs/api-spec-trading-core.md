# 주문·체결 엔진 개선 API 명세 (프론트엔드 전달용)

> 담당: 전창완 (백엔드) → 김호 (프론트)
> 상태: **초안**. 아직 구현 전이며, 필드 이름은 구현하면서 바뀔 수 있다. 바뀌면 이 문서를 먼저 고친다.
> 기존 API 형식은 그대로 두고 **필드를 추가**하는 방식이라, 기존 화면은 고치지 않아도 계속 동작한다.

## 목차

0. [공통: 에러 형식](#0-공통-에러-형식)
1. [가격 제한(상한가·하한가)](#1-가격-제한상한가하한가)
2. [장 운영 상태](#2-장-운영-상태)
3. [미체결 주문 정정](#3-미체결-주문-정정)
4. [중복 주문 방지 (Idempotency-Key)](#4-중복-주문-방지-idempotency-key)
5. [위험 제한 확장](#5-위험-제한-확장-실거래)
6. [긴급 정지 (킬 스위치)](#6-긴급-정지-킬-스위치)
7. [주문 상태 확인 중(UNKNOWN)과 대사](#7-주문-상태-확인-중unknown과-대사)
8. [금액 정수화](#8-금액-정수화)
9. [프론트 작업 체크리스트](#9-프론트-작업-체크리스트)

---

## 0. 공통: 에러 형식

지금은 에러가 `{"detail": "문장"}`이라서 화면에서 **에러 종류를 구분할 수 없다**.
이번에 새로 생기는 에러는 `detail`에 코드와 문장을 함께 담는다.

```json
{ "detail": { "code": "PRICE_ABOVE_UPPER_LIMIT", "message": "상한가(93,600원)보다 높게 주문할 수 없어요", "upper_limit": 93600 } }
```

- `code`: 화면 분기용 (아래 표)
- `message`: 사용자에게 그대로 보여 줄 문장
- 그 밖의 필드: 코드마다 다름 (예: 상한가 값)

**프론트 요청**: `api.js`의 `request()`가 지금은 `JSON.stringify(body.detail)`로 에러를 만든다.
`detail`이 객체면 `err.code`, `err.message`, `err.data`를 따로 담아 던지도록 바꿔 주세요.
`detail`이 문자열이면 지금처럼 `message`만 채우면 된다 (기존 에러는 그대로 문자열이다).

```js
// 예시
const d = body.detail
const err = new Error(typeof d === 'object' && d ? d.message : (d ?? `${res.status}`))
if (typeof d === 'object' && d) { err.code = d.code; err.data = d }
err.status = res.status
throw err
```

### 새 에러 코드

| code | HTTP | 언제 | 화면 처리 제안 |
|---|---|---|---|
| `PRICE_ABOVE_UPPER_LIMIT` | 422 | 지정가가 상한가보다 높음 | 가격 입력칸 빨간 테두리, 상한가로 맞추기 버튼 |
| `PRICE_BELOW_LOWER_LIMIT` | 422 | 지정가가 하한가보다 낮음 | 위와 같음 (하한가) |
| `MARKET_CLOSED` | 409 | 장이 열리지 않은 시간 (실거래) | 다음 개장 시각 안내 |
| `ORDER_NOT_MODIFIABLE` | 409 | 이미 체결·취소된 주문을 정정 | 주문 목록 새로고침 |
| `MODIFY_QTY_INCREASE` | 422 | 정정할 때 수량을 늘림 | "수량을 늘리려면 새로 주문하세요" |
| `IDEMPOTENCY_CONFLICT` | 409 | 같은 키로 내용이 다른 주문 | 개발 중에만 나오는 에러 (키 재사용 버그) |
| `ORDER_IN_PROGRESS` | 409 | 같은 키의 주문을 아직 처리 중 | 버튼 잠금 유지, 1초 뒤 같은 키로 재시도 |
| `KILL_SWITCH_ACTIVE` | 409 | 긴급 정지 중에 전략 켜기·실거래 활성화 | 긴급 정지 해제 안내 |
| `KIWOOM_KEY_INVALID` | 422 | 키움 키 등록 때 App Key·Secret Key 형식이 틀림 (공백·한글·너무 짧음) | 입력칸 빨간 테두리, 키를 다시 복사해 붙여 넣기 안내 |
| `KEY_STORE_UNAVAILABLE` | 503 | 키 저장소(Vault)에 연결할 수 없어 키를 저장·삭제하지 못함 | 잠시 뒤 다시 시도 안내 |
| `LOGIN_LOCKED` | 429 | 같은 아이디로 로그인 5번 연속 실패 → 15분 잠금 (잠긴 동안은 맞는 비밀번호도 거절). `retry_after`(초) | 남은 시간 안내, 로그인 버튼 잠금 |
| `LOGIN_RATE_LIMITED` | 429 | 같은 IP에서 1분에 로그인 20번 넘게 시도. `retry_after`(초) | 잠시 뒤 다시 시도 안내 |

실거래 위험 제한에 걸린 주문은 에러가 아니다. 지금처럼 **201 + `status: "BLOCKED"`** 로 내려오며, 사유 코드는 `block_code` 필드에 담긴다 ([5번](#5-위험-제한-확장-실거래)).

---

## 1. 가격 제한(상한가·하한가)

하루 가격 변동 폭은 **기준가(전일 종가) ±30%** 이며, 호가 단위에 맞춰 안쪽으로 내림·올림한다.
가상계좌와 실거래 모두 적용한다.

### 1-1. 호가창 응답에 필드 추가

`GET /edu/orderbook/{code}`, `GET /market/orderbook/{symbol}` 응답에 아래 필드가 **추가**된다.

```json
{
  "symbol": "005930",
  "tick": 100,
  "asks": [...], "bids": [...],

  "base_price": 72000,
  "upper_limit": 93600,
  "lower_limit": 50400
}
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `base_price` | int | 기준가 (가상계좌는 재생 분봉의 시작 가격, 실거래는 전일 종가) |
| `upper_limit` | int | 상한가 |
| `lower_limit` | int | 하한가 |

호가창의 `asks`·`bids`에는 이 범위 밖의 가격이 나오지 않는다.

### 1-2. 주문 검증

- `POST /edu/account/orders`, `POST /trading/kiwoom/orders`: 지정가가 범위 밖이면 422 `PRICE_ABOVE_UPPER_LIMIT` / `PRICE_BELOW_LOWER_LIMIT`
- 시장가는 검사하지 않는다 (현재가는 항상 범위 안).

**프론트 요청**

- 주문창 가격 입력의 최솟값·최댓값을 `lower_limit`·`upper_limit`로 제한
- 현재가가 상한가·하한가에 닿았으면 종목 옆에 `상한가`·`하한가` 배지

---

## 2. 장 운영 상태

### `GET /market/session`

로그인 없이 호출할 수 있다. 1분 정도 캐시해서 써도 된다.

```json
{
  "now": "2026-12-01T15:25:10+09:00",
  "status": "closing_auction",
  "is_trading_day": true,
  "accepting_orders": true,
  "label": "장 마감 동시호가",
  "message": "15:30에 모아 둔 주문을 한꺼번에 체결해요",
  "opens_at": "2026-12-01T09:00:00+09:00",
  "closes_at": "2026-12-01T15:30:00+09:00",
  "next_open_at": "2026-12-02T09:00:00+09:00",
  "practice_always_open": true
}
```

| `status` | 시간 (KST) | 실거래 주문 |
|---|---|---|
| `pre_open` | 08:30 이전 | 거부 (`MARKET_CLOSED`) |
| `opening_auction` | 08:30 ~ 09:00 | 접수 (09:00에 한꺼번에 체결) |
| `open` | 09:00 ~ 15:20 | 접수 |
| `closing_auction` | 15:20 ~ 15:30 | 접수 (15:30에 한꺼번에 체결) |
| `closed` | 15:30 이후 | 거부 (`MARKET_CLOSED`) |
| `holiday` | 주말·공휴일·휴장일 | 거부 (`MARKET_CLOSED`) |

- `accepting_orders`: 지금 실거래 주문을 받는지 (`opening_auction`·`open`·`closing_auction`이면 `true`). 주문 버튼 잠금에 이 값을 쓰면 된다.
- 장 마감 후 주문은 다음 날로 예약하지 않고 거부한다. 휴장일은 서버의 거래소 휴장일 표로 판단한다.

> 시간외 거래(08:30 이전 장전 시간외, 15:40 이후 장후 시간외)는 이번 범위에서 뺀다.

### 가상계좌는 24시간

가상계좌 시세는 과거 분봉을 반복 재생하는 방식이라 실제 시계와 상관이 없다.
그래서 **가상계좌는 장 시간과 상관없이 주문할 수 있다** (`practice_always_open: true`).
장 시간 제한은 **실거래(키움)에만** 적용한다.

> ⚠️ 결정 필요: 연습에도 실제 장 시간을 적용할지 팀에서 정해 주세요. 적용하면 저녁에는 연습할 수 없다.
> 지금 기본값은 "적용 안 함"이다.

**프론트 요청**

- 실거래 화면 상단에 장 상태 배지 (`label`), 동시호가 중이면 `message` 표시
- `closed`·`holiday`이면 실거래 주문 버튼을 비활성화하고 "다음 개장: 12월 2일(화) 09:00" 안내
- 장이 닫혀 있는데 주문해서 `MARKET_CLOSED`가 오면 `err.data.next_open_at`으로 같은 안내

---

## 3. 미체결 주문 정정

미체결 주문의 **가격**이나 **수량(줄이기만)** 을 바꾼다. 수량을 늘리려면 새로 주문해야 한다 (증권사와 같은 규칙).

### 3-1. 가상계좌: `PATCH /edu/account/orders/{order_id}`

```json
// 요청: 둘 중 하나 이상
{ "price": 71500, "quantity": 5 }
```

검증 규칙은 새 지정가 주문과 같다 (호가 단위, 가격 제한, 주문 가능 금액).
정정한 가격으로 바로 체결할 수 있으면 즉시 체결한다.

```json
// 응답 200: POST /edu/account/orders 응답과 같은 형식
{
  "status": "open",            // 또는 "filled"
  "trade_id": null,
  "open_order_id": 12,         // 정정해도 주문 ID는 그대로
  "price": 71500,
  "account": { ... },          // 계좌 스냅샷
  "badges": []
}
```

| 에러 | 언제 |
|---|---|
| 409 `ORDER_NOT_MODIFIABLE` | 없는 주문, 또는 그 사이 체결·취소됨 (가상계좌는 체결되면 미체결 기록이 지워져서 둘을 구분할 수 없다) |
| 422 `MODIFY_QTY_INCREASE` | 수량을 늘림 |
| 422 가격 제한·호가 단위·잔고 부족 | 새 주문과 같은 에러 |

### 3-2. 실거래: `POST /trading/kiwoom/orders/{order_id}/modify`

```json
// 요청
{ "price": 71500, "quantity": 5 }   // quantity를 빼면 남은 수량 전부
```

키움은 정정하면 **새 주문번호**를 만든다. 그래서 원래 주문은 `MODIFIED` 상태가 되고 새 주문 행이 생긴다.

```json
// 응답 201: 새 주문 (기존 주문 목록의 항목과 같은 형식 + 필드 1개)
{
  "id": 88,
  "status": "SUBMITTED",
  "price": 71500,
  "quantity": 5,
  "modified_from": 87,
  ...
}
```

| 에러 | 언제 |
|---|---|
| 404 | 없는 주문 |
| 409 `ORDER_NOT_MODIFIABLE` | 이미 체결·취소·정정된 주문 |
| 409 `MARKET_CLOSED` | 장이 닫혀 있음 |
| 409 `DISABLED` 등 | 위험 제한에 걸림 (`code`는 [5-2](#5-2-막힌-주문-block_code)의 `block_code`를 대문자로) |
| 422 `MODIFY_QTY_INCREASE` | 남은 수량보다 많게 정정 (`max_quantity`에 남은 수량) |
| 422 가격 제한 | 새 주문과 같은 에러 |
| 422 | 시장가 주문 (정정할 수 없음) |
| 400 | 키움이 정정을 거부 |

**주문 상태 값 추가**: `MODIFIED` (정정되어 새 주문으로 대체됨). 주문 목록에서 회색 처리하고 "→ #88로 정정" 표시를 제안한다.

**프론트 요청**

- 미체결 주문 행에 `정정` 버튼 → 가격·수량 입력 모달 (수량 기본값 = 남은 수량, 최댓값도 남은 수량)
- 정정도 주문이므로 [4번](#4-중복-주문-방지-idempotency-key)의 `Idempotency-Key`를 붙인다

---

## 4. 중복 주문 방지 (Idempotency-Key)

버튼 더블클릭이나 네트워크 재시도로 **같은 주문이 두 번 들어가는 것**을 막는다.

### 대상

- `POST /edu/account/orders`
- `PATCH /edu/account/orders/{id}`
- `POST /trading/kiwoom/orders`
- `POST /trading/kiwoom/orders/{id}/modify`

### 사용법

요청 헤더에 UUID를 넣는다.

```
Idempotency-Key: <주문 확인 창을 열 때 crypto.randomUUID()로 만든 값>
```

| 상황 | 서버 동작 |
|---|---|
| 처음 보는 키 | 주문을 처리하고 응답을 24시간 저장 |
| 같은 키, 같은 내용 | 주문하지 않고 **저장해 둔 응답을 그대로** 돌려줌. 헤더 `Idempotent-Replayed: true` |
| 같은 키, 아직 처리 중 | 409 `ORDER_IN_PROGRESS` |
| 같은 키, 다른 내용 | 409 `IDEMPOTENCY_CONFLICT` |

### 키를 만드는 시점 (중요)

- **주문 확인 창이 열릴 때** `crypto.randomUUID()`로 키를 하나 만든다
- 확인 버튼을 여러 번 누르거나 실패 후 재시도해도 **같은 키**를 쓴다
- 주문이 성공하거나 사용자가 창을 닫아 내용을 바꾸면 **키를 버린다** (다음 주문은 새 키)
- 주문 버튼은 응답이 올 때까지 비활성화 (키가 있어도 해 주세요)

> 처음에는 헤더가 없어도 주문을 받는다 (기존 화면 호환). 모든 주문 화면에 붙으면 필수로 바꾸고 알려 드린다.
> 자동매매 주문은 서버 안에서 처리하므로 프론트와 상관없다.

---

## 5. 위험 제한 확장 (실거래)

지금 있는 "1회 주문 한도", "일일 손실 한도"에 두 가지를 더한다.

### 5-1. 설정: `GET`/`PUT /trading/kiwoom/settings`

요청·응답에 필드 2개가 **추가**된다.

```json
{
  "env": "mock",
  "max_order_amount": 1000000,
  "daily_loss_limit": 100000,

  "max_position_pct": 30,
  "max_daily_orders": 20
}
```

| 필드 | 범위 | 기본값 | 설명 |
|---|---|---|---|
| `max_position_pct` | 1 ~ 100 (정수, %) | 30 | 한 종목이 추정 자산에서 차지할 수 있는 최대 비중. 매수 후 비중으로 계산 |
| `max_daily_orders` | 1 ~ 200 | 20 | 하루 최대 주문 횟수 (직접·자동 합계, 막히거나 거부된 주문과 정정은 제외) |

- 지금처럼 값을 바꾸면 실거래가 자동으로 꺼지고 다시 활성화해야 한다.
- 두 필드는 빠뜨려도 된다. 빠뜨리면 지금 값을 그대로 둔다 (예전 화면 호환).
- 응답에는 읽기 전용 필드 `today_order_count`(오늘 주문 수)가 추가된다.

### 5-2. 막힌 주문: `block_code`

주문 목록(`GET /trading/kiwoom/orders`)과 주문 응답의 각 주문에 `block_code`가 **추가**된다. `status`가 `BLOCKED`일 때만 값이 있다.

| `block_code` | 사유 |
|---|---|
| `disabled` | 실거래 꺼짐 |
| `max_order_amount` | 1회 주문 한도 초과 |
| `daily_loss_limit` | 일일 손실 한도 도달 (실거래가 자동으로 꺼짐) |
| `max_position_pct` | 종목 비중 한도 초과 |
| `max_daily_orders` | 오늘 주문 횟수 초과 |
| `kill_switch` | 긴급 정지 중 (자동매매 주문만 해당) |
| `market_closed` | 장이 닫혀 있을 때 들어온 자동매매 주문 |
| `no_credentials` | 키움 키가 등록되어 있지 않음 |

`message`에는 지금처럼 사용자용 문장이 담긴다 (예: `"종목 비중 한도 초과: 매수 후 42% > 30%"`).

**프론트 요청**

- 설정 화면에 입력칸 2개 추가
- 계좌 화면에 "오늘 주문 7 / 20회" 같은 진행 표시

---

## 6. 긴급 정지 (킬 스위치)

지금 있는 `POST /trading/kiwoom/deactivate`는 실거래만 끈다.
킬 스위치는 **모든 자동매매를 한 번에** 멈춘다.

### `POST /trading/kill-switch` — 켜기

```json
// 요청
{ "cancel_open_orders": true }
```

하는 일

1. 내 전략 전부 `enabled = false` (모의·실거래 모두)
2. 실거래 비활성화
3. `cancel_open_orders`가 true면 미체결 주문 전부 취소 (가상계좌 + 키움)

```json
// 응답 200
{
  "active": true,
  "activated_at": "2026-12-01T10:12:03+09:00",
  "strategies_disabled": 4,
  "kiwoom_disabled": true,
  "cancelled": { "edu": 2, "kiwoom": 1 },
  "failed_cancels": [
    { "order_id": 91, "message": "[RC4033] 이미 체결된 주문입니다" }
  ]
}
```

`failed_cancels`가 비어 있지 않으면 **꼭 사용자에게 보여 주세요** (그 주문은 살아 있을 수 있음).

### `GET /trading/kill-switch` — 상태

```json
{ "active": true, "activated_at": "2026-12-01T10:12:03+09:00" }
```

### `DELETE /trading/kill-switch` — 해제

응답은 `GET`과 같다 (`active: false`).
해제해도 **전략은 꺼진 채로 남는다**. 사용자가 하나씩 다시 켜야 한다.

### 긴급 정지 중의 동작

| 동작 | 결과 |
|---|---|
| 전략 켜기 (`PUT /strategies/{id}`에 `enabled: true`) | 409 `KILL_SWITCH_ACTIVE` |
| 실거래 활성화 (`POST /trading/kiwoom/activate`) | 409 `KILL_SWITCH_ACTIVE` |
| 가상계좌 직접 주문 | **허용** |
| 실거래 직접 주문 | 실거래가 꺼져 있으므로 `BLOCKED` (`block_code: disabled`). 미체결 주문 **취소는 가능** |
| 자동매매 주문 | `BLOCKED` (`block_code: kill_switch`) |

> 처음 초안은 실거래 직접 주문도 허용이었지만, 긴급 정지가 실거래를 끄기 때문에 막히는 쪽으로 정했다.
> 급하게 팔아야 하면 키움 앱을 쓰거나, 긴급 정지를 해제하고 실거래를 다시 활성화한다.

### 실시간 알림

켜고 끌 때 기존 알림 WebSocket(`/ws/alerts`)으로 아래 메시지가 온다 (다른 탭·기기 화면도 갱신하려고).

```json
{ "type": "kill_switch", "user_id": 3, "active": true, "message": "긴급 정지: 자동매매 4개를 멈췄어요", "timestamp": "..." }
```

**프론트 요청**

- 헤더(모든 화면)에 빨간 `긴급 정지` 버튼. 누르면 확인 창 ("미체결 주문도 취소" 체크박스, 기본 켜짐)
- 긴급 정지 중에는 화면 상단에 고정 띠 + `해제` 버튼
- 전략 목록의 켜기 스위치를 비활성화

---

## 7. 주문 상태 확인 중(UNKNOWN)과 대사

키움에 주문을 보냈는데 응답 전에 연결이 끊기면, **주문이 들어갔는지 알 수 없다**.
이때 서버는 다시 보내지 않고(중복 주문 위험) 상태를 `UNKNOWN`으로 둔 뒤, 키움 체결 내역과 맞춰 보고(대사) 나중에 진짜 상태로 바꾼다.

**주문 상태 값 추가**: `UNKNOWN`

- 서버가 1분마다 키움 당일 주문체결현황과 맞춰 본다. 보통 1~2분 안에 `SUBMITTED`, `PARTIAL`, `FILLED`, `REJECTED` 중 하나로 바뀐다
  (키움 내역에 90초 넘게 없으면 접수되지 않은 것으로 보고 `REJECTED`)
- 바뀌면 기존 주문 알림(`type: "order"`)이 온다
- `UNKNOWN` 주문은 주문번호가 없어서 취소·정정할 수 없다 (확인된 뒤에 가능)

### 대사 결과: `POST`/`GET /trading/kiwoom/reconcile`

`POST`는 지금 바로 맞춰 보고 결과를 돌려준다. `GET`은 마지막 결과 (없으면 `null`).
화면에 꼭 붙일 필요는 없고, 관리·디버깅용이다.

```json
{
  "user_id": 3,
  "checked_at": "2026-12-01T01:12:03+00:00",
  "envs": [
    {
      "env": "mock",
      "resolved": [91],
      "updated": 1,
      "mismatches": [
        { "order_id": 88, "kind": "filled_qty", "message": "체결 수량이 달라요: 우리 기록 2주, 증권사 0주", "local": 2, "broker": 0 }
      ],
      "untracked": [
        { "ord_no": "0000099", "symbol": "000660", "side": "sell", "quantity": 1, "filled_qty": 0, "filled_price": null }
      ]
    }
  ],
  "errors": []
}
```

| 필드 | 설명 |
|---|---|
| `resolved` | 이번에 상태가 확정된 `UNKNOWN` 주문 ID |
| `updated` | 체결 수량이 갱신된 주문 수 |
| `mismatches` | 자동으로 고치지 않은 어긋남. `kind`: `filled_qty`(체결 수량 다름), `missing_at_broker`(우리는 미체결인데 증권사 내역에 없음), `unknown_old`(전날 `UNKNOWN`이라 확인 불가) |
| `untracked` | 증권사에는 있는데 우리 기록에 없는 주문 (키움 앱에서 직접 넣은 주문 등) |
| `errors` | 키움 조회에 실패한 서버 |

### 위험 제한 확인 불가

일일 손실 한도를 확인하려면 Redis가 필요하다. Redis가 안 되면 실거래 주문을 보내지 않고
`BLOCKED` (`block_code: risk_unavailable`)로 남긴다.

**프론트 요청**

- `UNKNOWN` 주문은 노란 `확인 중` 배지와 "증권사에 접수됐는지 확인하고 있어요. 같은 주문을 다시 넣지 마세요" 안내
- 같은 종목·같은 방향에 `UNKNOWN` 주문이 있으면 새 주문 전에 경고

### 시세 장애 표시

Kafka·Redis가 멈추면 실시간 시세가 끊긴다. 기존 `GET /health/deps`로 확인해서,
`kafka` 또는 `redis`가 정상이 아니거나 `price_feed.stale`이 `true`이면 화면 상단에 "실시간 시세가 지연되고 있어요" 띠를 보여 주세요 (30초 간격 정도).

```json
{
  "status": "ok",
  "deps": { "kafka": true, "redis": true, "postgres": true, "vault": true, "ai": true },
  "price_feed": { "last_tick_age_sec": 1.2, "stale": false }
}
```

- `price_feed.stale`: 마지막 시세가 30초보다 오래됨 (Kafka·Redis는 살아 있는데 수집기가 멈춘 경우도 잡힌다)
- 장애가 풀린 뒤 밀려 들어온 오래된 시세(10초 넘게 지난 시세)로는 자동매매 주문을 내지 않는다

---

## 8. 금액 정수화

가상계좌 금액(현금, 체결가, 수수료, 실현손익)을 DB에서 정수(원)로 저장하도록 바꾼다.

- **응답 형식은 바뀌지 않는다.** 지금도 대부분 반올림해서 내려 주고 있다.
- 평균 단가(`avg_price`)만 소수가 생길 수 있는 값이라 지금처럼 반올림해서 내려 준다.
- 프론트 작업 없음. 다만 계산 결과가 1원 정도 달라질 수 있다.

---

## 9. 프론트 작업 체크리스트

| # | 작업 | 관련 API | 백엔드 준비 순서 |
|---|---|---|---|
| 1 | `api.js` 에러 객체 개선 (`code`, `data`) | 공통 | 먼저 |
| 2 | 주문 확인 창 + `Idempotency-Key` + 버튼 잠금 | 4번 | 1차 |
| 3 | 가격 입력 상한·하한 제한, 상한가·하한가 배지 | 1번 | 1차 |
| 4 | 장 상태 배지, 장 마감 시 실거래 주문 버튼 잠금 | 2번 | 1차 |
| 5 | 긴급 정지 버튼, 정지 중 띠, 전략 스위치 잠금 | 6번 | 2차 |
| 6 | 미체결 주문 정정 모달 (가상계좌·실거래) | 3번 | 2차 |
| 7 | 위험 제한 설정 입력칸 2개, 오늘 주문 수 표시 | 5번 | 2차 |
| 8 | `BLOCKED`·`MODIFIED`·`UNKNOWN` 상태 표시 | 3, 5, 7번 | 3차 |
| 9 | 시세 지연 띠 | 7번 (`/health/deps`의 `price_feed`) | 3차 |

백엔드 구현은 1~3차 모두 끝났다 (PR 4개, 순서대로 머지). 머지되면 이 문단을 갱신한다.
서버가 준비되기 전에는 이 문서의 응답 예시로 가짜 데이터를 만들어 화면부터 작업해도 된다.
