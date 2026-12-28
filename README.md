# 뚝뚝 쇼핑 · 플랫폼별 상품·가격 모아보기

쿠팡 · 올리브영 · 토스쇼핑 · 네이버쇼핑 **4개 플랫폼의 상품과 가격을 플랫폼별 탭으로 나누어 보여 주는 정적 웹페이지**입니다.
사용자의 실제 수집기 데이터(`뚝뚝_앱리스트.json`, 4,013개 상품)를 변환기(`scripts/import_ddukdduk.py`)로 다듬어 플랫폼별 JSON으로 배포합니다.

> **공개 화면 원칙**: 한 화면에는 선택한 플랫폼 하나의 상품·가격만 표시합니다. 타 플랫폼과의 가격 비교·순위·`최저가` 표현과 수수료율은 공개 화면에 노출하지 않습니다. 각 탭 상단·페이지 상단·하단의 대가성 문구는 선택한 플랫폼의 전용 문구만 단독 표시합니다.

- 라이브 페이지: <https://poasdx-cell.github.io/shopping-compare/>
- 저장소: <https://github.com/poasdx-cell/shopping-compare>

순수 정적 HTML 구조라 빌드 과정이 없고, GitHub Pages는 물론 Cloudflare Pages / Netlify로도 그대로 옮길 수 있습니다.

---

## 1. 역할 분담 — 피클 × 코덱스

| 담당 | 역할 | 산출물 |
| --- | --- | --- |
| **피클** (Pickle) | 수집기 데이터 확인·정리, 가격·할인·적립 데이터 관리, 글·카피 문안 초안 | `downloads/collector-sample/뚝뚝_앱리스트.json` 확인, `data/{platform}.json` 검증, `posts/` 초안 |
| **코덱스** (Codex) | 웹페이지·변환 스크립트·자동화 | `scripts/import_ddukdduk.py`, `index.html`, `assets/`, `scripts/check_links.py` 개선 |

진행 순서: **피클(데이터 확인·문안) → 코덱스(데이터 변환·웹페이지·자동화) → 대가성 문구·발행상태 체크 후 발행**

---

## 2. 데이터 흐름

```
downloads/collector-sample/뚝뚝_앱리스트.json   (수집기 원본, 4,013개)
          │  python3 scripts/import_ddukdduk.py
          ▼
data/meta.json            플랫폼 목록·상품 수·대가성 문구·갱신 시각
data/coupang.json         쿠팡   418개 (제휴 링크 partnerUrl 우선, 3개월 history)
data/olive.json           올리브영 1,404개
data/toss.json            토스쇼핑 251개
data/naver.json           네이버쇼핑 1,936개 (hidden: true 4건 제외)
          │  index.html + assets/js/app.js (활성 탭 JSON만 lazy-load)
          ▼
https://poasdx-cell.github.io/shopping-compare/
```

변환기는 원본의 중복·불필요한 필드(`vendorItemId`, `sourceLists`, `deal.tabs`, `toss12`, `popular` 등)를 버리고 화면에 필요한 필드만 남겨 파일을 가볍게 유지합니다.

---

## 3. 폴더 구조

```
shopping-compare/
├─ README.md                         # 이 문서
├─ index.html                        # 4개 플랫폼 탭 · 검색/정렬/카테고리 · 가격 추이 모달
├─ .nojekyll                         # GitHub Pages 정적 파일 그대로 서빙
├─ assets/
│  ├─ css/styles.css                 # 플랫폼 브랜드 컬러·카드·모달 스타일
│  └─ js/app.js                      # 탭·lazy-load·검색/필터/정렬/더보기·3개월 그래프
├─ data/
│  ├─ meta.json                      # madeAt, 업데이트 시각, 플랫폼별 상품 수·대가성 문구
│  ├─ coupang.json                   # 쿠팡 상품 (418)
│  ├─ olive.json                     # 올리브영 상품 (1,404)
│  ├─ toss.json                      # 토스쇼핑 상품 (251)
│  ├─ naver.json                     # 네이버쇼핑 상품 (1,936)
│  └─ schema.md                      # 필드 정의와 표시 규칙
├─ posts/
│  └─ 2026-12-28-drg-red-blemish-70.md   # 닥터지 레드 블레미쉬 비교 글 초안 (스레드·블로그)
├─ templates/
│  ├─ thread-template.md             # 스레드·X 양식 (대가성 문구 자동 포함)
│  └─ blog-template.md               # 블로그 양식 (대가성 문구 자동 포함)
├─ scripts/
│  ├─ import_ddukdduk.py             # 뚝뚝_앱리스트.json → data/*.json 변환기
│  └─ check_links.py                 # 데이터·대가성 문구·공개 화면 점검
└─ .gitignore
```

