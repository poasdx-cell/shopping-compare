-- 뚝뚝 쇼핑 · Cloudflare D1 스키마 (SQLite)
-- 적용:
--   wrangler d1 execute ddukdduk-shopping --remote --file=cloudflare/schema.sql
--   (로컬 미리보기: --local)
--
-- 모든 날짜는 한국 시간(Asia/Seoul) 기준 'YYYY-MM-DD' 문자열입니다.
-- 금액(price, original_price)은 원(KRW) 정수, rating 은 REAL, pct 는 0~99 정수 % 입니다.

PRAGMA foreign_keys = OFF;

-- ---------------------------------------------------------------------------
-- 1) products : 플랫폼별 상품 현재 상태 (플랫폼 + 상품 id 가 기본키)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  platform       TEXT    NOT NULL CHECK (platform IN ('coupang', 'olive', 'toss', 'naver')),
  id             TEXT    NOT NULL,
  name           TEXT    NOT NULL DEFAULT '',
  price          INTEGER,
  original_price INTEGER,
  pct            INTEGER,
  category       TEXT,
  ship           TEXT,
  rating         REAL,
  reviews        INTEGER,
  price_from     TEXT,
  url            TEXT,
  image_url      TEXT,
  photo_name     TEXT,
  updated_at     TEXT    NOT NULL,
  PRIMARY KEY (platform, id)
);

-- ---------------------------------------------------------------------------
-- 2) price_history : 상품별 일 단위 가격 기록 (최근 90일 유지)
--    PK (platform, product_id, date) 가 이미 상품별 날짜 조회를 커버하지만,
--    요청 스펙에 맞춰 idx_history_lookup 이름으로도 명시해 둡니다.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS price_history (
  platform   TEXT    NOT NULL,
  product_id TEXT    NOT NULL,
  date       TEXT    NOT NULL,
  price      INTEGER NOT NULL,
  PRIMARY KEY (platform, product_id, date)
);

-- ---------------------------------------------------------------------------
-- 3) 인덱스 : 페이징·검색·정렬용
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_products_platform_cat     ON products (platform, category);
CREATE INDEX IF NOT EXISTS idx_products_platform_price   ON products (platform, price);
CREATE INDEX IF NOT EXISTS idx_products_platform_reviews ON products (platform, reviews DESC);
CREATE INDEX IF NOT EXISTS idx_products_platform_pct     ON products (platform, pct DESC);
CREATE INDEX IF NOT EXISTS idx_history_lookup            ON price_history (platform, product_id, date);
-- 90일 지난 기록 정리(DELETE ... WHERE date < ?)용
CREATE INDEX IF NOT EXISTS idx_history_date              ON price_history (date);
