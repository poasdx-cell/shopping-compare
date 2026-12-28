# `data/products.json` 필드 정의

`data/products.json`은 이 사이트와 비교 글의 **단일 데이터 원본**입니다.
피클이 가격·제휴 링크를 갱신하고, 웹페이지(`assets/js/app.js`)와 `scripts/check_links.py`가 이 파일을 읽습니다.

## 최상위 필드

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `schemaVersion` | number | 스키마 버전. 현재 `1`. |
| `updatedAt` | string (`YYYY-MM-DD`) | 파일 전체를 마지막으로 갱신한 날짜. |
| `disclosure` | string | 페이지 상단·하단에 노출하는 **제휴 대가성 문구**(공정위 표시광고법 대응). 비울 수 없음. |
| `priceNotice` | string | 가격 변동 안내 문구. |
| `tieBreakRule` | string | 가격이 같을 때 정렬 규칙 설명. |
| `disclosureByPlatform` | object | 플랫폼 `id`별 필수 대가성 문구. 제휴 링크를 거는 채널의 문구를 글에 표기한다. |
| `platforms` | array | 비교 대상 플랫폼 목록(수수료율·우선순위). |
| `products` | array | 상품 목록. |

### `platforms[]`

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `id` | string | 플랫폼 식별자 (`oliveyoung`, `tossshopping`, `naver`, `coupang`). `offers[].platform`과 연결. |
| `name` | string | 화면에 보이는 이름. |
| `program` | string | 제휴 프로그램 이름. |
| `feeRate` | string | 수수료율(예: `직접 7% / 간접 3%`, `최대 5%`, `판매자별 상이`, `기본 3%`). |
| `feeNote` | string | 정산·인정 조건 메모. |
| `priority` | number | **가격이 같을 때 우선 정렬 순위**(작을수록 우선). 올리브영 1 → 토스쇼핑 2 → 네이버쇼핑 3 → 쿠팡 4. |

### `products[]`

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `id` | string | 상품 식별자(URL·파일명에 쓸 수 있는 영문·숫자·하이픈). |
| `name` | string | 상품명(용량·구성 포함). |
| `brand` | string | 브랜드. |
| `category` | string | 카테고리. 예: `뷰티/수분크림`. 필터 칩에 그대로 사용. |
| `capacity` | string | 용량·구성. 비교 조건이 같은지 확인용. |
| `checkedAt` | string (`YYYY-MM-DD`) | 이 상품의 가격을 마지막으로 확인한 날짜. |
| `memo` | string | 참고 메모(오픈마켓 일반 최저가, 배송비 포함 비교 등). |
| `post` | string \| null | 비교 글 파일 경로(`posts/…md`). |
| `offers` | array | 플랫폼별 가격·링크 4개(플랫폼당 1개). |

### `products[].offers[]`

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `platform` | string | `platforms[].id` 중 하나. |
| `price` | number \| null | **배송비 제외 판매가(원, 정수)**. 미확인이면 `null`. `null`이면 화면에 "확인 중"으로 표시하고 최저가 비교에서 제외. |
| `shipping` | string \| null | 배송 조건(예: `무료배송`, `3,000원`). 미확인이면 `null`. |
| `url` | string \| null | 발급받은 제휴 링크. 미발급이면 `null` → 화면에 비활성 버튼 "제휴 링크 준비 중". |
| `note` | string | 가격·구성 메모(기준 사이트, 기획세트 여부 등). |
| `checkedAt` | string \| null | 이 플랫폼 가격의 확인일. |
| `source` | string \| null | 확인 출처(예: `다나와`, `에누리`, `공식 앱`). |

## 표시·정렬 규칙

1. 공개 화면은 플랫폼 탭(`올리브영` · `토스쇼핑` · `네이버쇼핑` · `쿠팡`, 기본 탭 `쿠팡`)으로 나뉘고, 선택한 플랫폼의 오퍼 하나만 카드에 표시한다. 타 플랫폼 비교·순위·수수료율은 공개 화면에 표시하지 않는다.
2. `price`가 `null`인 오퍼는 카드에 "가격 확인 중"으로 표시한다.
3. `url`이 `null`이면 링크 버튼 대신 비활성 버튼("제휴 링크 준비 중")을 표시하고, `url`이 있으면 `target="_blank" rel="sponsored nofollow noopener"`로 연다.
4. `platforms[].priority`·`feeRate`·`feeNote`·`program`과 `tieBreakRule`·`products[].memo`는 데이터 관리·글 작성용 내부 값이며 공개 페이지에는 렌더링하지 않는다(정렬이 필요할 때만 `priority` 오름차순 사용).

## 대가성 문구 규칙

- `disclosure`는 비울 수 없다. 페이지 상단·하단에 항상 노출된다.
- 글에 특정 플랫폼 제휴 링크를 걸면 그 플랫폼의 `disclosureByPlatform[platform]` 문구를 글 안에 표기한다.
- 링크를 추가하거나 가격을 바꾼 뒤에는 `python3 scripts/check_links.py`로 누락을 점검한다.
