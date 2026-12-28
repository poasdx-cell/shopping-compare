/* =========================================================
   4사 최저가 비교 — 정적 렌더링 스크립트
   - data/products.json 을 fetch 로 읽어 상품 카드/비교표를 그린다.
   - url 이 null 이면 비활성 버튼("제휴 링크 준비 중").
   - 가격이 같으면 고수수료 우선(올리브영→토스쇼핑→네이버쇼핑→쿠팡).
   - 검색어 / 카테고리 필터 지원.
   ========================================================= */
(function () {
  "use strict";

  var DATA_URL = "data/products.json";
  var ALL_CATEGORY = "__all__";

  var state = {
    data: null,
    query: "",
    category: ALL_CATEGORY
  };

  var els = {
    list: document.getElementById("product-list"),
    chips: document.getElementById("category-chips"),
    search: document.getElementById("search-input"),
    count: document.getElementById("result-count"),
    updated: document.getElementById("updated-at"),
    footerUpdated: document.getElementById("footer-updated"),
    feeGrid: document.getElementById("fee-grid"),
    disclosureTop: document.getElementById("disclosure-top"),
    disclosureBottom: document.getElementById("disclosure-bottom"),
    priceNotice: document.getElementById("price-notice")
  };

  /* ---------- 유틸 ---------- */
  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isNumber(v) {
    return typeof v === "number" && isFinite(v);
  }

  function formatWon(v) {
    return isNumber(v) ? v.toLocaleString("ko-KR") + "원" : "";
  }

  function isSafeHttpUrl(url) {
    return typeof url === "string" && /^https?:\/\//i.test(url.trim());
  }

  function normalize(text) {
    return String(text == null ? "" : text).toLowerCase().replace(/\s+/g, " ").trim();
  }

  function getPlatformMap(data) {
    var map = {};
    (data.platforms || []).forEach(function (p) {
      map[p.id] = p;
    });
    return map;
  }

  function getPlatform(data, id) {
    var platforms = data.platforms || [];
    for (var i = 0; i < platforms.length; i++) {
      if (platforms[i].id === id) return platforms[i];
    }
    return { id: id, name: id, program: "", feeRate: "", feeNote: "", priority: 999 };
  }

  /* ---------- 정렬: 가격 오름차순, 동률이면 고수수료 우선 ---------- */
  function sortOffers(offers, data) {
    return (offers || []).slice().sort(function (a, b) {
      var aKnown = isNumber(a.price);
      var bKnown = isNumber(b.price);
      if (aKnown && bKnown) {
        if (a.price !== b.price) return a.price - b.price;
        return getPlatform(data, a.platform).priority - getPlatform(data, b.platform).priority;
      }
      if (aKnown !== bKnown) return aKnown ? -1 : 1; // 가격 확인된 플랫폼이 먼저

      // 둘 다 가격 미확인 → 플랫폼 우선순위(고수수료 순)로 표시
      return getPlatform(data, a.platform).priority - getPlatform(data, b.platform).priority;
    });
  }

  /* ---------- 머리말·문구 ---------- */
  function applyMeta(data) {
    if (data.disclosure) {
      if (els.disclosureTop) els.disclosureTop.textContent = data.disclosure;
      if (els.disclosureBottom) els.disclosureBottom.textContent = data.disclosure;
    }
    if (data.priceNotice && els.priceNotice) els.priceNotice.textContent = data.priceNotice;

    var updatedText = data.updatedAt ? "가격 갱신 " + data.updatedAt : "";
    if (els.updated) els.updated.textContent = updatedText;
    if (els.footerUpdated) els.footerUpdated.textContent = updatedText;
  }

  function renderFeeGrid(data) {
    if (!els.feeGrid) return;
    var platforms = (data.platforms || []).slice().sort(function (a, b) {
      return a.priority - b.priority;
    });
    els.feeGrid.innerHTML = platforms.map(function (p, idx) {
      return (
        '<article class="fee-card">' +
          '<span class="fee-card__order">추천 ' + (idx + 1) + "순위</span>" +
          '<span class="fee-card__name">' + esc(p.name) + "</span>" +
          '<span class="fee-card__program">' + esc(p.program) + "</span>" +
          '<span class="fee-card__rate">' + esc(p.feeRate) + "</span>" +
          '<span class="fee-card__note">' + esc(p.feeNote) + "</span>" +
        "</article>"
      );
    }).join("");
  }

  /* ---------- 카테고리 칩 ---------- */
  function renderCategoryChips(data) {
    if (!els.chips) return;
    var seen = {};
    var categories = [];
    (data.products || []).forEach(function (product) {
      var c = product.category || "기타";
      if (!seen[c]) {
        seen[c] = true;
        categories.push(c);
      }
    });

    var html = chipHtml(ALL_CATEGORY, "전체", state.category === ALL_CATEGORY);
    categories.forEach(function (c) {
      html += chipHtml(c, c, state.category === c);
    });
    els.chips.innerHTML = html;

    Array.prototype.forEach.call(els.chips.querySelectorAll(".chip"), function (btn) {
      btn.addEventListener("click", function () {
        state.category = btn.getAttribute("data-category");
        renderCategoryChips(data);
        renderProducts();
      });
    });
  }

  function chipHtml(value, label, pressed) {
    return (
      '<button type="button" class="chip" data-category="' + esc(value) + '" aria-pressed="' +
      (pressed ? "true" : "false") + '">' + esc(label) + "</button>"
    );
  }

  /* ---------- 필터 ---------- */
  function filterProducts(data) {
    var q = normalize(state.query);
    return (data.products || []).filter(function (product) {
      if (state.category !== ALL_CATEGORY) {
        var c = product.category || "기타";
        if (c !== state.category) return false;
      }
      if (!q) return true;
      var haystack = normalize([
        product.name, product.brand, product.category, product.capacity, product.memo
      ].join(" "));
      return haystack.indexOf(q) !== -1;
    });
  }

  /* ---------- 상품 렌더 ---------- */
  function renderProducts() {
    var data = state.data;
    if (!data || !els.list) return;

    var products = filterProducts(data);
    var total = (data.products || []).length;

    if (els.count) {
      els.count.textContent = total
        ? products.length + " / " + total + "개 상품"
        : "";
    }

    if (!products.length) {
      els.list.innerHTML =
        '<p class="state state--empty">조건에 맞는 상품이 없습니다. 검색어나 카테고리를 바꿔 보세요.</p>';
      return;
    }

    els.list.innerHTML = products.map(function (product) {
      return productCard(product, data);
    }).join("");
  }

  function productCard(product, data) {
    var offers = sortOffers(product.offers, data);
    var knownCount = offers.filter(function (o) { return isNumber(o.price); }).length;
    var rank = 0;

    var rows = offers.map(function (offer) {
      var platform = getPlatform(data, offer.platform);
      var known = isNumber(offer.price);
      var isBest = false;
      var rankLabel = "–";

      if (known) {
        rank += 1;
        rankLabel = String(rank);
        // knownCount 개 중 1위(가격 최저, 동률이면 고수수료 우선)가 최저가
        isBest = rank === 1;
      }

      var badge = isBest
        ? '<span class="best-badge">' + (knownCount > 1 ? "최저가" : "확인된 가격 중 최저") + "</span>"
        : "";

      var priceCell = known
        ? '<span class="price">' + esc(formatWon(offer.price)) + "</span>"
        : '<span class="price--pending">확인 중</span>';

      var shipCell = offer.shipping ? esc(offer.shipping) : '<span class="muted-dash">–</span>';

      var noteParts = [];
      if (offer.note) noteParts.push(esc(offer.note));
      if (offer.checkedAt) noteParts.push(esc(offer.checkedAt) + " 확인");

      var linkCell;
      if (isSafeHttpUrl(offer.url)) {
        linkCell =
          '<a class="offer__link" href="' + esc(offer.url.trim()) + '" target="_blank" rel="sponsored nofollow noopener">' +
            esc(platform.name) + " 최저가 보기 ↗" +
          "</a>";
      } else {
        linkCell =
          '<button type="button" class="btn btn--disabled" disabled aria-disabled="true" ' +
            'title="제휴 링크가 아직 등록되지 않았습니다">제휴 링크 준비 중</button>';
      }

      return (
        '<tr class="' + (isBest ? "is-best " : "") + (known ? "" : "is-pending") + '" data-platform="' + esc(offer.platform) + '">' +
          '<td data-label="순위"><span class="rank' + (known ? "" : " rank--none") + '">' + esc(rankLabel) + "</span></td>" +
          '<td data-label="플랫폼">' +
            '<div class="plat">' +
              '<span class="plat__name">' + esc(platform.name) + badge + "</span>" +
              '<span class="plat__fee">' + esc(platform.program) + " · " + esc(platform.feeRate) + "</span>" +
            "</div>" +
          "</td>" +
          '<td data-label="가격">' + priceCell + "</td>" +
          '<td data-label="배송"><span class="ship">' + shipCell + "</span></td>" +
          '<td data-label="메모"><div class="note">' + (noteParts.length ? noteParts.join(" · ") : "–") + "</div></td>" +
          '<td data-label="링크">' + linkCell + "</td>" +
        "</tr>"
      );
    }).join("");

    var metaPills =
      '<span class="pill">' + esc(product.category || "기타") + "</span>" +
      (product.capacity ? '<span class="pill">' + esc(product.capacity) + "</span>" : "") +
      (product.checkedAt ? '<span class="pill pill--date">확인일 ' + esc(product.checkedAt) + "</span>" : "");

    var memoHtml = product.memo
      ? '<p class="product__memo">' + esc(product.memo) + "</p>"
      : "";

    return (
      '<article class="product" id="' + esc(product.id) + '">' +
        '<div class="product__head">' +
          '<div class="product__meta">' + metaPills + "</div>" +
          '<h3 class="product__name">' + esc(product.name) + "</h3>" +
          (product.brand ? '<p class="product__sub">' + esc(product.brand) + "</p>" : "") +
          memoHtml +
        "</div>" +
        '<div class="compare-wrap">' +
          '<table class="compare">' +
            "<caption class=\"sr-only\">" + esc(product.name) + " 4사 가격 비교표</caption>" +
            "<thead><tr>" +
              '<th scope="col">순위</th><th scope="col">플랫폼</th><th scope="col">가격</th>' +
              '<th scope="col">배송</th><th scope="col">메모</th><th scope="col">링크</th>' +
            "</tr></thead>" +
            "<tbody>" + rows + "</tbody>" +
          "</table>" +
        "</div>" +
      "</article>"
    );
  }

  function showError(err) {
    if (!els.list) return;
    els.list.innerHTML =
      '<p class="state state--error">가격 데이터를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.<br>' +
      "<small>" + esc(err && err.message ? err.message : String(err)) + "</small></p>";
  }

  /* ---------- 시작 ---------- */
  function init() {
    if (els.search) {
      els.search.addEventListener("input", function () {
        state.query = els.search.value;
        renderProducts();
      });
    }

    fetch(DATA_URL, { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        state.data = data;
        applyMeta(data);
        renderFeeGrid(data);
        renderCategoryChips(data);
        renderProducts();
      })
      .catch(showError);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
