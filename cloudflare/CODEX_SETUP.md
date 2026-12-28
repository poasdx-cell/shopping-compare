# 뚝뚝 쇼핑 · Cloudflare D1 + Workers 세팅 가이드 (피클 × 코덱스)

기존 GitHub Pages 정적 사이트(`index.html`, `assets/`, `data/`)는 **그대로 두고**, 같은 상품 데이터를
Cloudflare D1에 적재해 Workers API(`/api/meta`, `/api/products`, `/api/products/:platform/:id/history`)로
**필요한 24개만 빠르게** 읽을 수 있게 하는 세팅입니다.

- 담당: **피클** = 수집기 데이터 확인·적재 결과 검증 / **코덱스** = Workers·D1 세팅·배포·자동화
- 새로 추가된 파일은 모두 `cloudflare/` 폴더 안에만 있습니다.

| 파일 | 역할 |
| --- | --- |
| `cloudflare/schema.sql` | D1 테이블(`products`, `price_history`) + 인덱스 6개 |
| `cloudflare/worker.js` | Workers API 코드 (읽기 3종 + 적재 1종, CORS 포함) |
| `cloudflare/wrangler.toml.example` | 설정 예시 (복사해서 `wrangler.toml` 로 사용, 커밋 제외) |
| `cloudflare/.gitignore` | `wrangler.toml`, `.dev.vars` 등 로컬 설정 커밋 제외 |
| `cloudflare/CODEX_SETUP.md` | 이 문서 |

---

## 사전 준비

- Cloudflare 계정 (무료 플랜으로 충분)
- Node.js 18 이상 (wrangler 실행용). 설치돼 있지 않으면 <https://nodejs.org> 에서 LTS 설치
- 아래 명령은 모두 **저장소의 `cloudflare/` 폴더에서** 실행합니다.

```bash
cd cloudflare

# wrangler 를 프로젝트에 설치(권장) — 이후 npx wrangler ... 로 실행
npm install --save-dev wrangler
# 또는 전역 설치: npm install -g wrangler
```

---

## 1단계. wrangler 로그인

```bash
npx wrangler login
```

- 브라우저가 열리면 Cloudflare 계정으로 로그인 → **Allow** 클릭.
- 확인: `npx wrangler whoami` 에 계정 이메일과 Account ID 가 보이면 성공.
- CLI 환경(브라우저가 안 열리는 서버)에서는 `npx wrangler login --browser=false` 로 나온 링크를 직접 열어 인증합니다.

## 2단계. D1 데이터베이스 생성 → `wrangler.toml` 만들기

```bash
npx wrangler d1 create ddukdduk-shopping
```

출력에서 `database_id = "xxxxxxxx-xxxx-..."` 를 복사한 뒤:

```bash
cp wrangler.toml.example wrangler.toml
```

`wrangler.toml` 의 `database_id = "REPLACE_WITH_DATABASE_ID_FROM_wrangler_d1_create"` 부분을 복사한 값으로 바꿉니다.
(`wrangler.toml` 은 `.gitignore` 로 커밋되지 않습니다.)

## 3단계. `schema.sql` 적용

```bash
# 원격 D1에 적용
npx wrangler d1 execute ddukdduk-shopping --remote --file=schema.sql

# 적용 확인: 테이블·인덱스 목록
npx wrangler d1 execute ddukdduk-shopping --remote --command="SELECT name, type FROM sqlite_master WHERE type IN ('table','index') ORDER BY type, name"
```

- `products`, `price_history` 테이블과 `idx_products_platform_cat`, `idx_products_platform_price`,
  `idx_products_platform_reviews`, `idx_products_platform_pct`, `idx_history_lookup`, `idx_history_date` 인덱스가 보이면 성공.
- `name` 테이블은 D1 내부 테이블(`_cf_KV`, `d1_migrations` 등)이라 무시해도 됩니다.
- 로컬 개발용 DB에 먼저 해보려면 `--remote` 대신 `--local` 로 실행합니다.

## 4단계. `INGEST_TOKEN` 시크릿 설정

수집기 데이터 적재(`POST /api/ingest`)는 **Bearer 토큰이 없으면 401** 입니다. 충분히 긴 임의 문자열을 하나 정해 시크릿으로 넣습니다.

