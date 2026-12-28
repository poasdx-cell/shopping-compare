# 4사 최저가 비교 · shopping-compare

올리브영 · 토스쇼핑 · 네이버쇼핑 · 쿠팡 **4대 쇼핑 제휴 플랫폼의 최저가를 한 눈에 비교**하는 정적 웹페이지이자 수익화 작업실입니다.
가격 데이터는 `data/products.json` 한 곳에서 관리하고, 페이지·점검 스크립트·비교 글이 모두 이 파일을 기준으로 움직입니다.

- 라이브 페이지: <https://poasdx-cell.github.io/shopping-compare/>
- 저장소: <https://github.com/poasdx-cell/shopping-compare>

> **순수 정적 HTML 구조**입니다. 빌드 과정이 없어 GitHub Pages는 물론 **Cloudflare Pages / Netlify로도 바로 옮길 수 있는 순수 정적 HTML 구조**입니다.

---

## 1. 누가 무엇을 하나 (역할 분담)

| 담당 | 역할 | 산출물 |
| --- | --- | --- |
| **피클** (Pickle) | 가격·할인·적립 데이터 수집과 정리 | `data/products.json`의 `price`·`shipping`·`url`·`checkedAt` 갱신, `posts/` 초안 |
| **클로드** (Claude) | 글·카피·제목·카드뉴스 문구 | `posts/`의 스레드·블로그 문안 다듬기, 대가성 문구 누락 확인 |
| **코덱스** (Codex) | 웹페이지·자동화 스크립트 | `index.html`·`assets/` 개선, `scripts/` 점검 자동화 |

진행 순서: **피클(가격 데이터) → 클로드(글·카피) → 코덱스(웹페이지·자동화) → 대가성 문구·발행상태 체크 후 발행**

---

## 2. 폴더 구조

```
shopping-compare/
├─ README.md                         # 이 문서
├─ index.html                        # 4사 최저가 비교 랜딩 (data/products.json을 fetch로 렌더링)
├─ assets/
│  ├─ css/style.css                  # 화이트/민트톤 모바일 친화 스타일
│  └─ js/app.js                      # 비교표 렌더링·정렬·검색/카테고리 필터
├─ data/
│  ├─ products.json                  # 상품·플랫폼·수수료율·제휴 링크 (단일 데이터 원본)
│  └─ schema.md                      # 필드 정의와 정렬·대가성 문구 규칙
├─ posts/
│  └─ 2026-12-28-drg-red-blemish-70.md   # 닥터지 레드 블레미쉬 4사 비교 초안 (스레드·블로그)
├─ templates/
│  ├─ thread-template.md             # 스레드·X 양식 (대가성 문구 자동 포함)
│  └─ blog-template.md               # 블로그 양식 (대가성 문구 자동 포함)
├─ scripts/
│  └─ check_links.py                 # 빈 가격·빈 제휴 링크·대가성 문구 누락 점검
└─ .gitignore
```

---

## 3. 로컬에서 보기

`fetch`로 JSON을 읽으므로 `file://`로 열지 말고, 간단한 정적 서버로 실행합니다.

```bash
cd shopping-compare
python3 -m http.server 8000
# 브라우저에서 http://localhost:8000 접속
```

### 데이터 점검 스크립트

```bash
python3 scripts/check_links.py
```

- **오류(종료 코드 1)**: 대가성 문구(`disclosure`·`disclosureByPlatform`) 누락, 잘못된 플랫폼 id, 숫자가 아닌 가격, `url` 형식 오류 등 → 반드시 고쳐야 함
- **경고(종료 코드 0)**: `price: null`(가격 미확인), `url: null`(제휴 링크 미발급) → 남은 작업 목록으로 출력

---

## 4. 배포

### GitHub Pages (현재 설정)

- `main` 브랜치 / 루트(`/`)를 그대로 서빙합니다. 빌드 없음.
- 저장소 Settings → Pages → Source: `Deploy from a branch` → `main` / `/ (root)`.
- API로 켜기:

```bash
gh api -X POST repos/poasdx-cell/shopping-compare/pages \
  -f 'source[branch]=main' -f 'source[path]=/'
```

- 반영 후 <https://poasdx-cell.github.io/shopping-compare/> 에서 확인합니다(푸시 후 1~2분 걸릴 수 있음).

### 다른 정적 호스팅으로 옮기기

빌드·프레임워크 의존성이 없어 폴더를 그대로 올리면 됩니다.

- **Cloudflare Pages**: 저장소 연결 → Framework preset `None` → Build command 비움 → Output directory `/`
- **Netlify**: 저장소 연결 → Build command 비움 → Publish directory `.`

