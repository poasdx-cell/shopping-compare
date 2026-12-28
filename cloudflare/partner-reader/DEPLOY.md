# 뚝뚝 쇼핑 · `ddukdduk-partner` D1 읽기 전용 Worker (`cloudflare/partner-reader/`)

기존 **`ddukdduk-partner` D1** (`database_id: 101b0fa4-8fbc-4e42-9eff-6ccb7a624ecb`)의
**`products_one`** 테이블을 **읽기 전용(`SELECT`)으로만** 읽어 **1시간(3,600초) 엣지 캐시**로
제공하는 전용 공개 읽기 Worker 입니다.

- 기존 `ddukdduk-partner` Worker와 DB 스키마는 **건드리지 않습니다** (SELECT 3개만 사용, `INSERT`/`UPDATE`/`DELETE` 없음).
- 기존 라이브 GitHub Pages 사이트(`index.html`, `assets/`, `data/`)도 **건드리지 않습니다**.
- 모든 SQL 값은 `?` 바인딩으로만 전달합니다.

| 파일 | 역할 |
| --- | --- |
| `worker.js` | 읽기 전용 API Worker (`/api/meta`, `/api/products`, `/api/products/:shop/:pid/history`) |
| `wrangler.toml` | Worker 이름·D1 바인딩 설정 (`ddukdduk-shopping-read` → `DB` = `ddukdduk-partner`) |
| `.gitignore` | 상위 `cloudflare/.gitignore`의 `wrangler.toml` 제외를 되돌려 이 설정을 함께 커밋 |

---

## 🚀 배포 (3줄)

저장소 루트에서:

```bash
cd cloudflare/partner-reader
npx wrangler login   # 최초 1회 (이미 로그인했으면 생략)
npx wrangler deploy
```

- Node.js 18 이상이 필요합니다.
- 배포가 끝나면 `https://ddukdduk-shopping-read.<계정-서브도메인>.workers.dev` 주소가 출력됩니다.
- **이 Worker URL을 피클에게 알려 주면**, 피클이 `shopping-compare` 프론트를 이 API에 연결해 줄게요.
  (예: `https://ddukdduk-shopping-read.xxxx.workers.dev`)

> 기존 `ddukdduk-partner` Worker는 이름이 다르므로(`ddukdduk-shopping-read`) 덮어쓰지 않습니다.
> D1 은 새로 만들지 않고 기존 `ddukdduk-partner` 를 `DB` 바인딩으로 그대로 읽기만 합니다.

---

## 📡 API

### 1) `GET /api/meta`

플랫폼(shop)별 `hidden = 0` 상품 수와 최신 갱신일(`max(updated)`)을 돌려줍니다. (1시간 캐시)

```json
{
  "ok": true,
  "total": 3895,
  "counts": { "coupang": 126, "olive": 1404, "toss": 424, "naver": 1941 },
  "updated": { "coupang": "20261229", "olive": "20261229", "toss": "20261229", "naver": "20261229" },
  "updatedAt": "2026-12-29",
  "platforms": [
    { "id": "coupang", "name": "쿠팡", "color": "#e5432f", "count": 126, "updated": "20261229", "updatedAt": "2026-12-29", "disclosure": "..." }
  ],
  "historyDays": 90,
  "cacheSeconds": 3600,
  "generatedAt": "2026-12-29T00:00:00.000Z"
}
```

### 2) `GET /api/products`

| 파라미터 | 설명 |
| --- | --- |
| `shop` | 필수. `coupang` · `olive` · `toss` · `naver` |
| `q` | 상품명·카테고리·배지 검색어 (대소문자 무시, 최대 80자) |
| `category` | 카테고리 정확 일치 (아래 `categories` 값) |
| `sort` | `default`(할인율↑→리뷰↑) · `price_asc` · `pct_desc` · `reviews_desc` |
| `page` | 1부터 (기본 1, 최대 10000) |
| `limit` | 1~100 (기본 24) |

- `hidden = 0` 상품만 반환하며 **`soldout` 상품도 포함**합니다(`soldout: true/false`).
- 이미지 썸네일 자동 최적화:
  - 올리브영: `.../uploads/images/goods/10/...` → `.../goods/400/10/...` (400×400)
  - 네이버쇼핑: `shop-phinf.pstatic.net/...` → `?type=f300` (300×300)
  - 토스쇼핑: `image-optimize/width=720,quality=75/` → `width=360,quality=70/`
- `lists` 컬럼 파싱:
  - `category`: 대표 카테고리 (예: `"로켓프레시 두부#9,API 식품#36"` → `"두부"`, `"많이 본 가구/인테리어#10"` → `"가구/인테리어"`, `"바디케어"` → `"바디케어"`)
  - `categories`: 해당 상품이 속한 모든 카테고리 배열
  - `badges`: 목록 이름 + 순위 문자열 배열 (예: `["로켓프레시 두부 #9", "API 식품 #36"]`)
  - `lists`: 원본 파싱 결과 `[{ "name": "로켓프레시 두부", "rank": 9 }, ...]`
  - `ship`: `로켓프레시` · `로켓배송` · `로켓와우` 감지 시 해당 문자열

응답 상품 객체 예:

```json
{
  "shop": "coupang",
  "id": "10000011246158-20002213935795",
  "name": "…",
  "price": 321750,
  "originalPrice": null,
  "pct": null,
  "lowPrice": 321750,
  "lowDate": "2026-12-28",
  "updated": "20261228",
  "updatedAt": "2026-12-28",
  "rating": null,
  "reviews": null,
  "soldout": false,
  "imageUrl": null,
  "url": "https://link.coupang.com/…",
  "category": "골드박스",
  "categories": ["골드박스"],
  "badges": ["API 골드박스 #5"],
  "lists": [{ "name": "API 골드박스", "rank": 5 }],
  "ship": null
}
```

응답 최상위에는 `ok`, `shop`, `page`, `limit`, `total`, `totalPages`, `hasMore`, `sort`, `q`, `category`,
`count`, `categories`(플랫폼 전체 카테고리 + 개수), `products`, `cacheSeconds`, `generatedAt` 이 들어 있습니다.

### 3) `GET /api/products/:shop/:pid/history`

`history` 컬럼을 유연하게 파싱해 **최근 90일(기준일 포함) 날짜 오름차순** `[[YYYY-MM-DD, price], ...]` 로 돌려줍니다. (1시간 캐시)

지원 형식:
- 실제 DB 형식: `"20260925:11950;20260926:12680;…"` (`YYYYMMDD:price;…`)
- `[["YYYY-MM-DD", price, ...], ...]`
- `[{ "date": "YYYY-MM-DD", "price": 12960 }, ...]`
- `{ "YYYY-MM-DD": price, ... }` / `{ "YYYY-MM-DD": { "price": price } }`
- 위 형식들의 JSON 문자열, `"YYYY-MM-DD:price,…"` · `"YYYY-MM-DD=price"` 등

```json
{
  "ok": true,
  "shop": "olive",
  "id": "A000000000207",
  "days": 90,
  "from": "2026-10-01",
  "to": "2026-12-29",
  "count": 2,
  "history": [["2026-12-22", 19200], ["…"]],
  "cacheSeconds": 3600,
  "generatedAt": "2026-12-29T00:00:00.000Z"
}
```

- `hidden = 0` 이 아니거나 없는 상품이면 `404 { "ok": false, "error": "not_found" }`.

---

## ⚡ 캐시 · 비용

- 응답 헤더: `Cache-Control: public, max-age=3600, s-maxage=3600` (1시간 = 3,600초)
- Cloudflare Cache API(`caches.default`)에 **응답**과 **플랫폼별 상품 데이터셋**을 1시간 저장합니다.
  - 응답 캐시 키는 `shop`·`q`·`category`·`sort`·`page`·`limit` 만 남긴 정규화 URL이라 불필요한 키가 쌓이지 않습니다.
  - `X-Cache-Status: HIT` / `MISS` / `BYPASS` 로 캐시 상태를 확인할 수 있습니다.
- D1 읽기 추정: `products_one` 약 10,885행을 1시간에 한 번 수준으로 읽어 **하루 약 26만~52만 행**
  (무료 한도 500만 행/일의 약 5~10%, **0원**). 방문자가 늘어도 D1 읽기는 캐시 적중으로 거의 늘지 않습니다.

## 🌐 CORS

기본 허용 Origin:
- `https://poasdx-cell.github.io`
- `https://shopping-compare.pages.dev`
- `https://*.shopping-compare.pages.dev`
- `http://localhost:8787`, `http://localhost:8788`, `http://127.0.0.1:8787`, `http://127.0.0.1:8788`

`wrangler.toml` 의 `[vars]` 에서 `ALLOWED_ORIGINS` 주석을 풀어 바꿀 수 있습니다.
`OPTIONS` 프리플라이트는 `204` 로 응답합니다.

---

## ✅ 배포 후 확인

```bash
API=https://ddukdduk-shopping-read.<계정-서브도메인>.workers.dev

curl -sS "$API/api/meta"
curl -sS "$API/api/products?shop=coupang&page=1&limit=24"
curl -sS "$API/api/products?shop=olive&sort=price_asc&page=1&limit=5"
curl -sS "$API/api/products/olive/A000000000207/history"

# 두 번째 호출은 캐시 적중(X-Cache-Status: HIT) 확인 (응답 헤더만 보기)
curl -sS -D - -o /dev/null "$API/api/meta" | grep -i -E "cache-control|x-cache-status|access-control"
```

## 🛡️ 안전성 메모

- `worker.js` 의 SQL 은 아래 3개가 전부이며 모두 `SELECT` 입니다.
  1. `SELECT shop, COUNT(*) AS cnt, MAX(updated) AS max_updated FROM products_one WHERE hidden = 0 GROUP BY shop`
  2. `SELECT shop, pid, name, image, link, price, orig_price, low_price, low_date, updated, rating, reviews, soldout, lists FROM products_one WHERE shop = ? AND hidden = 0`
  3. `SELECT history FROM products_one WHERE shop = ? AND pid = ? AND hidden = 0 LIMIT 1`
- `shop` 은 화이트리스트(`coupang`·`olive`·`toss`·`naver`)로만 허용하고, `q`·`category`·`pid` 는 SQL 문자열에 섞이지 않습니다(검색·필터·정렬·페이징은 JS 에서 처리).
- 응답은 `JSON.stringify` 로만 만들어지며 `X-Content-Type-Options: nosniff` 를 붙입니다.