```bash
# 원격 배포용 시크릿 (입력창에 토큰을 붙여 넣고 Enter)
npx wrangler secret put INGEST_TOKEN

# 로컬(dev) 테스트용 — wrangler.toml 옆에 .dev.vars 파일
printf 'INGEST_TOKEN=로컬테스트용토큰\n' > .dev.vars
```

- 토큰은 채팅·문서·커밋에 적지 말고 비밀번호 관리자에 보관하세요.
- (선택) 허용 도메인을 바꾸려면 `wrangler.toml` 의 `[vars]` 에서 `ALLOWED_ORIGINS` 주석을 풀고 수정합니다.
  비워 두면 `https://poasdx-cell.github.io`, `https://shopping-compare.pages.dev`, `https://*.shopping-compare.pages.dev`,
  `http://localhost:8787`, `http://localhost:8788` 을 자동 허용합니다(`*` 와일드카드 사용 가능).

## 5단계. 배포 → 첫 적재 → 확인

```bash
# 배포 (배포 출력에 https://ddukdduk-shopping-api.<계정 서브도메인>.workers.dev 주소가 나옵니다)
npx wrangler deploy
```

배포된 주소를 `API` 로 두고 아래를 실행합니다(예: `API=https://ddukdduk-shopping-api.xxxx.workers.dev`).

```bash
# (1) 첫 적재 — 쿠팡 원본 90일 가격 기록까지 한 번에 백필 (약 3만 행, 무료 한도 10만 행 이내)
curl -sS -X POST "$API/api/ingest?backfill=1" \
  -H "Authorization: Bearer $INGEST_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @../downloads/collector-sample/뚝뚝_앱리스트.json

# (2) 이후 일일 적재 — 오늘 가격 + 네이버 직전가만 누적 (약 9,700행)
curl -sS -X POST "$API/api/ingest" \
  -H "Authorization: Bearer $INGEST_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @../downloads/collector-sample/뚝뚝_앱리스트.json

# (3) 확인
curl -sS "$API/api/meta"
curl -sS "$API/api/products?platform=coupang&page=1&limit=24&sort=price_asc"
curl -sS "$API/api/products/olive/A000000223414/history"
```

- 토큰 없이 호출하면 `401`, 토큰이 틀리면 `401` → `INGEST_TOKEN` 설정을 다시 확인하세요.
- `503 ingest_not_configured` 는 `npx wrangler secret put INGEST_TOKEN` 을 아직 안 한 경우입니다.
- 첫 적재 후 `/api/meta` 의 `total` 이 4,009, `counts` 가 `coupang 418 / olive 1404 / toss 251 / naver 1936` 인지 봅니다.

### 수집기(파이썬)에서 호출하는 예시

```python
import json
import urllib.request

API = "https://ddukdduk-shopping-api.<계정 서브도메인>.workers.dev"
TOKEN = "<INGEST_TOKEN>"

raw = json.load(open("../downloads/collector-sample/뚝뚝_앱리스트.json", encoding="utf-8"))

# 무료 플랜 CPU 여유를 위해 플랫폼별로 나눠 POST
# (첫 적재에 쿠팡 90일 기록까지 넣으려면 coupang 호출에만 ?backfill=1)
for platform in ("coupang", "olive", "toss", "naver"):
    url = f"{API}/api/ingest"
    if platform == "coupang":
        url += "?backfill=1"
    body = {"madeAt": raw.get("madeAt"), "shops": {platform: raw["shops"].get(platform, [])}}
    req = urllib.request.Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as res:
        print(platform, res.status, res.read().decode("utf-8"))
```

응답에는 `rowsWritten`(`products`, `priceHistory`, `deletedOldHistory`, `total`), `platforms`별 처리 건수,
`batches`, `ms` 가 들어 있습니다.

---

## 무료 플랜 주의사항 (꼭 읽기)

Cloudflare 무료 플랜 기준 한도와, 이 세팅에서의 실제 수치입니다.

