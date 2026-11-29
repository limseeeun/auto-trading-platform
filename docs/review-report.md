# 타임머신 거래 복기 리포트

타임머신 직접 매매 세션의 매매 기록을, 그 시점까지의 일봉·공시와 함께 다시 보면서 초보자가 자주 하는 매매 습관을 찾아낸다.
분석 엔진은 `backend/app/timemachine/review.py`이고, 이상거래 규칙(`ai/anomaly/rules.py`)처럼 규칙마다 함수 하나로 되어 있다.

> 교육용 분석이다. 규칙에 걸렸다고 틀린 매매라는 뜻은 아니고, 돌아볼 지점이라는 뜻이다.

## 규칙

| 규칙 (rule) | 판단 기준 (기본값) | 심각도 high |
|---|---|---|
| 추격 매수 (`chase_buy`) | 매수가가 5거래일 전 종가보다 +10% 이상 **또는** 매수일 RSI(14) 70 이상 | 두 조건 모두 |
| 손절 기준 미준수 (`stop_loss_ignored`) | 보유 중 종가가 평균 단가 대비 -7%(손절선)를 처음 깬 날부터 **다음 거래일까지** 전량 매도하지 않음 | 깬 뒤 손실이 더 커짐 |
| 뉴스 영향 매수 (`news_chase`) | 공시·실적 발표 **당일 또는 다음 거래일**에, 발표 전날 종가보다 이미 +5% 이상 오른 가격에 매수 | +10% 이상 |
| 자금 과도 집중 (`over_concentration`) | 한 번의 매수 금액(수수료 포함)이 매수 직전 총자산(현금 + 보유 주식 평가액)의 50% 이상 | 90% 이상 |

- 뉴스 영향 매수의 '공시'는 OpenDART 공시(`category: 공시`)와 기업 실적 발표(`category: 실적`)만 본다. 금리 발표 같은 시장 전체 사건, 뉴스 기사는 제외
- 물타기로 평균 단가가 내려가 손절선 위로 돌아오면 손절선을 다시 계산한다
- 진행 중인 세션은 **세션의 현재 날짜까지만** 본다 (미래 시세로 판단하지 않음)
- 점수: 100점에서 high 15점, medium 8점씩 빼고 85점 이상 '좋음', 60점 이상 '보통', 그 아래 '개선 필요'

## API

### `GET /timemachine/sessions/{id}/review`

로그인 필요 (본인 세션만). 진행 중인 세션도 지금 날짜까지의 매매로 분석한다.

| 쿼리 | 기본값 | 설명 |
|---|---|---|
| `stop_loss_pct` | 7 | 손절선 (%) |
| `concentration_pct` | 50 | 자금 집중 기준 (%) |

`POST /timemachine/sessions/{id}/finish` 응답에도 같은 내용이 `review` 키로 들어간다 (기본 기준).

### 응답 예시

```json
{
  "session_id": "a1b2c3d4e5f6",
  "symbol": "000660",
  "name": "SK하이닉스",
  "period": {"start": "2024-04-15", "end": "2024-05-20"},
  "summary": {
    "trades": 3, "buys": 2, "flagged_buys": 2, "findings": 3,
    "score": 62, "grade": "보통",
    "headline": "'추격 매수'가 1번으로 가장 많았어요. 급등 직후에는 되돌림이 잦아요. ..."
  },
  "rules": [
    {"rule": "chase_buy", "title": "추격 매수", "description": "...", "advice": "...", "count": 1},
    {"rule": "stop_loss_ignored", "title": "손절 기준 미준수", "description": "...", "advice": "...", "count": 1},
    {"rule": "news_chase", "title": "뉴스 영향 매수", "description": "...", "advice": "...", "count": 0},
    {"rule": "over_concentration", "title": "자금 과도 집중", "description": "...", "advice": "...", "count": 1}
  ],
  "findings": [
    {
      "rule": "chase_buy", "title": "추격 매수", "date": "2024-04-26", "severity": "high",
      "message": "5거래일 동안 +12.3% 오르고 RSI 74로 과열된 상태에서 매수했어요",
      "trade_index": 0,
      "metrics": {"return_pct": 12.3, "rsi": 74.1}
    },
    {
      "rule": "stop_loss_ignored", "title": "손절 기준 미준수", "date": "2024-05-08", "severity": "high",
      "message": "손절선 -7%를 깬 뒤 5거래일 더 버텼고, 손실이 -11.2%까지 커졌어요 (2024-05-15에 매도)",
      "trade_index": 2,
      "metrics": {"breach_date": "2024-05-08", "stop_price": 171000, "held_days_after_breach": 5,
                  "exit_date": "2024-05-15", "exit_return_pct": -11.2, "extra_move_pct": -4.5}
    }
  ],
  "config": {"chase_days": 5, "chase_return_pct": 10.0, "chase_rsi": 70.0, "stop_loss_pct": 7.0,
             "stop_grace_days": 2, "news_window_days": 1, "news_rise_pct": 5.0, "concentration_pct": 50.0},
  "disclaimer": "교육용 분석이에요. ..."
}
```

- `findings[].trade_index`: 세션 `trades` 배열의 위치. 차트의 매매 표시(▲▼)와 연결할 때 쓴다. 손절 미준수인데 아직 보유 중이면 `null`
- `findings[].date`: 차트에 표시할 날짜 (손절 미준수는 손절선을 깬 날)

## 세션 데이터와 맞춰야 할 것 (임세은·전창완 님 확인 부탁)

분석 엔진 `review(trades, bars, events, initial_cash, end_date)`는 세션 dict에 의존하지 않고 아래 형식만 받는다.
지금 세션(`app/timemachine/session.py`)의 필드를 그대로 쓰고 있어서, **이 필드 이름이나 의미를 바꿀 때만** 알려 주면 된다.

| 세션 필드 | 쓰는 곳 | 필요한 형식 |
|---|---|---|
| `trades[]` | 모든 규칙 | `{"date": "YYYY-MM-DD", "side": "buy"\|"sell", "quantity": int, "price": float}`, 시간순. 체결가는 그날 종가 |
| `initial_cash` | 자금 과도 집중 | 시작 현금 |
| `start_index`, `cursor` | 분석 기간 | 일봉 배열의 시작·현재 위치 (현재 날짜 이후 시세는 쓰지 않음) |
| `symbol` | 공시 조회 | 종목 코드 |

- 수수료는 세션과 같은 0.015%로 계산한다 (`session.FEE_PCT`와 `review.FEE_PCT`가 같아야 함)
- 매매 기록에 손절가·목표가 입력이 생기면, 고정 -7% 대신 사용자가 정한 손절선으로 검사하도록 바꿀 수 있다
- 다른 화면(가상계좌 등)의 매매 기록도 위 형식으로 넘기면 같은 엔진으로 분석할 수 있다