---

## 4. 로컬에서 보기

`fetch`로 JSON을 읽으므로 `file://`로 열지 말고, 간단한 정적 서버로 실행합니다.

```bash
cd shopping-compare
python3 -m http.server 8000
# 브라우저에서 http://localhost:8000 접속
```

### 데이터 변환 (뚝뚝_앱리스트.json → data/*.json)

```bash
python3 scripts/import_ddukdduk.py
# 다른 파일을 쓸 때
python3 scripts/import_ddukdduk.py --input /path/to/뚝뚝_앱리스트.json
# 기준일 고정(기본은 입력 파일 madeAt 날짜)
python3 scripts/import_ddukdduk.py --date 2026-12-28
```

- 기본 입력 경로: `downloads/collector-sample/뚝뚝_앱리스트.json` (저장소 기준 `../downloads/collector-sample/`)
- `data/olive.json`·`toss.json`·`naver.json`은 기존 파일의 `history`를 날짜별로 유지하고, 오늘 날짜의 `price`를 자동으로 누적합니다(최근 90일, 날짜 오름차순).
- `data/naver.json`은 `hidden: true` 상품(4건)을 제외합니다.
- 실행 후 플랫폼별 상품 수·파일 크기·주의 항목(예: 가격 100원 이하)을 출력합니다.

### 데이터 점검 스크립트

```bash
python3 scripts/check_links.py          # 오류가 있으면 종료 코드 1
python3 scripts/check_links.py --strict # 경고까지 오류로 처리
```

- **오류**: `meta.json`/플랫폼 JSON 누락·건수 불일치, 이상한 가격·링크·history, 대가성 문구 누락, 공개 화면에 수수료율·비교 표현 잔존 등 → 반드시 수정
- **경고**: 가격 100원 이하 상품, history 1일차뿐인 상품, 이미지 없는 상품 → 참고용

---

## 5. 배포

### GitHub Pages (현재 설정)

- `main` 브랜치 / 루트(`/`)를 그대로 서빙합니다. 빌드 없음.
- 저장소 Settings → Pages → Source: `Deploy from a branch` → `main` / `/ (root)`.
- 푸시 후 GitHub Actions `pages build and deployment`가 실행되며 1~2분 내 반영됩니다.
- 반영 확인: <https://poasdx-cell.github.io/shopping-compare/>

### 다른 정적 호스팅으로 옮기기

빌드·프레임워크 의존성이 없어 폴더를 그대로 올리면 됩니다.

- **Cloudflare Pages**: 저장소 연결 → Framework preset `None` → Build command 비움 → Output directory `/`
- **Netlify**: 저장소 연결 → Build command 비움 → Publish directory `.`

> 참고: GitHub Pages 약관은 상업적 거래 촉진만을 주 목적으로 하는 무료 호스팅을 금지할 수 있어, 제휴 수익형 페이지는 정책을 확인하고 문제가 되면 Cloudflare Pages / Netlify로 옮기는 편이 안전합니다.

---

## 6. 갱신 방법

1. 새 수집기 파일을 `downloads/collector-sample/뚝뚝_앱리스트.json`에 둡니다.
2. `python3 scripts/import_ddukdduk.py` 실행 → `data/meta.json`과 플랫폼 JSON 4개가 갱신됩니다. (기존 history는 자동 누적)
3. `python3 scripts/check_links.py`로 점검합니다.
4. `git add` → `git commit` → `git push origin main`.
5. Pages 배포 완료 후 라이브 URL에서 탭·검색·그래프를 확인합니다.

### 공개 화면 표시 규칙