| 항목 | 무료 한도 | 이 세팅 |
| --- | --- | --- |
| D1 행 쓰기 | **하루 10만 행** | 기본 적재 1회 **약 9,664행** → 하루 1~2회면 충분 (10회까지 여유) |
| D1 행 읽기 | 하루 500만 행 | 페이지 1회(24개 + 카테고리 + 개수) 약 1,500행 → 수천 번 조회 가능 |
| D1 저장 용량 | DB당 500MB / 계정 5GB | 4,009개 + 90일 기록 최대 약 36만 행, 수십 MB 수준 |
| Workers 요청 | 하루 10만 회 | 정적 사이트 옆 API 용도라 충분 |
| Workers CPU | **요청당 10ms** | 전체 파일(3MB) 1회 적재는 10ms를 넘길 수 있음 → 아래 분할 팁 참고 |
| D1 쿼리/호출 | 1,000회 | `db.batch()` 1회 = 쿼리 1회로 계산(200문장 넘는 배치도 1회) |
| D1 바인딩 파라미터 | 쿼리당 100개 | 상품 6행/문(15열×6=90), price_history 25행/문(4열×25=100)으로 자동 분할 |
| LIKE 패턴 | 50바이트 | 검색어 `q` 는 코드가 50바이트에 맞춰 자동으로 잘라 검색 |

### 행 쓰기(rows written) 추산 — `뚝뚝_앱리스트.json` 4,009개 기준

| 적재 방식 | 구성 | 합계 |
| --- | --- | --- |
| **기본(일일)** `POST /api/ingest` | products 4,009 + price_history 5,655 (쿠팡 418 · 올리브 1,404 · 토스 251 · 네이버 3,582) | **9,664행** |
| **첫 적재(백필)** `POST /api/ingest?backfill=1` | 위 9,664 + 쿠팡 원본 90일 history 20,479 (기본 418 외 추가분) | **30,143행** |
| 90일 지난 기록 정리(`prune`, 기본 켜짐) | 90일 넘은 price_history 삭제 — 하루 약 4,000~5,600행 추가 | 90일 뒤부터 |

- 기본 적재 9,664행 기준 → 하루 **최대 10회**까지 10만 행 안. **하루 1~2회면 안전**합니다.
- 백필은 첫 한 번만, 그 뒤에는 `?backfill=1` 없이 부르면 매일 9,664행만 씁니다.
- 정리(`prune`)를 끄려면 `?prune=0` 을 붙입니다(오래된 기록이 계속 쌓임).
- 같은 데이터를 다시 넣어도 `ON CONFLICT ... DO UPDATE` 라 행이 늘지 않고, 쓴 행 수만 다시 계산됩니다.

### 무료 플랜 CPU 10ms 팁 (1102 `exceededCpu` 가 날 때)

전체 4,009개(JSON 3MB)를 한 번에 POST하면 10ms CPU를 넘겨 `Worker exceeded resource limits`(1102)가 날 수 있습니다.
이때는 `POST /api/ingest` 의 분할 옵션을 씁니다.

| 옵션 | 뜻 | 예 |
| --- | --- | --- |
| `?only=olive,naver` | 해당 플랫폼만 적재 | `?only=coupang&backfill=1` |
| `?skip=0&take=500` | 플랫폼 배열의 구간만 적재(500개씩) | `?only=naver&skip=0&take=500`, 다음은 `skip=500` |
| `?date=YYYY-MM-DD` | 기준일 강제(기본: `madeAt` 의 한국 날짜) | 테스트용 |

분할해도 결과는 같습니다(각 호출이 해당 상품만 upsert).

---

## API 요약

모든 응답은 JSON 이고 `Content-Type: application/json` 입니다. 오류는 `{ "ok": false, "error": "...", "message": "..." }` 형태입니다.

### `GET /api/meta`

```json
{
  "ok": true,
  "total": 4009,
  "updatedAt": "2026-12-28",
  "counts": { "coupang": 418, "olive": 1404, "toss": 251, "naver": 1936 },
  "platforms": [
    { "id": "coupang", "name": "쿠팡", "color": "#e5432f", "count": 418, "updatedAt": "2026-12-28", "disclosure": "이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다." }
  ],
  "generatedAt": "2026-12-29T01:10:00.000Z"
}
```

`Cache-Control: public, max-age=300, stale-while-revalidate=600`

### `GET /api/products`

