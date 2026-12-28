#!/usr/bin/env python3
"""뚝뚝 수집기 앱 리스트 → shopping-compare 정적 데이터 변환기.

입력
  downloads/collector-sample/뚝뚝_앱리스트.json
    (기본 경로, --input 으로 다른 경로 지정 가능)

출력 (data/)
  meta.json    : madeAt, 업데이트 시각, 플랫폼별 상품 수·대가성 문구
  coupang.json : 쿠팡 상품 (id=key, 제휴 링크 partnerUrl 우선)
  olive.json   : 올리브영 상품
  toss.json    : 토스쇼핑 상품
  naver.json   : 네이버쇼핑 상품 (hidden: true 제외)

원칙
  - 원본의 중복·불필요 필드(vendorItemId, sourceLists, deal.tabs 등)는 버리고
    화면에 필요한 필드만 남겨 파일을 가볍게 유지한다.
  - 가격 기록(history)은 [[YYYY-MM-DD, price], ...] 날짜 오름차순, 최근 90일.
    기존 data/{platform}.json 의 history 가 있으면 날짜별로 합치고
    오늘 날짜의 price 를 자동으로 누적한다.
  - 값이 null/빈 문자열인 선택 필드는 출력하지 않는다(파일 용량 절감).
    단, 쿠팡 imageUrl 은 항상 null 로 남긴다(추후 images/ 매칭용 photoName 유지).
  - 이미지 URL 은 실제 HTTP 200·축소를 확인한 CDN 규칙으로 가볍게 바꿔 저장한다.
      · 올리브영: .../uploads/images/goods/10/... → .../uploads/images/goods/400/10/... (400×400)
      · 네이버쇼핑: shop-phinf.pstatic.net 원본 → ?type=f300 (300×300)
      · 토스쇼핑: image-optimize/width=720,quality=75/ → width=360,quality=70/

사용법
  python3 scripts/import_ddukdduk.py
  python3 scripts/import_ddukdduk.py --input /path/to/뚝뚝_앱리스트.json
  python3 scripts/import_ddukdduk.py --data-dir data
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INPUT = ROOT.parent / "downloads" / "collector-sample" / "뚝뚝_앱리스트.json"
DEFAULT_DATA_DIR = ROOT / "data"

KST = dt.timezone(dt.timedelta(hours=9))
HISTORY_DAYS = 90

# 탭 순서(공개 화면) — 쿠팡 → 올리브영 → 토스쇼핑 → 네이버쇼핑
PLATFORMS = [
    {
        "id": "coupang",
        "name": "쿠팡",
        "color": "#e5432f",
        "disclosure": "이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.",
    },
    {
        "id": "olive",
        "name": "올리브영",
        "color": "#7aa32a",
        "disclosure": "이 포스팅은 올리브영 쇼핑 큐레이터 활동의 일환으로, 구매 시 일정 금액의 수수료를 제공받습니다.",
    },
    {
        "id": "toss",
        "name": "토스쇼핑",
        "color": "#3182f6",
        "disclosure": "이 포스팅은 토스쇼핑 쉐어링크 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다.",
    },
    {
        "id": "naver",
        "name": "네이버쇼핑",
        "color": "#03c75a",
        "disclosure": "이 포스팅은 네이버 쇼핑커넥트 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다.",
    },
]


# ---------------------------------------------------------------------------
# 공통 도우미
# ---------------------------------------------------------------------------

def kst_date(value) -> str | None:
    """에포크 밀리초(또는 ISO 문자열)를 한국 날짜 YYYY-MM-DD 로 바꾼다."""
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        if len(text) >= 10 and text[4] == "-" and text[7] == "-":
            return text[:10]
        return None
    try:
        millis = float(value)
    except (TypeError, ValueError):
        return None
    # 13자리(ms) / 10자리(s) 모두 대응
    seconds = millis / 1000.0 if millis > 1e11 else millis
    return dt.datetime.fromtimestamp(seconds, KST).strftime("%Y-%m-%d")


def parse_day(day: str) -> dt.date | None:
    try:
        return dt.date.fromisoformat(day[:10])
    except (TypeError, ValueError):
        return None


def clean_str(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        return text if text else None
    return value


def set_if(obj: dict, key: str, value, *, keep_null: bool = False) -> None:
    """null/빈 값을 빼고 채운다(keep_null 이면 null 이어도 남김)."""
    if value is None and keep_null:
        obj[key] = None
        return
    if value is None:
        return
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        # 숫자가 아니면(NaN 등) 버린다
        if value != value:
            return
    obj[key] = value


def load_previous_history(data_dir: Path, platform: str) -> dict[str, list[list]]:
    """기존 data/{platform}.json 의 상품별 history 를 id → [[date, price], ...] 로 읽는다."""
    path = data_dir / f"{platform}.json"
    if not path.exists():
        return {}
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    items = old.get("products") if isinstance(old, dict) else old
    if not isinstance(items, list):
        return {}
    result: dict[str, list[list]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        pid = clean_str(item.get("id"))
        hist = item.get("history")
        if not pid or not isinstance(hist, list):
            continue
        points = []
        for point in hist:
            if isinstance(point, (list, tuple)) and len(point) >= 2:
                day, price = point[0], point[1]
            elif isinstance(point, dict):
                day, price = point.get("date"), point.get("price")
            else:
                continue
            if parse_day(str(day)) and isinstance(price, (int, float)) and price > 0:
                points.append([str(day)[:10], int(price)])
        if points:
            result[pid] = points
    return result


def merge_history(
    previous: list[list] | None,
    additions: list[tuple[str | None, int | None]],
    today: str,
) -> list[list]:
    """기존 기록 + 새 기록을 날짜별로 합쳐 최근 90일만 날짜 오름차순으로 돌려준다."""
    points: dict[str, int] = {}
    if previous:
        for day, price in previous:
            d = parse_day(str(day))
            if d is not None and isinstance(price, (int, float)) and price > 0:
                points[d.isoformat()] = int(price)
    for day, price in additions:
        d = parse_day(str(day)) if day else None
        if d is not None and isinstance(price, (int, float)) and price > 0:
            points[d.isoformat()] = int(price)

    ref = parse_day(today)
    if ref is None:
        ref = dt.date.today()
    cutoff = ref - dt.timedelta(days=HISTORY_DAYS - 1)
    kept = [
        [day, points[day]]
        for day in sorted(points)
        if cutoff <= parse_day(day) <= ref
    ]
    # 최대 90개(날짜 오름차순 기준 최근 것 유지)
    if len(kept) > HISTORY_DAYS:
        kept = kept[-HISTORY_DAYS:]
    return kept


def num_or_none(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)) and value == value:
        return value
    return None


def int_or_none(value):
    v = num_or_none(value)
    if v is None:
        return None
    return int(v) if float(v).is_integer() else v


# ---------------------------------------------------------------------------
# 이미지 URL 최적화 (실제 HTTP 200 + 작은 Content-Length 확인된 규칙만)
#   - 올리브영: /uploads/images/goods/{원본크기}/{a}/{b}/{c}/{파일}
#     → /uploads/images/goods/400/{원본크기}/{a}/{b}/{c}/{파일}  (400×400, 200 확인)
#   - 네이버:   shop-phinf.pstatic.net/...?type=f300  (300×300, 200 확인)
#   - 토스:     resources-fe.toss.im/image-optimize/width=360,quality=70/...  (360×360, 200 확인)
# ---------------------------------------------------------------------------

OLIVE_IMAGE_PREFIX = "https://image.oliveyoung.co.kr/uploads/images/goods/"
OLIVE_THUMB_SIZE = "400"
NAVER_IMAGE_HOST = "shop-phinf.pstatic.net"
NAVER_IMAGE_TYPE = "f300"
TOSS_IMAGE_MARKER = "resources-fe.toss.im/image-optimize/"
TOSS_IMAGE_PARAMS = "width=360,quality=70"
TOSS_IMAGE_RE = re.compile(r"(image-optimize/)width=\d+(?:,quality=\d+)?/")


def optimize_olive_image(url: str | None) -> str | None:
    """올리브영 상품 이미지를 400px 썸네일 경로로 바꾼다.

    이미 크기 경로(goods/400/..., goods/550/...)면 그대로 둔다.
    규칙에 맞지 않는 주소도 원본 그대로 둔다.
    """
    if not isinstance(url, str):
        return url
    u = url.strip()
    if not u.startswith(OLIVE_IMAGE_PREFIX):
        return u
    rest = u[len(OLIVE_IMAGE_PREFIX):]
    head = rest.split("/", 1)[0]
    if head.isdigit() and len(head) == 3:  # 이미 400·550 등 크기 경로
        return u
    return f"{OLIVE_IMAGE_PREFIX}{OLIVE_THUMB_SIZE}/{rest}"


def optimize_naver_image(url: str | None) -> str | None:
    """네이버쇼핑 이미지에 ?type=f300(300×300)을 붙인다(다른 쿼리는 유지)."""
    if not isinstance(url, str):
        return url
    u = url.strip()
    parts = urlsplit(u)
    if parts.netloc.lower() != NAVER_IMAGE_HOST:
        return u
    query = parse_qsl(parts.query, keep_blank_values=True)
    if any(k == "type" and v in ("f300", "f200") for k, v in query):
        return u
    query = [(k, v) for k, v in query if k != "type"]
    query.append(("type", NAVER_IMAGE_TYPE))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


def optimize_toss_image(url: str | None) -> str | None:
    """토스쇼핑 image-optimize 폭·화질을 카드용(360px, q70)으로 낮춘다."""
    if not isinstance(url, str):
        return url
    u = url.strip()
    if TOSS_IMAGE_MARKER not in u:
        return u
    return TOSS_IMAGE_RE.sub(rf"\g<1>{TOSS_IMAGE_PARAMS}/", u, count=1)


# ---------------------------------------------------------------------------
# 플랫폼별 변환
# ---------------------------------------------------------------------------

def convert_coupang(items: list[dict], prev: dict[str, list[list]], today: str) -> list[dict]:
    out = []
    ref = parse_day(today)
    cutoff = ref - dt.timedelta(days=HISTORY_DAYS - 1) if ref else None

    for src in items:
        pid = clean_str(src.get("key"))
        if not pid:
            continue
        product: dict = {"id": pid}
        set_if(product, "name", clean_str(src.get("name")))
        price = int_or_none(src.get("price"))
        set_if(product, "price", price)
        original = int_or_none(src.get("originalPrice"))
        # 정가가 판매가보다 클 때만 할인 정보로 의미가 있다
        if original is not None and price is not None and original > price:
            product["originalPrice"] = original
            pct = int_or_none(src.get("pct"))
            computed = round((1 - price / original) * 100)
            product["pct"] = pct if pct is not None and 0 < pct < 100 else computed
        set_if(product, "ship", clean_str(src.get("ship")))

        url = clean_str(src.get("partnerUrl")) or clean_str(src.get("coupangUrl"))
        set_if(product, "url", url)
        product["imageUrl"] = None  # 추후 images/{photoName} 매칭용
        set_if(product, "photoName", clean_str(src.get("photo")))
        set_if(product, "seenAt", clean_str(src.get("seenAt")))

        # 원본 history: [[date, price, originalPrice?], ...] → 최근 90일 [[date, price]]
        points: dict[str, int] = {}
        for point in src.get("history") or []:
            if not isinstance(point, (list, tuple)) or len(point) < 2:
                continue
            day = parse_day(str(point[0]))
            p = int_or_none(point[1])
            if day is None or p is None or p <= 0:
                continue
            if cutoff and not (cutoff <= day <= ref):
                continue
            points[day.isoformat()] = p
        # 기존 파일 기록이 있으면 합친다
        for day, price_old in prev.get(pid, []):
            d = parse_day(str(day))
            if d is not None and (cutoff is None or cutoff <= d <= ref):
                points.setdefault(d.isoformat(), int(price_old))
        # 오늘 날짜 기록이 없으면 현재 가격을 오늘 점으로 추가
        if price is not None and price > 0 and today not in points:
            points[today] = price
        product["history"] = [[d, points[d]] for d in sorted(points)][-HISTORY_DAYS:]
        out.append(product)
    return out


def convert_olive(items: list[dict], prev: dict[str, list[list]], today: str) -> list[dict]:
    out = []
    for src in items:
        pid = clean_str(src.get("id"))
        if not pid:
            continue
        product: dict = {"id": pid}
        set_if(product, "name", clean_str(src.get("name")))
        price = int_or_none(src.get("price"))
        set_if(product, "price", price)
        original = int_or_none(src.get("originalPrice"))
        if original is not None and price is not None and original > price:
            product["originalPrice"] = original
        cats = src.get("siteCategories") or []
        category = clean_str(src.get("category")) or (clean_str(cats[0]) if cats else None)
        set_if(product, "category", category)
        rating = num_or_none(src.get("rating"))
        reviews = int_or_none(src.get("reviews"))
        if rating is not None and rating > 0:
            product["rating"] = rating
        if reviews is not None and reviews > 0:
            product["reviews"] = reviews
        set_if(product, "url", clean_str(src.get("link")))
        set_if(product, "imageUrl", optimize_olive_image(clean_str(src.get("photo"))))

        day = kst_date(src.get("priceAt")) or today
        product["history"] = merge_history(prev.get(pid), [(day, price)], today)
        out.append(product)
    return out


def convert_toss(items: list[dict], prev: dict[str, list[list]], today: str) -> list[dict]:
    out = []
    for src in items:
        pid = clean_str(src.get("id"))
        if not pid:
            continue
        product: dict = {"id": pid}
        set_if(product, "name", clean_str(src.get("name")))
        price = int_or_none(src.get("price"))
        set_if(product, "price", price)
        set_if(product, "category", clean_str(src.get("category")))
        set_if(product, "rating", num_or_none(src.get("rating")))
        set_if(product, "reviews", int_or_none(src.get("reviews")))
        set_if(product, "url", clean_str(src.get("link")))
        set_if(product, "imageUrl", optimize_toss_image(clean_str(src.get("photo"))))
        set_if(product, "priceFrom", clean_str(src.get("priceFrom")))

        day = kst_date(src.get("priceAt")) or today
        product["history"] = merge_history(prev.get(pid), [(day, price)], today)
        out.append(product)
    return out


def convert_naver(items: list[dict], prev: dict[str, list[list]], today: str) -> list[dict]:
    out = []
    for src in items:
        if src.get("hidden"):
            continue
        pid = clean_str(src.get("id"))
        if not pid:
            continue
        product: dict = {"id": pid}
        set_if(product, "name", clean_str(src.get("name")))
        price = int_or_none(src.get("price"))
        set_if(product, "price", price)
        set_if(product, "prevPrice", int_or_none(src.get("prevPrice")))
        cats = src.get("siteCategories") or []
        category = clean_str(src.get("category")) or (clean_str(cats[0]) if cats else None)
        set_if(product, "category", category)
        set_if(product, "rating", num_or_none(src.get("rating")))
        set_if(product, "reviews", int_or_none(src.get("reviews")))
        set_if(product, "url", clean_str(src.get("link")))
        set_if(product, "imageUrl", optimize_naver_image(clean_str(src.get("photo"))))

        additions: list[tuple[str | None, int | None]] = []
        prev_price = int_or_none(src.get("prevPrice"))
        prev_day = kst_date(src.get("prevPriceAt"))
        if prev_price is not None and prev_price > 0 and prev_day:
            additions.append((prev_day, prev_price))
        day = kst_date(src.get("priceAt")) or today
        additions.append((day, price))
        product["history"] = merge_history(prev.get(pid), additions, today)
        out.append(product)
    return out


# ---------------------------------------------------------------------------
# 메인
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="뚝뚝 앱리스트 → shopping-compare 데이터 변환")
    parser.add_argument("--input", "-i", type=Path, default=DEFAULT_INPUT,
                        help=f"입력 JSON 경로 (기본: {DEFAULT_INPUT})")
    parser.add_argument("--data-dir", "-d", type=Path, default=DEFAULT_DATA_DIR,
                        help=f"출력 폴더 (기본: {DEFAULT_DATA_DIR})")
    parser.add_argument("--date", default=None,
                        help="기준일 YYYY-MM-DD (기본: 입력 파일 madeAt 날짜)")
    args = parser.parse_args()

    input_path: Path = args.input
    if not input_path.exists():
        print(f"[오류] 입력 파일이 없습니다: {input_path}", file=sys.stderr)
        return 1

    raw = json.loads(input_path.read_text(encoding="utf-8"))
    shops = raw.get("shops") or {}
    made_at = clean_str(raw.get("madeAt")) or ""
    today = args.date or (kst_date(made_at) if made_at else None) or dt.datetime.now(KST).strftime("%Y-%m-%d")
    generated_at = dt.datetime.now(KST).isoformat(timespec="seconds")

    data_dir: Path = args.data_dir
    data_dir.mkdir(parents=True, exist_ok=True)

    converters = {
        "coupang": convert_coupang,
        "olive": convert_olive,
        "toss": convert_toss,
        "naver": convert_naver,
    }

    results: dict[str, list[dict]] = {}
    for platform in PLATFORMS:
        pid = platform["id"]
        src_items = shops.get(pid) or []
        prev = load_previous_history(data_dir, pid)
        results[pid] = converters[pid](src_items, prev, today)

    # 상품 파일 쓰기 (압축 JSON: 공백 없음, 한글 그대로)
    platform_meta = []
    counts = {}
    for platform in PLATFORMS:
        pid = platform["id"]
        products = results[pid]
        counts[pid] = len(products)
        out_path = data_dir / f"{pid}.json"
        payload = {
            "platform": pid,
            "updatedAt": today,
            "count": len(products),
            "products": products,
        }
        out_path.write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        platform_meta.append({
            "id": pid,
            "name": platform["name"],
            "file": f"{pid}.json",
            "color": platform["color"],
            "count": len(products),
            "disclosure": platform["disclosure"],
        })

    total = sum(counts.values())
    # 원본과 기대 건수 비교 메모
    raw_counts = raw.get("counts") or {}
    expected = {
        "coupang": raw_counts.get("coupang"),
        "olive": raw_counts.get("olive"),
        "toss": raw_counts.get("toss"),
        "naver": (raw_counts.get("naver") - sum(1 for x in (shops.get("naver") or []) if x.get("hidden"))
                  if isinstance(raw_counts.get("naver"), int) else None),
    }

    meta = {
        "version": 2,
        "madeAt": made_at,
        "updatedAt": today,
        "generatedAt": generated_at,
        "source": input_path.name,
        "total": total,
        "counts": counts,
        "platforms": platform_meta,
    }
    meta_path = data_dir / "meta.json"
    meta_path.write_text(
        json.dumps(meta, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print(f"입력: {input_path}")
    print(f"기준일: {today} · madeAt: {made_at or '-'}")
    print("-" * 58)
    print(f"{'platform':10s} {'count':>7s} {'expected':>9s} {'size':>10s}")
    for platform in PLATFORMS:
        pid = platform["id"]
        path = data_dir / f"{pid}.json"
        size_kb = path.stat().st_size / 1024
        exp = expected.get(pid)
        flag = ""
        if exp is not None and exp != counts[pid]:
            flag = f"  <- 원본 {exp}건과 다름"
        print(f"{pid:10s} {counts[pid]:7d} {str(exp if exp is not None else '-'):>9s} {size_kb:8.1f} KB{flag}")
    print("-" * 58)
    print(f"{'meta':10s} {'-':>7s} {'-':>9s} {meta_path.stat().st_size / 1024:8.1f} KB")
    print(f"total: {total}개 상품")

    # 데이터 품질 경고
    warnings: list[str] = []
    for platform in PLATFORMS:
        for product in results[platform["id"]]:
            price = product.get("price")
            if not isinstance(price, (int, float)) or price <= 0:
                warnings.append(f"[가격 없음/이상] {platform['id']} {product['id']} {product.get('name', '')[:30]}")
            elif price <= 100:
                warnings.append(f"[가격 100원 이하] {platform['id']} {product['id']} {price}원 · {product.get('name', '')[:40]}")
            hist = product.get("history") or []
            if any(hist[i][0] >= hist[i + 1][0] for i in range(len(hist) - 1)):
                warnings.append(f"[history 정렬 오류] {platform['id']} {product['id']}")
            if len(hist) > HISTORY_DAYS:
                warnings.append(f"[history 90일 초과] {platform['id']} {product['id']} {len(hist)}점")
    if warnings:
        print("-" * 58)
        print(f"주의 {len(warnings)}건:")
        for line in warnings[:30]:
            print("  " + line)
        if len(warnings) > 30:
            print(f"  ... 외 {len(warnings) - 30}건")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
