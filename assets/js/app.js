/* =========================================================
   플랫폼별 상품 가격 안내 — 정적 렌더링 스크립트
   - data/products.json 을 fetch 로 읽어 플랫폼 탭과 상품 카드를 그린다.
   - 한 화면에는 선택한 플랫폼 하나의 상품·가격만 표시한다.
   - 탭 상단·페이지 상단·하단 대가성 문구는 선택한 플랫폼 문구만 단독 표시.
   - url 이 null 이면 비활성 버튼("제휴 링크 준비 중").
   - 검색어 / 카테고리 필터 지원.
   ========================================================= */
(function () {
  "use strict";

  var DATA_URL = "data/products.json";
  var ALL_CATEGORY = "__all__";
  var DEFAULT_PLATFORM = "coupang";

  var state = {
    data: null,
    query: "",
    category: ALL_CATEGORY,
    platform: DEFAULT_PLATFORM
  };

  var els = {
    list: document.getElementById("product-list"),
    chips: document.getElementById("category-chips"),
    search: document.getElementById("search-input"),
    count: document.getElementById("result-count"),
    updated: document.getElementById("updated-at"),
    footerUpdated: document.getElementById("footer-updated"),
    tabs: document.getElementById("platform-tabs"),
    panel: document.getElementById("platform-panel"),
    panelTitle: document.getElementById("platform-title"),
    disclosureTop: document.getElementById("disclosure-top"),
    disclosureBottom: document.getElementById("disclosure-bottom"),
    disclosureTab: document.getElementById("disclosure-tab"),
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

  function getPlatform(data, id) {
    var platforms = data.platforms || [];
    for (var i = 0; i < platforms.length; i++) {
      if (platforms[i].id === id) return platforms[i];
    }
    return null;
  }

  function currentPlatform(data) {
    var platform = getPlatform(data, state.platform);
    if (platform) return platform;
    var platforms = data.platforms || [];
    return platforms[0] || { id: DEFAULT_PLATFORM, name: DEFAULT_PLATFORM };
  }

  function getOffer(product, platformId) {
    var offers = product.offers || [];
    for (var i = 0; i < offers.length; i++) {
      if (offers[i].platform === platformId) return offers[i];
    }
    return null;
  }

  /* ---------- 머리말·대가성 문구 ---------- */
  function applyMeta(data) {
    if (data.priceNotice && els.priceNotice) els.priceNotice.textContent = data.priceNotice;

    var updatedText = data.updatedAt ? "가격 갱신 " + data.updatedAt : "";
    if (els.updated) els.updated.textContent = updatedText;
    if (els.footerUpdated) els.footerUpdated.textContent = updatedText;
  }

  function updateDisclosure(data) {
    var platform = currentPlatform(data);
    var byPlatform = data.disclosureByPlatform || {};
    var text = byPlatform[platform.id] || data.disclosure || "";

    if (document.body) document.body.setAttribute("data-platform", platform.id);
    if (els.disclosureTop) els.disclosureTop.textContent = text;
    if (els.disclosureBottom) els.disclosureBottom.textContent = text;
    if (els.disclosureTab) els.disclosureTab.textContent = text;
  }

  /* ---------- 플랫폼 탭 ---------- */
  function renderTabs(data) {
    if (!els.tabs) return;
    var platforms = data.platforms || [];
    var active = currentPlatform(data);

    els.tabs.innerHTML = platforms.map(function (p) {
      var selected = p.id === active.id;
      return (
        '<button type="button" class="platform-tab" role="tab" ' +
          'id="tab-' + esc(p.id) + '" data-platform="' + esc(p.id) + '" ' +
          'aria-controls="platform-panel" aria-selected="' + (selected ? "true" : "false") + '" ' +
          'tabindex="' + (selected ? "0" : "-1") + '">' +
          '<span class="platform-tab__dot" aria-hidden="true"></span>' +
          '<span class="platform-tab__label">' + esc(p.name) + "</span>" +
        "</button>"
      );
    }).join("");

    Array.prototype.forEach.call(els.tabs.querySelectorAll(".platform-tab"), function (btn) {
      btn.addEventListener("click", function () {
        selectPlatform(btn.getAttribute("data-platform"), false);
      });
      btn.addEventListener("keydown", function (ev) {
        var keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
        if (keys.indexOf(ev.key) === -1) return;
        ev.preventDefault();
        var buttons = Array.prototype.slice.call(els.tabs.querySelectorAll(".platform-tab"));
        var idx = buttons.indexOf(btn);
        if (idx === -1) return;
        var next = idx;
        if (ev.key === "ArrowLeft") next = (idx - 1 + buttons.length) % buttons.length;
        if (ev.key === "ArrowRight") next = (idx + 1) % buttons.length;
        if (ev.key === "Home") next = 0;
        if (ev.key === "End") next = buttons.length - 1;
        var target = buttons[next];
        selectPlatform(target.getAttribute("data-platform"), true);
      });
    });
  }

  function selectPlatform(platformId, focusTab) {
    var data = state.data;
    if (!data) return;
    if (!getPlatform(data, platformId)) return;
    state.platform = platformId;

    Array.prototype.forEach.call(els.tabs.querySelectorAll(".platform-tab"), function (btn) {
      var selected = btn.getAttribute("data-platform") === platformId;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.setAttribute("tabindex", selected ? "0" : "-1");
      if (selected && focusTab) btn.focus();
    });

    var platform = currentPlatform(data);
    if (els.panel) els.panel.setAttribute("aria-labelledby", "tab-" + platform.id);
    if (els.panelTitle) els.panelTitle.textContent = platform.name + " 상품";
    updateDisclosure(data);
    renderProducts();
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
    var platform = currentPlatform(data);
    return (data.products || []).filter(function (product) {
      if (state.category !== ALL_CATEGORY) {
        var c = product.category || "기타";
        if (c !== state.category) return false;
      }
      if (!q) return true;
      var offer = getOffer(product, platform.id);
      var haystack = normalize([
        product.name, product.brand, product.category, product.capacity,
        offer && offer.note ? offer.note : ""
      ].join(" "));
      return haystack.indexOf(q) !== -1;
    });
  }

  /* ---------- 상품 렌더 ---------- */
  function renderProducts() {
    var data = state.data;
    if (!data || !els.list) return;

    var platform = currentPlatform(data);
    var products = filterProducts(data);

    if (els.count) {
      els.count.textContent = products.length ? products.length + "개 상품" : "";
    }

    if (!products.length) {
      els.list.innerHTML =
        '<p class="state state--empty">조건에 맞는 상품이 없습니다. 검색어나 카테고리를 바꿔 보세요.</p>';
      return;
    }

    els.list.innerHTML = products.map(function (product) {
      return productCard(product, platform);
    }).join("");
  }

  function productCard(product, platform) {
    var offer = getOffer(product, platform.id);
    var known = !!(offer && isNumber(offer.price));

    var priceHtml = known
      ? '<span class="price">' + esc(formatWon(offer.price)) + "</span>"
      : '<span class="price--pending">가격 확인 중</span>';

    var shipHtml = offer && offer.shipping
      ? '<span class="ship">' + esc(offer.shipping) + "</span>"
      : '<span class="ship ship--pending">배송 조건 확인 중</span>';

    var noteText = offer && offer.note
      ? esc(offer.note)
      : '<span class="muted-dash">–</span>';

    var linkHtml;
    if (offer && isSafeHttpUrl(offer.url)) {
      linkHtml =
        '<a class="offer__link" href="' + esc(offer.url.trim()) + '" target="_blank" rel="sponsored nofollow noopener">' +
          esc(platform.name) + "에서 보기 ↗" +
        "</a>";
    } else {
      linkHtml =
        '<button type="button" class="btn btn--disabled" disabled aria-disabled="true" ' +
        'title="제휴 링크가 아직 등록되지 않았습니다">제휴 링크 준비 중</button>';
    }

    var checkedAt = offer && offer.checkedAt ? offer.checkedAt : (known ? product.checkedAt : null);

    var metaPills =
      '<span class="pill">' + esc(product.category || "기타") + "</span>" +
      (product.capacity ? '<span class="pill">' + esc(product.capacity) + "</span>" : "") +
      (checkedAt ? '<span class="pill pill--date">확인일 ' + esc(checkedAt) + "</span>" : "");

    return (
      '<article class="product" id="' + esc(product.id) + '" data-platform="' + esc(platform.id) + '">' +
        '<div class="product__head">' +
          '<div class="product__meta">' + metaPills + "</div>" +
          '<h3 class="product__name">' + esc(product.name) + "</h3>" +
          (product.brand ? '<p class="product__sub">' + esc(product.brand) + "</p>" : "") +
        "</div>" +
        '<div class="offer">' +
          '<div class="offer__main">' +
            '<div class="offer__price">' + priceHtml + shipHtml + "</div>" +
            '<div class="offer__action">' + linkHtml + "</div>" +
          "</div>" +
          '<p class="offer__note"><span class="offer__label">메모</span> ' + noteText + "</p>" +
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
        if (!getPlatform(data, state.platform)) {
          var first = (data.platforms || [])[0];
          state.platform = first ? first.id : DEFAULT_PLATFORM;
        }
        applyMeta(data);
        renderTabs(data);
        renderCategoryChips(data);
        var platform = currentPlatform(data);
        if (els.panel) els.panel.setAttribute("aria-labelledby", "tab-" + platform.id);
        if (els.panelTitle) els.panelTitle.textContent = platform.name + " 상품";
        updateDisclosure(data);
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