| 파라미터 | 기본 | 설명 |
| --- | --- | --- |
| `platform` | (필수) | `coupang` / `olive` / `toss` / `naver` |
| `q` | 빈 값 | 상품명 검색(`LIKE`, 50바이트로 자동 절단) |
| `category` | 빈 값 | 카테고리 정확 일치 |
| `sort` | `default` | `default`(할인율↑·리뷰↑·id↑) / `price_asc` / `pct_desc` / `reviews_desc` |
| `page` | `1` | 1부터 |
| `limit` | `24` | 1~100 (최대 100) |
| `with` | 없음 | `with=history` 면 상품마다 `history: [[date, price], ...]` 도 함께 |

응답:

```json
{
  "ok": true, "platform": "coupang", "page": 1, "limit": 24,
  "total": 418, "totalPages": 18, "hasMore": true,
  "sort": "price_asc", "q": null, "category": null, "count": 24,
  "categories": [{ "category": "식품", "count": 210 }],
  "products": [
    { "id": "8830227246-451180258", "name": "다향 1등급 훈제 오리 슬라이스, 600g, 1개",
      "price": 9900, "originalPrice": 11404, "pct": 14, "category": null, "ship": "로켓프레시",
      "rating": null, "reviews": null, "priceFrom": null,
      "url": "https://link.coupang.com/re/AFFSDP?...", "imageUrl": null,
      "photoName": "8830227246-451180258.jpg", "updatedAt": "2026-12-28" }
  ],
  "generatedAt": "2026-12-29T01:10:00.000Z"
}
```

- 필드 이름은 기존 `data/*.json` 의 camelCase 와 같습니다(`imageUrl`, `originalPrice`, `priceFrom` …).
- `categories` 는 그 플랫폼의 카테고리 목록(상품 수 많은 순)입니다. 카테고리가 없는 플랫폼(쿠팡)은 빈 배열.

### `GET /api/products/:platform/:id/history`

최근 90일(오늘 포함) 가격 기록을 날짜 오름차순 `[[date, price], ...]` 로 돌려줍니다.

```json
{ "ok": true, "platform": "olive", "id": "A000000223414", "days": 90,
  "from": "2026-10-01", "to": "2026-12-29", "count": 1,
  "history": [["2026-12-28", 9900]] }
```

- 없는 상품이면 `404 { "ok": false, "error": "not_found" }`.

### `POST /api/ingest`

- 헤더: `Authorization: Bearer <INGEST_TOKEN>` (없으면 `401`)
- 본문: `뚝뚝_앱리스트.json` 그대로(`{ madeAt, shops: { coupang: [...], olive: [...], toss: [...], naver: [...] } }`)
  또는 `shops` 객체만(`{ coupang: [...], ... }`) 보내도 됩니다.
- 변환 규칙은 `scripts/import_ddukdduk.py` 와 같습니다.
  - 쿠팡: `key` → id, `partnerUrl` 우선(없으면 `coupangUrl`), `photo` → `photo_name`, `image_url` 은 null
  - 올리브영: `category` 또는 `siteCategories[0]`, 사진 `goods/10/...` → `goods/400/...`
  - 토스쇼핑: 사진 `width=720,quality=75` → `width=360,quality=70 / 360`, `priceFrom` 저장
  - 네이버쇼핑: `hidden: true` 상품 제외, 사진 `?type=f300`, `prevPrice`(직전가)와 현재가를 각각 날짜에 맞춰 누적
  - 모든 플랫폼: `originalPrice > price` 일 때만 정가·할인율 저장, `rating/reviews` 는 0보다 클 때만 저장
- 쿼리 옵션: `backfill=1`, `prune=0`, `only=`, `skip=`, `take=`, `date=`
- 응답 예시:

```json
{ "ok": true, "refDate": "2026-12-28", "cutoff": "2026-09-30",
  "backfill": false, "prune": true,
  "platforms": { "coupang": { "received": 418, "processed": 418, "saved": 418, "skippedHidden": 0 } },
  "products": 4009, "historyPoints": 5655,
  "rowsWritten": { "products": 4009, "priceHistory": 5655, "deletedOldHistory": 0, "total": 9664 },
  "batches": 10, "ms": 812 }
```