> 참고: GitHub Pages 약관은 상업적 거래 촉진만을 주 목적으로 하는 무료 호스팅을 금지할 수 있어, 제휴 수익형 페이지는 정책을 확인하고 문제가 되면 Cloudflare Pages / Netlify로 옮기는 편이 안전합니다.

---

## 5. 데이터 갱신 방법

1. `data/products.json`을 엽니다. 필드 정의는 [`data/schema.md`](data/schema.md).
2. 상품별 `offers`에서 해당 플랫폼의 `price`(원, 정수)·`shipping`·`note`·`checkedAt`·`source`를 갱신합니다.
3. 제휴 링크를 발급받으면 `url`에 넣습니다. **`url`이 `null`인 동안 페이지에는 "제휴 링크 준비 중" 비활성 버튼이 보입니다.**
4. `updatedAt`(파일 전체 갱신일)과 상품 `checkedAt`을 오늘 날짜로 바꿉니다.
5. `python3 scripts/check_links.py`로 점검 → 커밋·푸시.

### 비교·정렬 규칙 (화면과 동일)

- `price`가 숫자인 플랫폼만 최저가 후보. 오름차순 정렬.
- **가격이 같으면 고수수료 우선: 올리브영 → 토스쇼핑 → 네이버쇼핑 → 쿠팡** (`platforms[].priority` 1~4).
- `price: null`인 플랫폼은 표 아래에 "확인 중"으로 표시하고 최저가 순위에서 제외.

### 2026년 기준 수수료율

| 플랫폼 | 프로그램 | 수수료율 | 메모 |
| --- | --- | --- | --- |
| 올리브영 | 쇼핑 큐레이터 | 직접 7% / 간접 3% | 클릭 후 24시간 내 구매 인정 · 첫 정산 5,000원, 이후 10,000원 |
| 토스쇼핑 | 쉐어링크 | 최대 5% | 클릭 후 24시간 내 다른 상품·복수 주문도 인정 |
| 네이버쇼핑 | 쇼핑커넥트 | 판매자별 상이 | 스마트스토어 340만+ 상품 |
| 쿠팡 | 쿠팡파트너스 | 기본 3% | 최소 출금 10,000원 |

수수료율·정산 기준은 바뀔 수 있으니 발행·정산 시점에 각 채널 공식 안내를 재확인하세요.

---

## 6. 대가성 문구 (필수)

공정거래위원회 표시광고법(경제적 이해관계 표시)에 따라 **모든 페이지와 글에 제휴 대가성 문구를 명확히 표기**합니다.

- 사이트: `index.html` 상단·하단 배너에 상시 노출(문구는 `data/products.json`의 `disclosure`와 동일하게 유지).
- 글: 링크를 거는 채널의 문구를 글 안에 표기합니다. `products.json`의 `disclosureByPlatform` 참고.

| 플랫폼 | 필수 문구 |
| --- | --- |
| 올리브영 | 이 포스팅은 올리브영 쇼핑 큐레이터 활동의 일환으로, 구매 시 일정 금액의 수수료를 제공받습니다. |
| 토스쇼핑 | 이 포스팅은 토스쇼핑 쉐어링크 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다. |
| 네이버쇼핑 | 이 포스팅은 네이버 쇼핑커넥트 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다. |
| 쿠팡 | 이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다. |

- 토스쇼핑은 대가성 문구 미표기 시 지급 보류 또는 계약 해지 가능성이 있습니다.
- 새 글은 [`templates/thread-template.md`](templates/thread-template.md), [`templates/blog-template.md`](templates/blog-template.md)에서 시작하면 문구가 빠지지 않습니다.
- 사이트 문구 자체도 `scripts/check_links.py`가 누락 여부를 점검합니다.

---

## 7. 지금 남은 작업

- [ ] 올리브영·토스쇼핑·네이버쇼핑의 당일가·배송 조건 확인 → `data/products.json`의 `price`·`shipping` 채우기
- [ ] 각 플랫폼 제휴 링크 발급 → `offers[].url`에 입력 (지금은 전부 `null`, 화면에 "제휴 링크 준비 중")
- [ ] 쿠팡 링크에는 쿠팡파트너스 대가성 문구, 올리브영 링크에는 쇼핑 큐레이터 문구를 글에 맞춰 표기
- [ ] 가격·재고는 실시간 변동 → 확인일(`checkedAt`) 갱신 후 재배포

---

## 8. 주의

- 가격·재고·쿠폰은 실시간으로 바뀝니다. 발행 전 날짜와 출처를 표기하고 결제 직전 최종 금액을 확인하세요.
- 기존 `poasdx-cell/poasdx-cell.github.io`(업로드연구소) 저장소는 이 프로젝트와 별개입니다.
