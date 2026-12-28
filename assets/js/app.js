/* =========================================================
   뚝뚝 쇼핑 — 플랫폼별 상품·가격 큐레이션 스크립트
   - data/meta.json 을 먼저 읽어 플랫폼 탭을 그리고,
     현재 활성 탭의 data/{platform}.json 만 지연 로딩(lazy-load)한다.
   - 한 화면에는 선택한 플랫폼 하나의 상품·가격만 표시한다.
   - 검색 · 카테고리 필터 · 정렬 · 더보기(24개씩) · 3개월 가격 추이 그래프
   - 대가성 문구는 선택한 플랫폼 문구만 단독 표시.
   ========================================================= */
(function () {
  "use strict";

  var PAGE_SIZE = 24;
  /* 첫 화면 상단 카드 이미지는 바로 불러오고(eager + high), 나머지는 lazy */
  var EAGER_IMAGE_COUNT = 6;
  var ALL_CATEGORY = "__all__";
  var DEFAULT_PLATFORM = "coupang";
  var PRICE_FROM_LABEL = { todaydeal: "오늘의딜", jirum: "지름" };
  var BAG_SVG =
    '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M6 8h12l-1.1 11.2a2 2 0 0 1-2 1.8H9.1a2 2 0 0 1-2-1.8L6 8Z"/>' +
      '<path d="M9 8a3 3 0 0 1 6 0"/>' +
    "</svg>";

  var state = {
    meta: null,
    platform: null,
    cache: Object.create(null),   // platform id -> products[]
    loading: Object.create(null), // platform id -> Promise
    query: "",
    category: ALL_CATEGORY,
    sort: "default",
    limit: PAGE_SIZE,
    filtered: [],
    byId: Object.create(null),
    lastFocus: null
  };

  var els = {
    list: document.getElementById("product-list"),
    chips: document.getElementById("category-chips"),
    categoryRow: document.querySelector(".category-row"),
    search: document.getElementById("search-input"),
    sort: document.getElementById("sort-select"),
    count: document.getElementById("result-count"),
    total: document.getElementById("total-count"),
    updated: document.getElementById("updated-at"),
    footerUpdated: document.getElementById("footer-updated"),
    tabs: document.getElementById("platform-tabs"),
    panel: document.getElementById("platform-panel"),
    panelTitle: document.getElementById("platform-title"),
    pagination: document.getElementById("pagination"),
    disclosureTop: document.getElementById("disclosure-top"),
    disclosureBottom: document.getElementById("disclosure-bottom"),
    disclosureTab: document.getElementById("disclosure-tab"),
    modal: document.getElementById("chart-modal"),
    chartPlatform: document.getElementById("chart-platform"),
    chartTitle: document.getElementById("chart-title"),
    chartStats: document.getElementById("chart-stats"),
    chartBox: document.getElementById("chart-box"),
    chartNote: document.getElementById("chart-note"),
    chartCta: document.getElementById("chart-cta"),
    chartCtaNote: document.getElementById("chart-cta-note"),
    themeColor: document.querySelector('meta[name="theme-color"]')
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

  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function isSafeHttpUrl(url) {
    return typeof url === "string" && /^https?:\/\//i.test(url.trim());
  }

  function normalize(text) {
    return String(text == null ? "" : text).toLowerCase().replace(/\s+/g, " ").trim();
  }

  function formatWon(v) {
    return isNum(v) ? Math.round(v).toLocaleString("ko-KR") + "원" : "";
  }

  function formatCount(n) {
    if (!isNum(n)) return "";
    if (n >= 10000) {
      var man = Math.round(n / 1000) / 10; // 62.6만
      return (man % 1 === 0 ? String(man) : man.toFixed(1)) + "만";
    }
    return n.toLocaleString("ko-KR");
  }

  function dayMs(day) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ""));
    if (!m) return NaN;
    return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  }

  function formatFullDate(day) {
    return String(day || "").slice(0, 10).replace(/-/g, ".");
  }

  function formatShortDate(day) {
    var s = String(day || "").slice(0, 10);
    return s.length === 10 ? s.slice(5).replace("-", ".") : s;
  }

  function validHistory(product) {
    var raw = (product && product.history) || [];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var point = raw[i];
      if (!point || point.length < 2) continue;
      var t = dayMs(point[0]);
      if (!isFinite(t) || !isNum(point[1]) || point[1] <= 0) continue;
      out.push([String(point[0]).slice(0, 10), point[1], t]);
    }
    out.sort(function (a, b) { return a[2] - b[2]; });
    return out;
  }

  function discountPct(product) {
    if (!product) return 0;
    if (isNum(product.originalPrice) && isNum(product.price) && product.originalPrice > product.price) {
      if (isNum(product.pct) && product.pct > 0 && product.pct < 100) return Math.round(product.pct);
      return Math.round((1 - product.price / product.originalPrice) * 100);
    }
    return 0;
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  /* ---------- 플랫폼 메타 ---------- */
  function getPlatform(id) {
    var list = (state.meta && state.meta.platforms) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function currentPlatform() {
    return getPlatform(state.platform) || { id: state.platform || DEFAULT_PLATFORM, name: "", file: "", disclosure: "", color: "#e5432f" };
  }

  function currentProducts() {
    return state.cache[state.platform] || [];
  }

  /* ---------- 머리말·대가성 문구 ---------- */
  function applyMeta() {
    var meta = state.meta || {};
    if (els.total) {
      var total = isNum(meta.total) ? meta.total.toLocaleString("ko-KR") : "";
      els.total.textContent = total ? "총 " + total + "개 상품" : "상품 모음";
    }
    var updatedText = meta.updatedAt ? "가격 갱신 " + formatFullDate(meta.updatedAt) : "";
    if (els.updated) els.updated.textContent = updatedText;
    if (els.footerUpdated) els.footerUpdated.textContent = updatedText;
  }

  function updateDisclosure(platform) {
    var text = platform.disclosure || "";
    if (document.body) document.body.setAttribute("data-platform", platform.id);
    if (els.disclosureTop) els.disclosureTop.textContent = text;
    if (els.disclosureBottom) els.disclosureBottom.textContent = text;
    if (els.disclosureTab) els.disclosureTab.textContent = text;
    if (els.themeColor && platform.color) els.themeColor.setAttribute("content", platform.color);
  }

  /* ---------- 플랫폼 탭 ---------- */
  function renderTabs() {
    if (!els.tabs || !state.meta) return;
    var platforms = state.meta.platforms || [];
    els.tabs.innerHTML = platforms.map(function (p) {
      var selected = p.id === state.platform;
      return (
        '<button type="button" class="platform-tab" role="tab" ' +
          'id="tab-' + esc(p.id) + '" data-platform="' + esc(p.id) + '" ' +
          'aria-controls="platform-panel" aria-selected="' + (selected ? "true" : "false") + '" ' +
          'tabindex="' + (selected ? "0" : "-1") + '">' +
          '<span class="platform-tab__dot" aria-hidden="true"></span>' +
          '<span class="platform-tab__label">' + esc(p.name) + "</span>" +
          (isNum(p.count) ? '<span class="platform-tab__count">' + p.count.toLocaleString("ko-KR") + "</span>" : "") +
        "</button>"
      );
    }).join("");
  }

  function syncTabState(focusTab) {
    if (!els.tabs) return;
    Array.prototype.forEach.call(els.tabs.querySelectorAll(".platform-tab"), function (btn) {
      var selected = btn.getAttribute("data-platform") === state.platform;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.setAttribute("tabindex", selected ? "0" : "-1");
      if (selected && focusTab) btn.focus();
    });
  }

  function selectPlatform(platformId, focusTab) {
    if (!getPlatform(platformId)) return;
    var changed = state.platform !== platformId;
    state.platform = platformId;

    if (changed) {
      state.query = "";
      state.category = ALL_CATEGORY;
      state.limit = PAGE_SIZE;
      if (els.search) els.search.value = "";
    }

    syncTabState(focusTab);
    var platform = currentPlatform();
    if (els.panel) els.panel.setAttribute("aria-labelledby", "tab-" + platform.id);
    if (els.panelTitle) els.panelTitle.textContent = platform.name + " 상품";
    document.title = platform.name + " 상품 · 뚝뚝 쇼핑";
    updateDisclosure(platform);
    loadPlatform(platformId);
  }

  /* ---------- 데이터 로딩 (활성 탭만 lazy-load) ---------- */
  function showSkeleton() {
    if (!els.list) return;
    if (els.count) els.count.textContent = "";
    if (els.pagination) els.pagination.innerHTML = "";
    var html = "";
    for (var i = 0; i < 8; i++) {
      html +=
        '<div class="skeleton-card" aria-hidden="true">' +
          '<div class="skeleton-card__media"></div>' +
          '<div class="skeleton-card__body">' +
            '<div class="skeleton-line"></div>' +
            '<div class="skeleton-line skeleton-line--short"></div>' +
            '<div class="skeleton-line skeleton-line--price"></div>' +
          "</div>" +
        "</div>";
    }
    els.list.innerHTML = html;
    els.list.setAttribute("aria-busy", "true");
  }

  function loadPlatform(platformId, force) {
    var platform = getPlatform(platformId);
    if (!platform) return;

    if (state.cache[platformId] && !force) {
      renderCurrent();
      return;
    }

    if (!state.loading[platformId] || force) {
      showSkeleton();
      var url = "data/" + (platform.file || platformId + ".json");
      state.loading[platformId] = fetch(url, { cache: "no-cache" })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (data) {
          var products = Array.isArray(data) ? data : (data && data.products) || [];
          state.cache[platformId] = products;
          delete state.loading[platformId];
          return products;
        });
    }

    state.loading[platformId]
      .then(function () {
        if (state.platform === platformId) renderCurrent();
      })
      .catch(function (err) {
        delete state.loading[platformId];
        if (state.platform === platformId) showError(platformId, err);
      });
  }

  function showError(platformId, err) {
    if (!els.list) return;
    els.list.removeAttribute("aria-busy");
    if (els.count) els.count.textContent = "";
    if (els.pagination) els.pagination.innerHTML = "";
    els.list.innerHTML =
      '<p class="state state--error">상품 데이터를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.<br>' +
      "<small>" + esc(err && err.message ? err.message : String(err)) + "</small><br>" +
      '<button type="button" class="state__retry" data-retry="' + esc(platformId) + '">다시 불러오기</button></p>';
  }

  /* ---------- 렌더 시작 ---------- */
  function renderCurrent() {
    var products = currentProducts();
    if (els.list) els.list.removeAttribute("aria-busy");

    state.byId = Object.create(null);
    for (var i = 0; i < products.length; i++) {
      if (products[i] && products[i].id) state.byId[products[i].id] = products[i];
    }
    renderCategoryChips(products);
    applyFilters(true);
  }

  /* ---------- 카테고리 칩 ---------- */
  function renderCategoryChips(products) {
    if (!els.chips) return;
    var counts = Object.create(null);
    var order = [];
    for (var i = 0; i < products.length; i++) {
      var c = products[i].category;
      if (!c) continue;
      if (!(c in counts)) { counts[c] = 0; order.push(c); }
      counts[c]++;
    }

    if (!order.length) {
      if (els.categoryRow) els.categoryRow.hidden = true;
      els.chips.innerHTML = "";
      return;
    }
    if (els.categoryRow) els.categoryRow.hidden = false;

    order.sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b, "ko"); });
    if (state.category !== ALL_CATEGORY && !(state.category in counts)) {
      state.category = ALL_CATEGORY;
    }

    var html = chipHtml(ALL_CATEGORY, "전체", products.length, state.category === ALL_CATEGORY);
    order.forEach(function (c) {
      html += chipHtml(c, c, counts[c], state.category === c);
    });
    els.chips.innerHTML = html;
  }

  function chipHtml(value, label, count, pressed) {
    return (
      '<button type="button" class="chip" data-category="' + esc(value) + '" aria-pressed="' +
      (pressed ? "true" : "false") + '">' + esc(label) +
      (isNum(count) ? "<em>" + count.toLocaleString("ko-KR") + "</em>" : "") +
      "</button>"
    );
  }

  /* ---------- 필터 · 정렬 ---------- */
  function applyFilters(resetLimit) {
    var products = currentProducts();
    var q = normalize(state.query);
    var category = state.category;

    var filtered = products.filter(function (p) {
      if (!p) return false;
      if (category !== ALL_CATEGORY && (p.category || "") !== category) return false;
      if (!q) return true;
      return normalize((p.name || "") + " " + (p.category || "")).indexOf(q) !== -1;
    });

    if (state.sort === "price_asc") {
      filtered.sort(function (a, b) {
        var pa = isNum(a.price) ? a.price : Infinity;
        var pb = isNum(b.price) ? b.price : Infinity;
        return pa - pb;
      });
    } else if (state.sort === "discount_desc") {
      filtered.sort(function (a, b) {
        var da = discountPct(a), db = discountPct(b);
        if (db !== da) return db - da;
        return (isNum(a.price) ? a.price : Infinity) - (isNum(b.price) ? b.price : Infinity);
      });
    } else if (state.sort === "reviews_desc") {
      filtered.sort(function (a, b) {
        return (isNum(b.reviews) ? b.reviews : 0) - (isNum(a.reviews) ? a.reviews : 0);
      });
    }

    var prevVisible = resetLimit ? 0 : Math.min(state.limit - PAGE_SIZE, filtered.length);
    if (resetLimit) state.limit = PAGE_SIZE;

    state.filtered = filtered;

    if (els.count) {
      if (!products.length && !filtered.length) {
        els.count.textContent = "";
      } else if (filtered.length === products.length) {
        els.count.textContent = filtered.length.toLocaleString("ko-KR") + "개 상품";
      } else {
        els.count.textContent = filtered.length.toLocaleString("ko-KR") + "개 / 전체 " + products.length.toLocaleString("ko-KR") + "개";
      }
    }

    if (!filtered.length) {
      els.list.innerHTML =
        '<p class="state state--empty">조건에 맞는 상품이 없어요. 검색어나 카테고리를 바꿔 보세요.</p>';
      renderPagination(0, 0);
      return;
    }

    var platform = currentPlatform();
    var visible = filtered.slice(0, state.limit);

    if (resetLimit) {
      els.list.innerHTML = visible.map(function (p, i) { return cardHtml(p, platform, i); }).join("");
    } else {
      var next = filtered.slice(prevVisible, state.limit);
      if (next.length) {
        els.list.insertAdjacentHTML("beforeend", next.map(function (p) { return cardHtml(p, platform, -1); }).join(""));
      }
    }
    renderPagination(visible.length, filtered.length);
  }

  /* ---------- 상품 카드 ---------- */
  function cardHtml(product, platform, index) {
    var name = product.name || "";
    var pct = discountPct(product);
    var origPrice = isNum(product.originalPrice) ? product.originalPrice : null;
    var hasOrig = origPrice !== null && isNum(product.price) && origPrice > product.price;
    var imgOk = isSafeHttpUrl(product.imageUrl);
    var eager = typeof index === "number" && index >= 0 && index < EAGER_IMAGE_COUNT;
    var imgLoadAttrs = eager
      ? ' loading="eager" fetchpriority="high" decoding="async"'
      : ' loading="lazy" decoding="async"';
    var chartId = esc(product.id);

    /* 이미지 / 플레이스홀더 — 사진을 누르면 가격 추이 모달이 열린다 */
    var mediaHtml =
      '<button type="button" class="card__media' + (imgOk ? "" : " is-fallback") + '" data-chart="' + chartId + '" ' +
        'aria-label="' + esc(name) + ' 가격 추이 보기">' +
        (imgOk
          ? '<img class="card__img"' + imgLoadAttrs + ' referrerpolicy="no-referrer" src="' + esc(product.imageUrl.trim()) + '" alt="' + esc(name) + '">'
          : "") +
        '<span class="card__thumb-fallback" aria-hidden="true">' + BAG_SVG + "<span>" + esc(platform.name) + "</span></span>" +
        badgesHtml(product, pct) +
      "</button>";

    /* 평점 · 리뷰 · 카테고리 */
    var ratingHtml = "";
    if (isNum(product.rating) && product.rating > 0) {
      ratingHtml =
        '<span class="card__rating" aria-label="평점 ' + esc(product.rating) + (isNum(product.reviews) ? ", 리뷰 " + esc(product.reviews) + "개" : "") + '">' +
          '<span class="card__star" aria-hidden="true">★</span>' + esc(product.rating.toFixed(1)) +
          (isNum(product.reviews) && product.reviews > 0 ? " <em>(" + esc(formatCount(product.reviews)) + ")</em>" : "") +
        "</span>";
    }
    var catHtml = product.category ? '<span class="card__cat">' + esc(product.category) + "</span>" : "";
    var metaHtml = (ratingHtml || catHtml) ? '<div class="card__meta">' + ratingHtml + catHtml + "</div>" : "";

    /* 가격 */
    var priceHtml = '<div class="card__price">';
    if (hasOrig) {
      priceHtml += '<div class="card__price-top">' +
        (pct > 0 ? '<span class="card__pct">' + esc(pct) + "%</span>" : "") +
        '<span class="card__was">' + esc(formatWon(origPrice)) + "</span>" +
      "</div>";
    }
    priceHtml += '<strong class="card__now">' + (isNum(product.price) ? esc(formatWon(product.price)) : "가격 확인 중") + "</strong></div>";

    /* 연결하기 — 누르면 가격 추이 모달(그래프 + 구매처 이동 버튼)이 열린다 */
    var connectHtml =
      '<button type="button" class="card__connect" data-chart="' + chartId + '" ' +
        'aria-label="' + esc(name) + ' 가격 추이 보고 구매처로 연결하기">연결하기 <span aria-hidden="true">↗</span></button>';

    return (
      '<article class="card" data-id="' + chartId + '">' +
        mediaHtml +
        '<div class="card__body">' +
          '<h3 class="card__name"><button type="button" class="card__name-btn" data-chart="' + chartId + '" title="' + esc(name) + '">' + esc(name) + "</button></h3>" +
          metaHtml +
          priceHtml +
          '<div class="card__foot">' + connectHtml + "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function badgesHtml(product, pct) {
    var out = "";
    if (pct > 0) out += '<span class="badge badge--pct">' + esc(pct) + "% 할인</span>";
    if (product.ship) out += '<span class="badge badge--ship">' + esc(product.ship) + "</span>";
    if (product.priceFrom && PRICE_FROM_LABEL[product.priceFrom]) {
      out += '<span class="badge">' + esc(PRICE_FROM_LABEL[product.priceFrom]) + "</span>";
    }
    return out ? '<span class="card__badges">' + out + "</span>" : "";
  }

  /* ---------- 더보기 ---------- */
  function renderPagination(visibleCount, totalCount) {
    if (!els.pagination) return;
    if (!totalCount) { els.pagination.innerHTML = ""; return; }
    if (visibleCount < totalCount) {
      els.pagination.innerHTML =
        '<button type="button" class="more-btn" data-more="1">더보기 <em>' +
          visibleCount.toLocaleString("ko-KR") + " / " + totalCount.toLocaleString("ko-KR") + "</em></button>";
    } else if (totalCount > PAGE_SIZE) {
      els.pagination.innerHTML =
        '<p class="pagination__end">모두 ' + totalCount.toLocaleString("ko-KR") + "개 상품을 봤어요</p>";
    } else {
      els.pagination.innerHTML = "";
    }
  }

  /* ---------- 3개월 가격 추이 모달 (그래프 + 구매처 연결 버튼) ---------- */
  function openChart(productId) {
    var product = state.byId[productId];
    if (!product || !els.modal) return;
    var hist = validHistory(product);
    if (!hist.length) return;

    var platform = currentPlatform();
    var current = isNum(product.price) ? product.price : hist[hist.length - 1][1];
    var single = hist.length < 2;

    els.chartPlatform.textContent = platform.name + (single ? " · 가격 추이" : " · 최근 3개월 가격 추이");
    els.chartTitle.textContent = product.name || "";

    if (single) {
      var firstDate = formatFullDate(hist[0][0]);
      els.chartStats.className = "chart-stats chart-stats--single";
      els.chartStats.innerHTML =
        '<div class="stat stat--current"><span class="stat__label">현재가</span><strong>' + esc(formatWon(current)) + "</strong><small>" + esc(firstDate) + " 기준</small></div>";
      els.chartBox.innerHTML = singlePointSvg(hist[0], current);
      els.chartNote.textContent =
        "가격 기록 1일차 · " + firstDate + " 첫 기록 · 다음 수집부터 가격 흐름이 이어져요. 수집 시점 가격 기준이라 실제 결제 금액과 다를 수 있어요.";
    } else {
      var maxEntry = hist[0], minEntry = hist[0];
      for (var i = 1; i < hist.length; i++) {
        if (hist[i][1] > maxEntry[1]) maxEntry = hist[i];
        if (hist[i][1] < minEntry[1]) minEntry = hist[i];
      }
      var lastEntry = hist[hist.length - 1];

      els.chartStats.className = "chart-stats";
      els.chartStats.innerHTML =
        '<div class="stat"><span class="stat__label">3개월 최고가</span><strong>' + esc(formatWon(maxEntry[1])) + "</strong><small>" + esc(formatFullDate(maxEntry[0])) + "</small></div>" +
        '<div class="stat"><span class="stat__label">3개월 최저가</span><strong>' + esc(formatWon(minEntry[1])) + "</strong><small>" + esc(formatFullDate(minEntry[0])) + "</small></div>" +
        '<div class="stat stat--current"><span class="stat__label">현재가</span><strong>' + esc(formatWon(current)) + "</strong><small>" + esc(formatFullDate(lastEntry[0])) + " 기준</small></div>";

      els.chartBox.innerHTML = chartSvg(hist, current);

      els.chartNote.textContent =
        "총 " + hist.length + "일 기록 · " + formatFullDate(hist[0][0]) + " ~ " + formatFullDate(lastEntry[0]) +
        " · 수집 시점 가격 기준이라 실제 결제 금액과 다를 수 있어요.";
    }

    updateChartCta(product, platform);

    state.lastFocus = document.activeElement;
    els.modal.hidden = false;
    document.body.classList.add("modal-open");
    var closeBtn = els.modal.querySelector(".modal__close");
    if (closeBtn) closeBtn.focus();
  }

  /* 모달 하단 CTA — 해당 상품의 실제 제휴/파트너스 주소로 새 창 연결 */
  function updateChartCta(product, platform) {
    if (!els.chartCta) return;
    if (isSafeHttpUrl(product.url)) {
      els.chartCta.setAttribute("href", product.url.trim());
      els.chartCta.setAttribute("target", "_blank");
      els.chartCta.setAttribute("rel", "sponsored nofollow noopener");
      els.chartCta.removeAttribute("aria-disabled");
      els.chartCta.innerHTML =
        esc(platform.name) + '에서 보기 <span aria-hidden="true">↗</span>' +
        '<span class="sr-only"> (새 창으로 열림)</span>';
      els.chartCta.hidden = false;
      if (els.chartCtaNote) els.chartCtaNote.hidden = false;
    } else {
      els.chartCta.removeAttribute("href");
      els.chartCta.setAttribute("aria-disabled", "true");
      els.chartCta.textContent = "연결 가능한 주소가 없어요";
      els.chartCta.hidden = false;
      if (els.chartCtaNote) els.chartCtaNote.hidden = true;
    }
  }

  /* 기록이 1점뿐인 상품: 현재가 단일 포인트를 깔끔하게 보여 주는 그래프 */
  function singlePointSvg(entry, currentPrice) {
    var W = 640, H = 270, L = 74, R = 18, T = 16, B = 34;
    var price = isNum(currentPrice) ? currentPrice : entry[1];
    var cy = (T + (H - T - B) / 2).toFixed(1);
    var cx = ((L + W - R) / 2).toFixed(1);
    var day = formatFullDate(entry[0]);

    return (
      '<svg class="chart-svg" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="현재 가격 단일 기록 그래프">' +
        '<line class="grid" x1="' + L + '" y1="' + cy + '" x2="' + (W - R) + '" y2="' + cy + '"/>' +
        '<text class="axis-label" x="' + (L - 8) + '" y="' + (Number(cy) + 4).toFixed(1) + '" text-anchor="end">' + esc(formatWon(Math.round(price))) + "</text>" +
        '<line class="line-dashed" x1="' + L + '" y1="' + cy + '" x2="' + (W - R) + '" y2="' + cy + '"/>' +
        '<circle class="dot dot--last" cx="' + cx + '" cy="' + cy + '" r="5.5"/>' +
        '<text class="dot-label" x="' + cx + '" y="' + (Number(cy) - 16).toFixed(1) + '" text-anchor="middle">' + esc(formatWon(Math.round(price))) + "</text>" +
        '<text class="axis-label" x="' + L + '" y="' + (H - 10) + '" text-anchor="start">' + esc(day) + "</text>" +
        '<text class="axis-label" x="' + (W - R) + '" y="' + (H - 10) + '" text-anchor="end">오늘</text>' +
      "</svg>"
    );
  }

  function closeChart() {
    if (!els.modal || els.modal.hidden) return;
    els.modal.hidden = true;
    document.body.classList.remove("modal-open");
    if (state.lastFocus && typeof state.lastFocus.focus === "function") {
      state.lastFocus.focus();
    }
    state.lastFocus = null;
  }

  function chartSvg(hist, currentPrice) {
    var W = 640, H = 270, L = 74, R = 18, T = 16, B = 34;
    var innerW = W - L - R, innerH = H - T - B;

    var prices = hist.map(function (h) { return h[1]; });
    if (isNum(currentPrice)) prices.push(currentPrice);
    var dataMin = Math.min.apply(null, prices);
    var dataMax = Math.max.apply(null, prices);
    var padY = dataMax === dataMin ? Math.max(1, Math.round(dataMax * 0.02)) : Math.max(1, Math.round((dataMax - dataMin) * 0.08));
    var yMax = dataMax + padY;
    var yMin = Math.max(0, dataMin - padY);
    if (yMin === yMax) yMax = yMin + 1;

    var t0 = hist[0][2], t1 = hist[hist.length - 1][2];
    var span = t1 - t0 || 1;

    function xOf(t) { return L + ((t - t0) / span) * innerW; }
    function yOf(v) { return T + ((yMax - v) / (yMax - yMin)) * innerH; }

    var pts = hist.map(function (h) { return [xOf(h[2]), yOf(h[1])]; });
    var line = pts.map(function (p, i) {
      return (i === 0 ? "M" : "L") + p[0].toFixed(1) + " " + p[1].toFixed(1);
    }).join(" ");
    var area = line + " L " + pts[pts.length - 1][0].toFixed(1) + " " + (T + innerH) +
      " L " + pts[0][0].toFixed(1) + " " + (T + innerH) + " Z";

    var svg = '<svg class="chart-svg" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="최근 3개월 가격 추이 꺾은선 그래프">';

    /* 가로 눈금 3개 (최고·중간·최저) */
    var ticks = [yMax, (yMax + yMin) / 2, yMin];
    ticks.forEach(function (v) {
      var y = yOf(v);
      svg += '<line class="grid" x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y.toFixed(1) + '"/>';
      svg += '<text class="axis-label" x="' + (L - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end">' + esc(formatWon(Math.round(v))) + "</text>";
    });

    /* 영역 + 선 */
    svg += '<path class="area" d="' + area + '"/>';
    svg += '<path class="line" d="' + line + '"/>';

    /* 점: 기록이 적을 때만 전부, 많으면 마지막 점만 */
    if (pts.length <= 45) {
      for (var i = 0; i < pts.length - 1; i++) {
        svg += '<circle class="dot" cx="' + pts[i][0].toFixed(1) + '" cy="' + pts[i][1].toFixed(1) + '" r="2.2"/>';
      }
    }
    var lastPt = pts[pts.length - 1];
    svg += '<circle class="dot dot--last" cx="' + lastPt[0].toFixed(1) + '" cy="' + lastPt[1].toFixed(1) + '" r="4.6"/>';

    /* x축 날짜: 시작 · 중간 · 끝 */
    var firstDay = hist[0][0], lastDay = hist[hist.length - 1][0];
    svg += '<text class="axis-label" x="' + L + '" y="' + (H - 10) + '" text-anchor="start">' + esc(formatFullDate(firstDay)) + "</text>";
    svg += '<text class="axis-label" x="' + (W - R) + '" y="' + (H - 10) + '" text-anchor="end">' + esc(formatFullDate(lastDay)) + "</text>";
    if (hist.length >= 3 && t1 > t0) {
      var midDay = hist[Math.floor((hist.length - 1) / 2)][0];
      if (midDay !== firstDay && midDay !== lastDay) {
        svg += '<text class="axis-label" x="' + ((L + W - R) / 2).toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle">' + esc(formatShortDate(midDay)) + "</text>";
      }
    }

    svg += "</svg>";
    return svg;
  }

  /* ---------- 이벤트 ---------- */
  function bindEvents() {
    if (els.tabs) {
      els.tabs.addEventListener("click", function (ev) {
        var btn = ev.target.closest ? ev.target.closest(".platform-tab") : null;
        if (!btn) return;
        selectPlatform(btn.getAttribute("data-platform"), false);
      });
      els.tabs.addEventListener("keydown", function (ev) {
        var keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
        if (keys.indexOf(ev.key) === -1) return;
        var btn = ev.target.closest ? ev.target.closest(".platform-tab") : null;
        if (!btn) return;
        ev.preventDefault();
        var buttons = Array.prototype.slice.call(els.tabs.querySelectorAll(".platform-tab"));
        var idx = buttons.indexOf(btn);
        if (idx === -1) return;
        var next = idx;
        if (ev.key === "ArrowLeft") next = (idx - 1 + buttons.length) % buttons.length;
        if (ev.key === "ArrowRight") next = (idx + 1) % buttons.length;
        if (ev.key === "Home") next = 0;
        if (ev.key === "End") next = buttons.length - 1;
        selectPlatform(buttons[next].getAttribute("data-platform"), true);
      });
    }

    if (els.chips) {
      els.chips.addEventListener("click", function (ev) {
        var chip = ev.target.closest ? ev.target.closest(".chip") : null;
        if (!chip) return;
        state.category = chip.getAttribute("data-category");
        Array.prototype.forEach.call(els.chips.querySelectorAll(".chip"), function (c) {
          c.setAttribute("aria-pressed", c === chip ? "true" : "false");
        });
        applyFilters(true);
      });
    }

    if (els.search) {
      var onSearch = debounce(function () {
        state.query = els.search.value;
        applyFilters(true);
      }, 110);
      els.search.addEventListener("input", onSearch);
    }

    if (els.sort) {
      els.sort.addEventListener("change", function () {
        state.sort = els.sort.value;
        applyFilters(true);
      });
    }

    if (els.pagination) {
      els.pagination.addEventListener("click", function (ev) {
        var btn = ev.target.closest ? ev.target.closest("[data-more]") : null;
        if (!btn) return;
        state.limit += PAGE_SIZE;
        applyFilters(false);
      });
    }

    if (els.list) {
      els.list.addEventListener("click", function (ev) {
        var retry = ev.target.closest ? ev.target.closest(".state__retry") : null;
        if (retry) {
          var rid = retry.getAttribute("data-retry");
          if (rid === "meta") { location.reload(); return; }
          loadPlatform(rid || state.platform, true);
          return;
        }
        var chartBtn = ev.target.closest ? ev.target.closest("[data-chart]") : null;
        if (chartBtn) {
          openChart(chartBtn.getAttribute("data-chart"));
        }
      });
      /* 이미지 로드 실패 시 플레이스홀더로 전환 (error 는 버블링되지 않아 캡처 사용) */
      els.list.addEventListener("error", function (ev) {
        var img = ev.target;
        if (img && img.classList && img.classList.contains("card__img")) {
          var media = img.closest ? img.closest(".card__media") : null;
          if (media) media.classList.add("is-fallback");
        }
      }, true);
    }

    if (els.modal) {
      els.modal.addEventListener("click", function (ev) {
        var closer = ev.target.closest ? ev.target.closest("[data-close]") : null;
        if (closer) closeChart();
      });
      document.addEventListener("keydown", function (ev) {
        if (els.modal.hidden) return;
        if (ev.key === "Escape") {
          ev.preventDefault();
          closeChart();
          return;
        }
        if (ev.key === "Tab") {
          var focusables = Array.prototype.slice.call(
            els.modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
          ).filter(function (el) { return !el.disabled && el.offsetParent !== null; });
          if (!focusables.length) return;
          var first = focusables[0], last = focusables[focusables.length - 1];
          if (ev.shiftKey && document.activeElement === first) {
            ev.preventDefault(); last.focus();
          } else if (!ev.shiftKey && document.activeElement === last) {
            ev.preventDefault(); first.focus();
          }
        }
      });
    }
  }

  /* ---------- 시작 ---------- */
  function init() {
    bindEvents();

    fetch("data/meta.json", { cache: "no-cache" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (meta) {
        state.meta = meta;
        applyMeta();

        var hash = (location.hash || "").replace(/^#\/?/, "").split(/[?&/]/)[0];
        var initial = getPlatform(hash) ? hash : (getPlatform(DEFAULT_PLATFORM) ? DEFAULT_PLATFORM : ((meta.platforms || [])[0] || {}).id);
        state.platform = null;
        renderTabs();
        if (initial) {
          selectPlatform(initial, false);
        } else {
          showError(DEFAULT_PLATFORM, new Error("플랫폼 정보가 없습니다"));
        }
      })
      .catch(function (err) {
        if (els.total) els.total.textContent = "상품 정보를 불러오지 못했어요";
        if (els.list) {
          els.list.innerHTML =
            '<p class="state state--error">사이트 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.<br>' +
            "<small>" + esc(err && err.message ? err.message : String(err)) + "</small><br>" +
            '<button type="button" class="state__retry" data-retry="meta">다시 불러오기</button></p>';
        }
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
