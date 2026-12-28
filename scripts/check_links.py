#!/usr/bin/env python3
"""뚝뚝 쇼핑 데이터·대가성 문구 점검 스크립트.

점검 항목
  1) data/meta.json 구조와 플랫폼 4개(coupang·olive·toss·naver) 및 counts 일치
  2) data/{platform}.json 상품 구조 (id·name·price·url·history 등)
  3) 가격·링크·history 이상값 → 오류
  4) 가격이 100원 이하인 상품, history 가 1점뿐인 상품, 이미지 없는 상품 → 경고
  5) 대가성 문구 누락 (meta.platforms[].disclosure, index.html, templates/) → 오류
  6) 공개 화면(index.html·assets/js/app.js)에 수수료율·플랫폼 간 비교 표현이 남아 있는지 → 오류

사용법: python3 scripts/check_links.py [--json] [--strict]
  --json   : 결과를 JSON으로 출력
  --strict : 경고도 오류로 처리(발행 전 최종 점검용)

종료 코드: 오류가 하나라도 있으면 1, 경고만 있으면 0.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
META_PATH = DATA_DIR / "meta.json"
INDEX_PATH = ROOT / "index.html"
APP_JS_PATH = ROOT / "assets" / "js" / "app.js"
TEMPLATES_DIR = ROOT / "templates"

PLATFORMS = ["coupang", "olive", "toss", "naver"]
DISCLOSURE_HINT = "수수료를 제공받습니다"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
URL_RE = re.compile(r"^https?://", re.IGNORECASE)

# 공개 화면에 노출하면 안 되는 내부·비교 표현
BANNED_PUBLIC_PATTERNS = [
    (r"수수료율", "수수료율 표현"),
    (r"feeRate|feeNote|disclosureByPlatform|tieBreakRule", "내부 관리 필드 이름"),
    (r"4사\s*비교|최저가\s*비교|플랫폼\s*간\s*비교", "플랫폼 간 비교 표현"),
    (r"(?:직접\s*)?7\s*%\s*/\s*(?:간접\s*)?3\s*%", "올리브영 수수료율"),
    (r"최대\s*5\s*%|기본\s*3\s*%", "플랫폼 수수료율"),
]
BANNED_DATA_FIELDS = {"feeRate", "feeNote", "priority", "tieBreakRule", "program", "vendorItemId", "sourceLists", "deal", "toss12"}


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def check_meta(errors: list[str], warnings: list[str]):
    if not META_PATH.exists():
        errors.append(f"data/meta.json 이 없습니다: {META_PATH}")
        return None
    try:
        meta = load_json(META_PATH)
    except json.JSONDecodeError as exc:
        errors.append(f"data/meta.json JSON 오류: {exc}")
        return None

    for key in ("madeAt", "updatedAt", "counts", "total", "platforms"):
        if key not in meta:
            errors.append(f"data/meta.json 에 '{key}' 필드가 없습니다.")
    if not isinstance(meta.get("platforms"), list):
        errors.append("data/meta.json platforms 가 배열이 아닙니다.")
        return meta

    ids = [p.get("id") for p in meta["platforms"] if isinstance(p, dict)]
    for pid in PLATFORMS:
        if pid not in ids:
            errors.append(f"data/meta.json platforms 에 '{pid}' 가 없습니다.")
    for p in meta["platforms"]:
        if not isinstance(p, dict):
            continue
        pid = p.get("id")
        if p.get("file") != f"{pid}.json":
            errors.append(f"meta.platforms[{pid}].file 이 '{pid}.json' 이 아닙니다: {p.get('file')}")
        disc = p.get("disclosure") or ""
        if DISCLOSURE_HINT not in disc:
            errors.append(f"meta.platforms[{pid}].disclosure 대가성 문구가 없습니다.")
        if not isinstance(p.get("count"), int):
            errors.append(f"meta.platforms[{pid}].count 가 숫자가 아닙니다.")

    total = meta.get("total")
    if isinstance(total, int) and isinstance(meta.get("counts"), dict):
        if sum(meta["counts"].values()) != total:
            errors.append(f"meta.total({total}) 과 counts 합계({sum(meta['counts'].values())})가 다릅니다.")

    made_at = str(meta.get("madeAt") or "")
    if made_at and not re.match(r"^\d{4}-\d{2}-\d{2}T", made_at):
        errors.append(f"meta.madeAt 형식이 ISO 8601 이 아닙니다: {made_at}")
    return meta


def check_platform_file(pid: str, meta: dict | None, errors: list[str], warnings: list[str]):
    path = DATA_DIR / f"{pid}.json"
    if not path.exists():
        errors.append(f"data/{pid}.json 이 없습니다.")
        return
    try:
        payload = load_json(path)
    except json.JSONDecodeError as exc:
        errors.append(f"data/{pid}.json JSON 오류: {exc}")
        return

    products = payload.get("products") if isinstance(payload, dict) else payload
    if not isinstance(products, list):
        errors.append(f"data/{pid}.json 에 products 배열이 없습니다.")
        return

    meta_count = None
    if meta and isinstance(meta.get("platforms"), list):
        for p in meta["platforms"]:
            if isinstance(p, dict) and p.get("id") == pid:
                meta_count = p.get("count")
    if isinstance(meta_count, int) and meta_count != len(products):
        errors.append(f"data/{pid}.json 상품 수({len(products)})가 meta.count({meta_count})와 다릅니다.")
    if meta and isinstance(meta.get("counts"), dict) and meta["counts"].get(pid) != len(products):
        errors.append(f"data/{pid}.json 상품 수({len(products)})가 meta.counts.{pid}({meta['counts'].get(pid)})와 다릅니다.")

    seen_ids = set()
    single_history = 0
    no_image = 0
    low_price = 0
    for idx, product in enumerate(products):
        if not isinstance(product, dict):
            errors.append(f"{pid}[{idx}]: 상품이 객체가 아닙니다.")
            continue
        pid_val = product.get("id")
        label = f"{pid}[{idx}] {pid_val}"
        if not pid_val or not isinstance(pid_val, str):
            errors.append(f"{label}: id 가 없습니다.")
        elif pid_val in seen_ids:
            errors.append(f"{label}: 중복 id")
        else:
            seen_ids.add(pid_val)

        if not product.get("name"):
            errors.append(f"{label}: name 이 없습니다.")

        price = product.get("price")
        if not isinstance(price, (int, float)) or isinstance(price, bool) or price <= 0:
            errors.append(f"{label}: price 가 양수가 아닙니다: {price!r}")
        elif price <= 100:
            low_price += 1
            warnings.append(f"{label}: 가격이 {price}원으로 비정상적으로 낮습니다 · {str(product.get('name', ''))[:30]}")

        orig = product.get("originalPrice")
        if orig is not None:
            if not isinstance(orig, (int, float)) or orig <= 0:
                errors.append(f"{label}: originalPrice 가 잘못됐습니다: {orig!r}")
            elif isinstance(price, (int, float)) and orig <= price:
                warnings.append(f"{label}: originalPrice({orig}) <= price({price})")

        url = product.get("url")
        if not isinstance(url, str) or not URL_RE.match(url):
            errors.append(f"{label}: url 이 http(s) 주소가 아닙니다: {url!r}")

        image = product.get("imageUrl")
        if image is None:
            no_image += 1
        elif not isinstance(image, str) or not URL_RE.match(image):
            errors.append(f"{label}: imageUrl 이 http(s) 주소가 아닙니다: {image!r}")

        for key in BANNED_DATA_FIELDS:
            if key in product:
                errors.append(f"{label}: 공개 데이터에 불필요한 필드 '{key}' 가 있습니다.")

        hist = product.get("history")
        if not isinstance(hist, list) or not hist:
            errors.append(f"{label}: history 배열이 없습니다.")
        else:
            if len(hist) > 90:
                errors.append(f"{label}: history 가 90개를 넘습니다({len(hist)})")
            if len(hist) == 1:
                single_history += 1
            prev_day = ""
            for h in hist:
                if not (isinstance(h, list) and len(h) == 2):
                    errors.append(f"{label}: history 항목 형식 오류 {h!r}")
                    continue
                day, value = h
                if not isinstance(day, str) or not DATE_RE.match(day):
                    errors.append(f"{label}: history 날짜 형식 오류 {day!r}")
                elif prev_day and day <= prev_day:
                    errors.append(f"{label}: history 날짜가 오름차순이 아닙니다({prev_day} → {day})")
                else:
                    prev_day = day
                if not isinstance(value, (int, float)) or value <= 0:
                    errors.append(f"{label}: history 가격 오류 {value!r}")

    if single_history:
        warnings.append(f"{pid}: 가격 기록이 1일차뿐인 상품 {single_history}개 (모달에서 현재가 단일 포인트 그래프로 표시)")
    if no_image:
        warnings.append(f"{pid}: 이미지가 없는 상품 {no_image}개 (플레이스홀더 표시)")
    if low_price:
        warnings.append(f"{pid}: 가격 100원 이하 상품 {low_price}개")


def check_public_screen(errors: list[str]):
    for path in (INDEX_PATH, APP_JS_PATH):
        if not path.exists():
            errors.append(f"{path.relative_to(ROOT)} 파일이 없습니다.")
            continue
        text = path.read_text(encoding="utf-8")
        for pattern, desc in BANNED_PUBLIC_PATTERNS:
            if re.search(pattern, text):
                errors.append(f"{path.relative_to(ROOT)} 에 금지된 {desc} 가 있습니다: /{pattern}/")

    if INDEX_PATH.exists():
        html = INDEX_PATH.read_text(encoding="utf-8")
        for anchor in ('id="disclosure-top"', 'id="disclosure-tab"', 'id="disclosure-bottom"'):
            if anchor not in html:
                errors.append(f"index.html 에 대가성 문구 자리({anchor})가 없습니다.")
        if DISCLOSURE_HINT not in html:
            errors.append("index.html 정적 기본 대가성 문구가 없습니다.")

    if TEMPLATES_DIR.exists():
        for tpl in sorted(TEMPLATES_DIR.glob("*.md")):
            text = tpl.read_text(encoding="utf-8")
            if DISCLOSURE_HINT not in text:
                errors.append(f"templates/{tpl.name} 에 대가성 문구 안내가 없습니다.")


def main() -> int:
    parser = argparse.ArgumentParser(description="뚝뚝 쇼핑 데이터·대가성 문구 점검")
    parser.add_argument("--json", action="store_true", help="결과를 JSON으로 출력")
    parser.add_argument("--strict", action="store_true", help="경고도 오류로 처리")
    args = parser.parse_args()

    errors: list[str] = []
    warnings: list[str] = []

    meta = check_meta(errors, warnings)
    for pid in PLATFORMS:
        check_platform_file(pid, meta, errors, warnings)
    check_public_screen(errors)

    if args.json:
        print(json.dumps({"errors": errors, "warnings": warnings}, ensure_ascii=False, indent=2))
    else:
        print("뚝뚝 쇼핑 점검 결과")
        print("=" * 50)
        if errors:
            print(f"오류 {len(errors)}건:")
            for line in errors:
                print("  [오류] " + line)
        if warnings:
            print(f"경고 {len(warnings)}건:")
            for line in warnings:
                print("  [경고] " + line)
        if not errors and not warnings:
            print("이상 없음 ✔")
        elif not errors:
            print("오류 없음 ✔ (경고는 참고용)")

    if errors or (args.strict and warnings):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
