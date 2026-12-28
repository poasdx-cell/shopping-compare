# `data/` 필드 정의

`data/` 폴더는 수집기 원본(`downloads/collector-sample/뚝뚝_앱리스트.json`)을
`scripts/import_ddukdduk.py`로 변환한 **정적 사이트용 데이터**입니다.
피클이 수집기 데이터를 확인·정리하고, 코덱스가 변환기·웹페이지(`assets/js/app.js`)·점검(`scripts/check_links.py`)을 관리합니다.

```
data/
├─ meta.json       # 플랫폼 목록·상품 수·대가성 문구·갱신 시각
├─ coupang.json    # 쿠팡 상품
├─ olive.json      # 올리브영 상품
├─ toss.json       # 토스쇼핑 상품
└─ naver.json      # 네이버쇼핑 상품 (hidden 제외)
```

모든 파일은 UTF-8, 공백 없는 압축 JSON(`separators=(",", ":")`)입니다. null·빈 문자열인 선택 필드는 출력하지 않습니다.

---

## 1. `meta.json`

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `version` | number | 스키마 버전. 현재 `2`. |
| `madeAt` | string (ISO 8601) | 수집기 원본의 생성 시각. |
| `updatedAt` | string (`YYYY-MM-DD`) | 가격 기준일. 기본은 `madeAt` 날짜(한국 시간). |
| `generatedAt` | string (ISO 8601) | 변환기를 실행한 시각. |
| `source` | string | 입력 파일 이름 (`뚝뚝_앱리스트.json`). |
| `total` | number | 전체 상품 수(플랫폼별 `count` 합계). |
| `counts` | object | 플랫폼 id별 상품 수. 예: `{"coupang":418,"olive":1404,"toss":251,"naver":1936}` |
| `platforms[]` | array | 탭에 표시할 플랫폼 목록(순서 = 탭 순서). |

### `platforms[]`

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `id` | string | 플랫폼 식별자: `coupang` / `olive` / `toss` / `naver`. 데이터 파일 이름(`{id}.json`)과 같음. |
| `name` | string | 화면에 보이는 이름: `쿠팡` / `올리브영` / `토스쇼핑` / `네이버쇼핑`. |
| `file` | string | 데이터 파일 이름 (`{id}.json`). |
| `color` | string | 브랜드 포인트 컬러 (`#e5432f` / `#7aa32a` / `#3182f6` / `#03c75a`). |
| `count` | number | 해당 플랫폼 상품 수. |
| `disclosure` | string | 해당 플랫폼 전용 제휴 대가성 문구(탭 상단·페이지 상단·하단에 단독 표시). |

---

## 2. 플랫폼 상품 파일 (`coupang.json` · `olive.json` · `toss.json` · `naver.json`)

최상위 구조:

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `platform` | string | 플랫폼 id. |
| `updatedAt` | string (`YYYY-MM-DD`) | 가격 기준일. |
| `count` | number | 상품 수. |
| `products[]` | array | 상품 목록. |

### 공통 상품 필드

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `id` | string | 상품 식별자. 쿠팡은 원본 `key`(`productId-itemId`), 올리브영은 상품 번호(`A...`), 토스·네이버는 해시 id. |
| `name` | string | 상품명. |
| `price` | number | 판매가(원, 정수). |
| `url` | string | 제휴 링크(`https://...`). 쿠팡은 `partnerUrl` 우선, 없으면 `coupangUrl`. |
| `imageUrl` | string \| null | 상품 이미지 주소. 쿠팡은 아직 `null`(플레이스홀더 표시). 올리브영·토스·네이버는 변환기가 가벼운 CDN 썸네일 주소로 바꿔 저장합니다(아래 “이미지 썸네일 규칙”). |
| `history` | array | 가격 기록 `[[date, price], ...]`. `date`는 `YYYY-MM-DD`, 날짜 오름차순, 최근 90일·최대 90점. |

### 플랫폼별 추가 필드

| 플랫폼 | 필드 | 타입 | 설명 |
| --- | --- | --- | --- |
| 쿠팡 | `originalPrice` | number | 정가. 판매가보다 클 때만 포함. |
| 쿠팡 | `pct` | number | 할인율(%). `originalPrice`가 있을 때만 포함. |
| 쿠팡 | `ship` | string | 배송 배지(예: `로켓프레시`). 없으면 생략. |
| 쿠팡 | `photoName` | string | 원본 이미지 파일명(예: `8830227246-451180258.jpg`). 추후 `images/` 파일 매칭용. |
| 쿠팡 | `seenAt` | string | 원본 수집 시각(`2026-12-28T00:49:41`). |
| 올리브영 | `originalPrice` | number | 정가. 판매가보다 클 때만 포함. |
| 올리브영 | `category` | string | 카테고리(`category` 또는 `siteCategories[0]`). 예: `스킨케어`, `오특`. |
| 올리브영 | `rating` | number | 평점(없으면 생략). |
| 올리브영 | `reviews` | number | 리뷰 수(없으면 생략). |
| 토스쇼핑 | `category` | string | 카테고리. 예: `식품`, `뷰티`. |
| 토스쇼핑 | `rating` | number | 평점. |
| 토스쇼핑 | `reviews` | number | 리뷰 수. |
| 토스쇼핑 | `priceFrom` | string | 가격 출처(`todaydeal` → 오늘의딜, `jirum` → 지름). |
| 네이버쇼핑 | `prevPrice` | number | 직전 수집 가격(있으면). |
| 네이버쇼핑 | `category` | string | 카테고리(`siteCategories[0]`). 예: `식품`, `가전`. |
| 네이버쇼핑 | `rating` | number | 평점. |
| 네이버쇼핑 | `reviews` | number | 리뷰 수. |

