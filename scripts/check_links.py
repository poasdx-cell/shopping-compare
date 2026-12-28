#!/usr/bin/env python3
"""플랫폼별 상품 가격 안내 — 데이터·대가성 문구 점검 스크립트.

점검 항목
  1) data/products.json 구조 (플랫폼·상품·오퍼 필드)
  2) 빈 가격(price: null) / 빈 제휴 링크(url: null)  → 경고(남은 작업 목록)
  3) 대가성 문구 누락 (disclosure, disclosureByPlatform, index.html, templates/)  → 오류
  4) 잘못된 값 (숫자가 아닌 가격, http(s)가 아닌 url, 알 수 없는 platform id, 포스트 파일 누락) → 오류
  5) 가격 없이 링크만 있는 오퍼, 중복 플랫폼  → 오류
  6) 공개 화면(index.html)에 타 플랫폼 비교·순위·수수료율 문구가 남아 있는지 → 오류

종료 코드: 오류가 하나라도 있으면 1, 경고만 있으면 0.

사용법: python3 scripts/check_links.py [--json] [--strict]
  --json   : 결과를 JSON으로 출력
  --strict : 경고(빈 가격·빈 링크)도 오류로 처리(발행 전 최종 점검용)
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data" / "products.json"
INDEX_PATH = ROOT / "index.html"
TEMPLATES_DIR = ROOT / "templates"
DISCLOSURE_HINT = "수수료를 제공받습니다"


def find_js_url_fields() -> tuple[list[dict], list[dict]]:
    """data/products.json을 읽는다."""
    if not DATA_PATH.exists():
        raise SystemExit(f"[오류] 데이터 파일이 없습니다: {DATA_PATH}")
    with DATA_PATH.open(encoding="utf-8") as f:
        data = json.load(f)
    return data


def check(data: dict) -> tuple[list[str], list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    passed: list[str] = []

    # ---------- 최상위 ----------
    if not isinstance(data, dict):
        return ["products.json 최상위는 객체여야 합니다."], [], passed

    disclosure = (data.get("disclosure") or "").strip()
    if not disclosure:
        errors.append("대가성 문구 누락: 최상위 `disclosure`가 비어 있습니다.")
    elif DISCLOSURE_HINT not in disclosure:
        errors.append("대가성 문구 확인: `disclosure`에 '수수료를 제공받습니다' 문구가 없습니다.")
    else:
        passed.append("대가성 문구(disclosure) 존재")

    if not data.get("updatedAt") or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(data.get("updatedAt"))):
        errors.append("`updatedAt`이 YYYY-MM-DD 형식이 아닙니다.")
    else:
        passed.append(f"updatedAt = {data['updatedAt']}")

    platforms = data.get("platforms") or []
    platform_ids: list[str] = []
    if len(platforms) != 4:
        warnings.append(f"플랫폼이 4개가 아닙니다(현재 {len(platforms)}개).")
    for p in platforms:
        pid = p.get("id")
        if not pid:
            errors.append("platforms 항목에 `id`가 없습니다.")
            continue
        platform_ids.append(pid)
        for key in ("name", "feeRate", "priority"):
            if p.get(key) in (None, ""):
                errors.append(f"플랫폼 `{pid}`에 `{key}`가 없습니다.")
    if len(set(platform_ids)) != len(platform_ids):
        errors.append("platforms에 중복된 id가 있습니다.")

    disclosure_by_platform = data.get("disclosureByPlatform") or {}
    for pid in platform_ids:
        text = (disclosure_by_platform.get(pid) or "").strip()
        if not text:
            errors.append(f"대가성 문구 누락: disclosureByPlatform['{pid}']가 비어 있습니다.")
        elif DISCLOSURE_HINT not in text:
            errors.append(f"대가성 문구 확인: disclosureByPlatform['{pid}']에 '수수료를 제공받습니다' 문구가 없습니다.")
    if platform_ids and all((disclosure_by_platform.get(pid) or "").strip() for pid in platform_ids):
        passed.append("플랫폼별 대가성 문구 4종 존재")

    # ---------- index.html 대가성 문구 노출 ----------
    if not INDEX_PATH.exists():
        errors.append("index.html이 없습니다.")
    else:
        html = INDEX_PATH.read_text(encoding="utf-8")
        html_flat = re.sub(r"\s+", " ", html)
        static_texts = [disclosure] + list((disclosure_by_platform or {}).values())
        if not any(t and re.sub(r"\s+", " ", t) in html_flat for t in static_texts):
            warnings.append(
                "index.html 정적 문구가 data.disclosure / disclosureByPlatform과 글자까지 같지는 않습니다. "
                "스크립트가 로드되면 탭별 문구로 덮어쓰지만, 상단·하단 배너 문구가 플랫폼 문구와 맞는지 확인하세요."
            )
        else:
            passed.append("index.html 정적 대가성 문구(data와 일치) 존재")
        forbidden = ["최저가", "비교표", "수수료율", "추천 순위", "고수수료"]
        found = [w for w in forbidden if w in html]
        if found:
            errors.append(
                "index.html 공개 화면에 타 플랫폼 비교/수수료율 문구가 남아 있습니다: " + ", ".join(found)
            )
        else:
            passed.append("index.html에 비교·순위·수수료율 문구 없음")
        top = html.count("disclosure--top")
        bottom = html.count("disclosure--bottom")
        if top < 1 or bottom < 1:
            errors.append("index.html에 상단/하단 대가성 문구 배너가 모두 있지 않습니다.")
        elif DISCLOSURE_HINT not in html:
            errors.append("index.html에 대가성 문구('수수료를 제공받습니다')가 없습니다.")
        else:
            passed.append("index.html 상단·하단 대가성 문구 배너 존재")

    # ---------- templates ----------
    if not TEMPLATES_DIR.exists():
        errors.append("templates/ 폴더가 없습니다.")
    else:
        for name in ("thread-template.md", "blog-template.md"):
            path = TEMPLATES_DIR / name
            if not path.exists():
                errors.append(f"템플릿 누락: templates/{name}")
                continue
            text = path.read_text(encoding="utf-8")
            if DISCLOSURE_HINT not in text:
                errors.append(f"대가성 문구 누락: templates/{name}")
            else:
                passed.append(f"templates/{name} 대가성 문구 포함")

    # ---------- 상품·오퍼 ----------
    products = data.get("products") or []
    if not products:
        warnings.append("등록된 상품이 없습니다.")

    platform_set = set(platform_ids)
    null_price_total = 0
    null_url_total = 0
    for prod in products:
        pid = prod.get("id") or "(id 없음)"
        name = prod.get("name") or pid

        for key in ("name", "category"):
            if not prod.get(key):
                errors.append(f"[{pid}] `{key}`가 비어 있습니다.")
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(prod.get("checkedAt") or "")):
            errors.append(f"[{pid}] `checkedAt`이 YYYY-MM-DD 형식이 아닙니다.")

        post = prod.get("post")
        if post and not (ROOT / post).exists():
            errors.append(f"[{pid}] post 파일이 없습니다: {post}")

        offers = prod.get("offers") or []
        seen: set[str] = set()
        for offer in offers:
            plat = offer.get("platform")
            if plat not in platform_set:
                errors.append(f"[{pid}] 알 수 없는 platform: {plat!r}")
                continue
            if plat in seen:
                errors.append(f"[{pid}] 플랫폼 `{plat}` 오퍼가 중복됩니다.")
            seen.add(plat)

            price = offer.get("price")
            url = offer.get("url")

            if price is None:
                null_price_total += 1
                warnings.append(f"[가격 미확인] {name} · {plat}: price가 null ({offer.get('note') or '메모 없음'})")
            elif isinstance(price, bool) or not isinstance(price, int) or price <= 0:
                errors.append(f"[{pid}] {plat}: price는 양의 정수(원) 또는 null이어야 합니다 (현재 {price!r}).")
            elif not offer.get("checkedAt"):
                warnings.append(f"[확인일 없음] {name} · {plat}: price는 있으나 checkedAt이 없습니다.")

            if url is None:
                null_url_total += 1
                warnings.append(f"[링크 미발급] {name} · {plat}: url이 null → 화면에 '제휴 링크 준비 중' 비활성 버튼")
            elif not (isinstance(url, str) and re.match(r"^https?://", url.strip())):
                errors.append(f"[{pid}] {plat}: url은 http(s):// 주소 또는 null이어야 합니다 (현재 {url!r}).")
            elif price is None:
                errors.append(f"[{pid}] {plat}: 가격이 확인되지 않았는데 제휴 링크가 있습니다. 가격을 먼저 채우세요.")

        missing = [p for p in platform_ids if p not in seen]
        if missing:
            warnings.append(f"[{pid}] 오퍼가 없는 플랫폼: {', '.join(missing)}")

    passed.append(
        f"상품 {len(products)}개 · 오퍼 점검 완료 (가격 미확인 {null_price_total}건, 링크 미발급 {null_url_total}건)"
    )
    return errors, warnings, passed


def main() -> int:
    parser = argparse.ArgumentParser(description="플랫폼별 상품 가격 안내 데이터·대가성 문구 점검")
    parser.add_argument("--json", action="store_true", help="JSON으로 결과 출력")
    parser.add_argument("--strict", action="store_true", help="경고도 오류로 처리")
    args = parser.parse_args()

    data = find_js_url_fields()
    errors, warnings, passed = check(data)

    if args.strict:
        errors = errors + warnings
        warnings = []

    ok = not errors
    if args.json:
        print(json.dumps(
            {"ok": ok, "errors": errors, "warnings": warnings, "passed": passed},
            ensure_ascii=False, indent=2,
        ))
    else:
        print("== 플랫폼별 상품 가격 안내 점검 ==")
        for p in passed:
            print(f"[통과] {p}")
        if errors:
            print(f"\n오류 {len(errors)}건:")
            for e in errors:
                print(f"  ✗ {e}")
        if warnings:
            print(f"\n남은 작업(경고) {len(warnings)}건:")
            for w in warnings:
                print(f"  ! {w}")
        print("\n결과:", "OK (오류 없음)" if ok else f"FAIL (오류 {len(errors)}건)")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
