"""대표 전략 템플릿 (백테스트 전략 라이브러리, 타임머신 결과 비교용)

각 전략은 조건(buy_conditions·sell_conditions)과 함께 초보자용 설명을 갖는다.
- category: trend(추세 추종) | reversal(역추세) | breakout(돌파)
- level: 1(입문) ~ 3(응용)
- how: 화면에 '이렇게 설정돼요'로 보여 줄 문장 (조건을 사람 말로 풀어 쓴 것)
- good_for / weak_for: 잘 맞는 장세와 약점
- defaults: 함께 쓰면 좋은 익절·손절·투자 비중 (백테스트 폼에 같이 채워진다)
- compare: True면 타임머신 결과 화면의 '같은 기간 비교'에도 넣는다
"""

PRESETS = [
    {
        "id": "golden_cross",
        "name": "골든크로스 / 데드크로스",
        "category": "trend",
        "level": 1,
        "description": "5일선이 20일선을 상향 돌파하면 매수, 하향 돌파하면 매도",
        "how": [
            "단기 평균(5일선)이 중기 평균(20일선)을 아래에서 위로 뚫는 날(골든크로스) 매수해요",
            "5일선이 20일선을 위에서 아래로 뚫는 날(데드크로스) 매도해요",
        ],
        "good_for": "한 방향으로 길게 오르는 추세장",
        "weak_for": "오르내림이 잦은 횡보장에서는 늦게 사고 늦게 팔아 손실이 쌓여요",
        "defaults": {"take_profit_pct": None, "stop_loss_pct": 7, "position_pct": 100},
        "compare": True,
        "buy_conditions": [
            {"left": {"name": "SMA", "period": 5}, "op": "cross_up", "right": {"name": "SMA", "period": 20}}
        ],
        "sell_conditions": [
            {"left": {"name": "SMA", "period": 5}, "op": "cross_down", "right": {"name": "SMA", "period": 20}}
        ],
    },
    {
        "id": "ma_20_60",
        "name": "20·60일선 중기 추세",
        "category": "trend",
        "level": 1,
        "description": "20일선이 60일선 위로 올라서면 매수, 아래로 내려가면 매도",
        "how": [
            "한 달 평균(20일선)이 석 달 평균(60일선)을 상향 돌파하면 매수해요",
            "20일선이 60일선을 하향 돌파하면 매도해요",
            "골든크로스보다 신호가 적고 느린 대신 잔흔들림에 덜 속아요",
        ],
        "good_for": "몇 달씩 이어지는 큰 상승 추세",
        "weak_for": "추세가 짧게 끝나면 고점 근처에서 사서 한참 내려간 뒤 팔게 돼요",
        "defaults": {"take_profit_pct": None, "stop_loss_pct": 10, "position_pct": 100},
        "compare": False,
        "buy_conditions": [
            {"left": {"name": "SMA", "period": 20}, "op": "cross_up", "right": {"name": "SMA", "period": 60}}
        ],
        "sell_conditions": [
            {"left": {"name": "SMA", "period": 20}, "op": "cross_down", "right": {"name": "SMA", "period": 60}}
        ],
    },
    {
        "id": "macd_cross",
        "name": "MACD 0선 돌파 (EMA 12·26)",
        "category": "trend",
        "level": 2,
        "description": "12일 지수평균이 26일 지수평균을 상향 돌파하면 매수, 하향 돌파하면 매도",
        "how": [
            "MACD 선(12일 EMA − 26일 EMA)이 0 위로 올라서는 순간, 즉 EMA12가 EMA26을 상향 돌파하면 매수해요",
            "EMA12가 EMA26 아래로 내려가면(MACD가 0 아래로) 매도해요",
            "지수이동평균은 최근 가격에 더 큰 비중을 둬서 단순 이동평균보다 반응이 빨라요",
        ],
        "good_for": "추세가 막 시작되는 구간",
        "weak_for": "횡보장에서는 0선 근처를 오가며 잦은 매매가 생겨요",
        "defaults": {"take_profit_pct": None, "stop_loss_pct": 7, "position_pct": 100},
        "compare": False,
        "buy_conditions": [
            {"left": {"name": "EMA", "period": 12}, "op": "cross_up", "right": {"name": "EMA", "period": 26}}
        ],
        "sell_conditions": [
            {"left": {"name": "EMA", "period": 12}, "op": "cross_down", "right": {"name": "EMA", "period": 26}}
        ],
    },
    {
        "id": "ma20_breakout",
        "name": "20일선 돌파",
        "category": "breakout",
        "level": 1,
        "description": "종가가 20일선을 위로 뚫으면 매수, 아래로 깨지면 매도",
        "how": [
            "종가가 20일 이동평균선을 아래에서 위로 뚫는 날 매수해요",
            "종가가 20일선 아래로 내려가는 날 매도해요",
            "가장 단순한 추세 확인 방법이라 다른 전략의 기준선으로 많이 써요",
        ],
        "good_for": "바닥을 다지고 반등이 시작되는 구간",
        "weak_for": "20일선 근처에서 오르내리면 매매가 아주 잦아져요 (손절을 꼭 함께 두세요)",
        "defaults": {"take_profit_pct": 15, "stop_loss_pct": 5, "position_pct": 100},
        "compare": False,
        "buy_conditions": [{"left": {"name": "PRICE"}, "op": "cross_up", "right": {"name": "SMA", "period": 20}}],
        "sell_conditions": [{"left": {"name": "PRICE"}, "op": "cross_down", "right": {"name": "SMA", "period": 20}}],
    },
    {
        "id": "bollinger_breakout",
        "name": "볼린저밴드 상단 돌파",
        "category": "breakout",
        "level": 2,
        "description": "종가가 상단 밴드를 뚫으면 매수, 중간선 아래로 내려오면 매도",
        "how": [
            "볼린저밴드는 20일선(중간선)과 그 위아래 표준편차 2배 폭(상단·하단 밴드)으로 그려요",
            "종가가 상단 밴드를 위로 뚫으면 '힘이 강하다'고 보고 매수해요",
            "종가가 중간선(20일선) 아래로 내려오면 매도해요",
        ],
        "good_for": "좁게 움직이다가 한쪽으로 크게 터지는 구간",
        "weak_for": "상단을 살짝 넘었다가 바로 되돌아오는 '가짜 돌파'에 자주 걸려요",
        "defaults": {"take_profit_pct": 20, "stop_loss_pct": 6, "position_pct": 100},
        "compare": False,
        "buy_conditions": [{"left": {"name": "PRICE"}, "op": "cross_up", "right": {"name": "BB_UPPER", "period": 20}}],
        "sell_conditions": [{"left": {"name": "PRICE"}, "op": "<", "right": {"name": "BB_MIDDLE", "period": 20}}],
    },
    {
        "id": "rsi_reversal",
        "name": "RSI 역추세",
        "category": "reversal",
        "level": 1,
        "description": "RSI(14)가 30 아래면 매수, 70 위면 매도",
        "how": [
            "RSI는 최근 14일 동안 오른 힘과 내린 힘을 0~100으로 나타낸 값이에요",
            "RSI가 30 아래(많이 팔린 '과매도')면 반등을 기대하고 매수해요",
            "RSI가 70 위(많이 오른 '과매수')면 매도해요",
        ],
        "good_for": "일정한 범위 안에서 오르내리는 박스권",
        "weak_for": "강한 하락장에서는 30 아래에 계속 머물러 '떨어지는 칼날'을 잡게 돼요",
        "defaults": {"take_profit_pct": None, "stop_loss_pct": 10, "position_pct": 100},
        "compare": True,
        "buy_conditions": [{"left": {"name": "RSI", "period": 14}, "op": "<", "right": 30}],
        "sell_conditions": [{"left": {"name": "RSI", "period": 14}, "op": ">", "right": 70}],
    },
    {
        "id": "rsi2_pullback",
        "name": "RSI(2) 단기 눌림목",
        "category": "reversal",
        "level": 3,
        "description": "200일선 위(상승 추세)에서 RSI(2)가 10 아래로 급락하면 매수, 5일선 위로 회복하면 매도",
        "how": [
            "200일선 위에 있는 종목만 대상으로 해서 큰 흐름이 오르는 중일 때만 사요",
            "2일짜리 RSI가 10 아래로 떨어지는, 짧고 강한 눌림이 나오면 매수해요",
            "종가가 5일선 위로 다시 올라오면 바로 매도해요 (보유 기간이 며칠로 짧아요)",
            "래리 코너스(Larry Connors)가 소개해 널리 알려진 단기 전략이에요",
        ],
        "good_for": "긴 상승 추세 속에서 잠깐씩 밀리는 구간",
        "weak_for": "추세가 꺾이는 순간에는 눌림이 아니라 하락의 시작일 수 있어요. 200일치 이상 데이터가 필요해요",
        "defaults": {"take_profit_pct": None, "stop_loss_pct": 8, "position_pct": 100},
        "compare": False,
        "buy_conditions": [
            {"left": {"name": "PRICE"}, "op": ">", "right": {"name": "SMA", "period": 200}},
            {"left": {"name": "RSI", "period": 2}, "op": "<", "right": 10},
        ],
        "sell_conditions": [{"left": {"name": "PRICE"}, "op": ">", "right": {"name": "SMA", "period": 5}}],
    },
    {
        "id": "bollinger_rebound",
        "name": "볼린저밴드 반등",
        "category": "reversal",
        "level": 1,
        "description": "종가가 하단 밴드 아래면 매수, 중간선 위로 올라오면 매도",
        "how": [
            "종가가 하단 밴드(20일선 − 표준편차 2배) 아래로 내려가면 '평소보다 너무 싸다'고 보고 매수해요",
            "종가가 중간선(20일선) 위로 돌아오면 매도해요",
        ],
        "good_for": "평균으로 되돌아오는 성질이 강한 박스권",
        "weak_for": "밴드를 타고 계속 내려가는 하락 추세에서는 손실이 커져요",
        "defaults": {"take_profit_pct": None, "stop_loss_pct": 8, "position_pct": 100},
        "compare": True,
        "buy_conditions": [{"left": {"name": "PRICE"}, "op": "<", "right": {"name": "BB_LOWER", "period": 20}}],
        "sell_conditions": [{"left": {"name": "PRICE"}, "op": ">", "right": {"name": "BB_MIDDLE", "period": 20}}],
    },
    {
        "id": "trend_pullback",
        "name": "추세 속 눌림목",
        "category": "reversal",
        "level": 2,
        "description": "60일선 위에서 RSI(14)가 40 아래로 내려오면 매수, 65 위면 매도",
        "how": [
            "종가가 60일선 위에 있어 중기 흐름이 오르는 중일 때만 사요",
            "그 안에서 RSI(14)가 40 아래로 잠깐 식으면 매수해요",
            "RSI가 65 위로 다시 달아오르면 매도해요",
            "역추세 전략에 추세 필터를 더해 '떨어지는 칼날'을 피하려는 방법이에요",
        ],
        "good_for": "오르면서 쉬어 가는 계단식 상승장",
        "weak_for": "60일선이 꺾이는 하락 전환기에는 신호가 늦어요",
        "defaults": {"take_profit_pct": 12, "stop_loss_pct": 6, "position_pct": 100},
        "compare": False,
        "buy_conditions": [
            {"left": {"name": "PRICE"}, "op": ">", "right": {"name": "SMA", "period": 60}},
            {"left": {"name": "RSI", "period": 14}, "op": "<", "right": 40},
        ],
        "sell_conditions": [{"left": {"name": "RSI", "period": 14}, "op": ">", "right": 65}],
    },
]

CATEGORIES = {"trend": "추세 추종", "reversal": "역추세", "breakout": "돌파"}

# 타임머신 결과의 '같은 기간 비교'에 쓰는 전략 (예전과 같은 3개)
COMPARE_PRESETS = [p for p in PRESETS if p.get("compare")]