### `history` 규칙

- 형식: `[["2026-09-30", 12960], ["2026-10-01", 10980], ...]` — 날짜 오름차순, 최근 90일(기준일 포함 90일 창), 최대 90점.
- **쿠팡**: 원본 `history`의 `[date, price, originalPrice]` 중 `date`·`price`만 남기고 90일 창으로 자릅니다. 기준일에 기록이 없으면 현재 `price`를 기준일 점으로 추가합니다.
- **올리브영·토스쇼핑**: 기존 `data/{platform}.json`의 기록을 유지하고 `priceAt` 날짜(한국 시간)의 `price`를 자동 누적합니다.
- **네이버쇼핑**: 기존 기록에 더해 `prevPriceAt` 날짜의 `prevPrice`(있으면 1점)와 `priceAt` 날짜의 `price`를 누적합니다.
- `history`가 2점 이상이면 모달에서 최근 3개월 꺾은선 그래프(최고가·최저가·현재가·날짜)를, 1점이면 현재가 단일 포인트 그래프를 보여 줍니다. 카드에는 인라인 스파크라인을 넣지 않고 작은 `연결하기` 버튼만 두며, 사진·제목·`연결하기`를 누르면 모달이 열리고 모달 하단 CTA(`{플랫폼}에서 보기`)로 `url`을 새 창에서 엽니다.

### 이미지 썸네일 규칙 (`imageUrl`)

실제 HTTP 200 + 축소를 확인한 CDN 규칙만 변환기(`scripts/import_ddukdduk.py`)가 적용합니다.

| 플랫폼 | 원본 | 저장하는 주소 | 크기 |
| --- | --- | --- | --- |
| 올리브영 | `.../uploads/images/goods/10/...` | `.../uploads/images/goods/400/10/...` | 400×400 |
| 네이버쇼핑 | `shop-phinf.pstatic.net/...` (원본) | 원본 주소 + `?type=f300` | 300×300 |
| 토스쇼핑 | `image-optimize/width=720,quality=75/...` | `image-optimize/width=360,quality=70/...` | 360×360 |

### 원본에서 버리는 필드

`vendorItemId`, `productId`, `itemId`, `coupangUrl`(partnerUrl 있을 때), `number`, `shop`, `row`, `sourceLists`, `toss12`, `collectedAt`, `rank`, `priceAt`, `prevPriceAt`, `siteCategories`, `popular`, `best`, `deal`, `hidden*`, `priceIsFrom`, `coupon` 등 화면에 쓰지 않는 필드는 출력하지 않습니다.

---

## 3. 표시 규칙 (공개 화면)

1. 공개 화면은 4개 플랫폼 탭(`쿠팡` → `올리브영` → `토스쇼핑` → `네이버쇼핑`, 기본 탭 `쿠팡`)으로 나뉘며, 활성 탭의 JSON만 불러와 그 플랫폼의 상품만 표시한다. 타 플랫폼 비교·순위·`최저가`·수수료율은 공개 화면에 표시하지 않는다.
2. `imageUrl`이 있으면 썸네일을 표시하고(첫 화면 상단 6개는 `loading="eager" fetchpriority="high"`, 나머지는 `loading="lazy"`), 로드에 실패하거나 `null`이면 플레이스홀더를 표시한다.
3. 정가/할인율은 `originalPrice > price`일 때만 표시한다. 평점/리뷰는 값이 있을 때만 표시한다.
4. `url`이 `https?://`가 아니면 모달 CTA를 비활성 “연결 가능한 주소가 없어요”로 표시한다. 링크는 `target="_blank" rel="sponsored nofollow noopener"`로 연다.
5. 카드에는 스파크라인·대기 문구 없이 사진 · 제목 · 가격(정가/할인) · 평점/리뷰 · `연결하기` 버튼만 둔다. 사진·제목·`연결하기`를 누르면 모달이 열리고, `history` 2점 이상은 최근 3개월 꺾은선 그래프, 1점은 현재가 단일 포인트 그래프를 보여 준다. 모달 하단의 큰 CTA 버튼이 `url`로 새 창 연결한다.
6. 대가성 문구는 `meta.platforms[].disclosure`를 페이지 상단·탭 상단·하단에 항상 단독 노출한다.

## 4. 대가성 문구 규칙

- `meta.json`의 각 플랫폼 `disclosure`는 비울 수 없으며 “수수료를 제공받습니다” 문구를 포함해야 한다.
- 글에 특정 플랫폼 제휴 링크를 걸면 그 플랫폼의 문구를 글 안에 표기한다.
- 데이터를 갱신한 뒤에는 `python3 scripts/check_links.py`로 누락·이상값을 점검한다.
