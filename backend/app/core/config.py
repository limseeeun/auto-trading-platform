from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """환경 변수에서 설정값을 읽어온다. (.env 또는 docker-compose environment)"""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "auto-trading-backend"

    kafka_bootstrap_servers: str = "localhost:9092"
    redis_url: str = "redis://localhost:6379/0"
    database_url: str = "postgresql://trader:change-me@localhost:5432/trading"
    vault_addr: str = "http://localhost:8200"
    vault_token: str = "dev-root-token"
    jwt_secret: str = ""  # Vault에 연결할 수 없을 때만 사용
    cookie_secure: bool = False  # https로 배포하면 true (로그인 쿠키에 Secure 속성)
    ai_service_url: str = "http://localhost:8001"

    # 시세 파이프라인
    market_source: str = "mock"  # mock | kis_replay | kiwoom
    # 가상 시세에 섞는 이상 비율. 평소엔 낮게, 시연할 때 MOCK_ANOMALY_RATE=0.02 / MOCK_PATTERN_RATE=0.002
    mock_anomaly_rate: float = 0.001
    mock_pattern_rate: float = 0.0002
    price_topic: str = "stock.price"
    tick_interval_sec: float = 1.0
    enable_consumer: bool = True
    enable_engine: bool = True  # 자동매매 엔진

    # 키움 REST API (팀 키, .env에만). 가상계좌 연습 시세·실시간 시세·개발용 모의 주문이 같이 쓴다
    kiwoom_app_key: str = ""
    kiwoom_secret_key: str = ""
    kiwoom_base_url: str = "https://mockapi.kiwoom.com"
    kiwoom_rest_per_sec: float = 4.0  # 키 하나당 REST 초당 호출 수 (공식 한도 확인 후 조정)
    kiwoom_max_realtime: int = 100  # 실시간 구독 종목 상한 (공식 한도 확인 후 조정)
    kiwoom_default_symbols: str = "005930,000660,035420,005380,035720"  # 항상 구독할 종목
    kiwoom_execution_ws: bool = True  # 실거래 켠 사용자의 체결 실시간 통보(WebSocket 00)
    kiwoom_dev_use_team_key: bool = False  # 본인 키가 없는 사용자는 팀 모의 키로 실거래 메뉴 주문 테스트
    enable_reconcile: bool = True  # 실거래 주문 대사 (1분마다 키움 당일 주문체결현황과 맞춤)
    market_extra_holidays: str = ""  # 표에 없는 휴장일 (임시 공휴일 등). 예) "2026-06-03,2026-10-02"

    # 타임머신 과거 일봉 (금융위원회 주식시세정보, 공공데이터포털)
    public_data_service_key: str = ""
    public_data_stock_url: str = "https://apis.data.go.kr/1160100/GetStockSecuritiesInfoService_V2"

    # 교육용 가상계좌 과거 분봉 재생 (한국투자 Open API, 조회 전용)
    kis_app_key: str = ""
    kis_app_secret: str = ""
    kis_base_url: str = "https://openapi.koreainvestment.com:9443"
    kis_replay_interval_sec: float = 5.0

    # 타임머신 외부 사건 수집 (OpenDART 공시 + NAVER API HUB 뉴스)
    external_events_enabled: bool = False
    opendart_api_key: str = ""
    naver_news_client_id: str = ""
    naver_news_client_secret: str = ""
    # SEC는 API 키 대신 요청 주체를 식별할 User-Agent(프로젝트명 + 연락처)를 요구한다.
    sec_user_agent: str = ""


settings = Settings()