- 공개 화면은 플랫폼 탭(`쿠팡` · `올리브영` · `토스쇼핑` · `네이버쇼핑`, 기본 탭 `쿠팡`)으로 나뉘며, 선택한 플랫폼의 상품만 표시합니다.
- 활성 탭의 JSON만 불러옵니다(lazy-load). 탭을 바꾸면 해당 플랫폼 JSON을 그때 불러옵니다.
- 검색 · 카테고리 필터 · 정렬(기본/낮은 가격순/높은 할인율순/리뷰 많은순) · 더보기(24개씩)를 지원합니다.
- 카드에는 인라인 스파크라인 없이 사진 · 제목 · 가격(정가/할인) · 평점/리뷰 · 작은 `연결하기` 버튼만 둡니다. 사진·제목·`연결하기`를 누르면 모달이 열리고, `history`가 2점 이상이면 최근 3개월 꺾은선 그래프(최고가·최저가·현재가·날짜), 1점이면 현재가 단일 포인트 그래프를 보여 줍니다. 모달 하단의 큰 CTA(`쿠팡에서 보기` 등) 버튼이 해당 상품의 제휴 링크(`url`)를 새 창(`sponsored nofollow noopener`)으로 엽니다.
- 이미지 주소는 변환기가 가벼운 썸네일로 바꿔 저장합니다 — 올리브영 `goods/400/...`(400×400), 네이버 `?type=f300`(300×300), 토스 `image-optimize/width=360,quality=70/`(360×360). 첫 화면 24개 중 상단 6개는 `loading="eager" fetchpriority="high"`, 나머지는 `loading="lazy"`입니다.
- 수수료율·플랫폼 간 순위는 데이터에도 공개 화면에도 넣지 않습니다 (내부 정산 확인용 표는 아래 참고).

### 2026년 기준 수수료율 (내부 관리용 · 공개 화면 미노출)

| 플랫폼 | 프로그램 | 수수료율 | 메모 |
| --- | --- | --- | --- |
| 올리브영 | 쇼핑 큐레이터 | 직접 7% / 간접 3% | 클릭 후 24시간 내 구매 인정 · 첫 정산 5,000원, 이후 10,000원 |
| 토스쇼핑 | 쉐어링크 | 최대 5% | 클릭 후 24시간 내 다른 상품·복수 주문도 인정 |
| 네이버쇼핑 | 쇼핑커넥트 | 판매자별 상이 | 스마트스토어 340만+ 상품 |
| 쿠팡 | 쿠팡파트너스 | 기본 3% | 최소 출금 10,000원 |

수수료율·정산 기준은 바뀔 수 있으니 발행·정산 시점에 각 채널 공식 안내를 재확인하세요.

---

## 7. 대가성 문구 (필수)

공정거래위원회 표시광고법(경제적 이해관계 표시)에 따라 **모든 페이지와 글에 제휴 대가성 문구를 명확히 표기**합니다.

- 사이트: `data/meta.json`의 `platforms[].disclosure`를 `index.html` 상단·탭 상단·하단 배너에 상시 단독 노출(정적 HTML 기본값은 기본 탭 쿠팡 문구).
- 글: 링크를 거는 채널의 문구를 글 안에 표기합니다.

| 플랫폼 | 필수 문구 |
| --- | --- |
| 쿠팡 | 이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다. |
| 올리브영 | 이 포스팅은 올리브영 쇼핑 큐레이터 활동의 일환으로, 구매 시 일정 금액의 수수료를 제공받습니다. |
| 토스쇼핑 | 이 포스팅은 토스쇼핑 쉐어링크 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다. |
| 네이버쇼핑 | 이 포스팅은 네이버 쇼핑커넥트 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다. |

- 토스쇼핑은 대가성 문구 미표기 시 지급 보류 또는 계약 해지 가능성이 있습니다.
- 새 글은 [`templates/thread-template.md`](templates/thread-template.md), [`templates/blog-template.md`](templates/blog-template.md)에서 시작하면 문구가 빠지지 않습니다.
- 사이트 문구 자체도 `scripts/check_links.py`가 누락 여부를 점검합니다.

---

## 8. 주의

- 가격·재고·쿠폰은 실시간으로 바뀝니다. 발행 전 날짜와 출처를 표기하고 결제 직전 최종 금액을 확인하세요.
- 네이버쇼핑 데이터에는 `price: 10`원으로 수집된 상품 1건(히엘페이 유선 카드단말기)이 있습니다. 변환기는 이 값을 그대로 보존하며, 화면에는 10원으로 표시됩니다.
- 기존 `poasdx-cell/poasdx-cell.github.io`(업로드연구소) 저장소는 이 프로젝트와 별개이며 건드리지 않습니다.