- 사이트에서 바로 호출할 때는 `fetch("https://<워커주소>/api/products?platform=coupang&limit=24")` 처럼 쓰면 됩니다.
  GitHub Pages(`https://poasdx-cell.github.io`) 출처는 CORS로 허용돼 있습니다.
- 적재 후 수집기 목록에서 사라진 상품(오래된 상품)은 자동 삭제하지 않습니다. 필요하면
  `DELETE FROM products WHERE platform = ? AND updated_at < ?` 를 기준일과 함께 따로 실행하세요(선택).

---

## (선택) 쿠팡 상품 사진을 R2에 올리기

쿠팡은 제휴 이미지 URL 이 없어 `products.image_url` 이 비어 있고 `photo_name`(예: `8830227246-451180258.jpg`)만 저장됩니다.
수집기가 받아 둔 사진 파일을 보여 주고 싶을 때만 R2를 씁니다 — **지금 단계에서는 안 해도 됩니다.**

```bash
# 1) 버킷 생성
npx wrangler r2 bucket create ddukdduk-images

# 2) wrangler.toml 의 r2_buckets 주석을 풀고 다시 배포
npx wrangler deploy

# 3) 사진 업로드 (예: 수집기 photos 폴더 전체)
npx wrangler r2 object put ddukdduk-images/coupang/8830227246-451180258.jpg --file=./photos/8830227246-451180258.jpg
```

- `worker.js` 에 R2 바인딩(`env.IMAGES`)은 아직 연결돼 있지 않습니다. 사진 서빙 경로(예: `/images/coupang/:file` → `env.IMAGES.get()`)가
  필요해지면 코덱스가 같은 워커에 추가하면 됩니다. 그때까지 쿠팡 카드는 정적 사이트처럼 플레이스홀더로 표시됩니다.
- R2 무료 한도: 저장 10GB, 월 Class A 100만 회 / Class B 1,000만 회.

---

## 트러블슈팅

| 증상 | 원인·해결 |
| --- | --- |
| 배포 중 `database_id ... not found` | `wrangler.toml` 의 `database_id` 를 `wrangler d1 create` 출력값으로 바꿨는지 확인 |
| `401 unauthorized` | `Authorization: Bearer <INGEST_TOKEN>` 헤더 누락·오타. `npx wrangler secret put INGEST_TOKEN` 후 **재배포 없이도** 적용됨(새 요청부터) |
| `503 ingest_not_configured` | 시크릿이 아직 없음 → `npx wrangler secret put INGEST_TOKEN` |
| `1102 Worker exceeded resource limits` | 무료 플랜 CPU 10ms 초과 → `?only=` / `?skip=&take=` 로 나눠 호출(위 "CPU 10ms 팁") |
| `400 invalid_platform` | `platform=` 값이 `coupang|olive|toss|naver` 중 하나인지 확인 |
| `404 not_found` (history) | 아직 적재하지 않았거나 hidden 으로 제외된 상품 |
| 브라우저에서 CORS 오류 | 접속 도메인이 허용 목록에 없음 → `wrangler.toml` `[vars] ALLOWED_ORIGINS` 에 도메인 추가 후 재배포 |
| 적재는 됐는데 `/api/meta` 의 `updatedAt` 이 예전 날짜 | `madeAt` 이 기준일이 됩니다. 오늘 기준으로 넣으려면 `?date=YYYY-MM-DD` |

---

## 체크리스트 (배포 끝나면)

- [ ] `wrangler d1 execute ... schema.sql` 성공 (테이블 2개 + 인덱스 6개)
- [ ] `npx wrangler deploy` 성공, 워커 주소 확보
- [ ] 첫 적재 `?backfill=1` → 응답 `rowsWritten.total` ≈ 30,143
- [ ] 이후 기본 적재 → `rowsWritten.total` ≈ 9,664 (products 4,009 + price_history 5,655)
- [ ] `GET /api/meta` total 4,009 / counts `coupang 418, olive 1404, toss 251, naver 1936`
- [ ] `GET /api/products?platform=olive&limit=24&sort=price_asc` 200 + 상품 24개
- [ ] 상품 1개 history 조회 200 + `[[date, price], ...]`
- [ ] 토큰 없이 `POST /api/ingest` → 401
