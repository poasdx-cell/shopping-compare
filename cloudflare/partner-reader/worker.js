/**
 * 뚝뚝 쇼핑 · ddukdduk-partner D1 읽기 전용 Workers API (cloudflare/partner-reader/worker.js)
 * ---------------------------------------------------------------------------
 * 기존 ddukdduk-partner Worker와 DB 스키마는 그대로 두고, Cloudflare D1
 * `ddukdduk-partner` 의 `products_one` 테이블을 읽기 전용(SELECT)으로만 읽어
 * 1시간(3600초) 엣지 캐시(Cache API)로 제공하는 전용 공개 읽기 Worker 입니다.
 *
 * 엔드포인트
 *   GET /api/meta
 *        → 플랫폼(shop)별 hidden=0 상품 수 + max(updated)
 *   GET /api/products?shop=coupang&q=&category=&sort=default|price_asc|pct_desc|reviews_desc&page=1&limit=24
 *        → hidden=0 상품 조회 (soldout 포함, low_price/low_date 포함, lists 파싱)
 *   GET /api/products/:shop/:pid/history
 *        → history 컬럼을 유연하게 파싱해 최근 90일 [[YYYY-MM-DD, price], ...] 날짜 오름차순
 *
 * 규칙
 *   - SQL 은 SELECT 만 사용하며, 모든 값은 ? 바인딩으로만 전달합니다(문자열 조합 없음).
 *   - 응답은 caches.default 에 1시간(3600초) 캐시하고
 *     Cache-Control: public, max-age=3600, s-maxage=3600 을 붙입니다.
 *   - 응답 캐시 키는 shop·q·category·sort·page·limit 만 남긴 정규화 URL 입니다.
 *   - 플랫폼(shop)별 상품 목록(hidden=0)은 내부 데이터셋 캐시에 1시간 보관하므로,
 *     검색·정렬·페이징이 여러 번 있어도 D1 은 1시간에 한 번만 읽습니다.
 */

const SHOPS = [
  {
    id: 'coupang',
    name: '쿠팡',
    color: '#e5432f',
    disclosure: '이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.',
  },
  {
    id: 'olive',
    name: '올리브영',
    color: '#7aa32a',
    disclosure: '이 포스팅은 올리브영 쇼핑 큐레이터 활동의 일환으로, 구매 시 일정 금액의 수수료를 제공받습니다.',
  },
  {
    id: 'toss',
    name: '토스쇼핑',
    color: '#3182f6',
    disclosure: '이 포스팅은 토스쇼핑 쉐어링크 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다.',
  },
  {
    id: 'naver',
    name: '네이버쇼핑',
    color: '#03c75a',
    disclosure: '이 포스팅은 네이버 쇼핑커넥트 활동의 일환으로, 구매 시 일정 수수료를 제공받습니다.',
  },
];

const SHOP_IDS = SHOPS.map(function (s) { return s.id; });

const CACHE_SECONDS = 3600;
const CACHE_HEADER = 'public, max-age=3600, s-maxage=3600';
const CACHE_NONE = 'no-store';

const HISTORY_DAYS = 90;
const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;
const MAX_PAGE = 10000;
const MAX_Q_LEN = 80;
const MAX_CATEGORY_LEN = 60;
const MAX_PID_LEN = 200;

// 정렬: 사용자 값 → 고정 키 (화이트리스트 외 값은 default)
const SORT_KEYS = ['default', 'price_asc', 'pct_desc', 'reviews_desc'];

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const DEFAULT_ALLOWED_ORIGINS = [
  'https://poasdx-cell.github.io', // GitHub Pages 라이브
  'https://shopping-compare.pages.dev', // Cloudflare Pages(선택)
  'https://*.shopping-compare.pages.dev', // Pages 미리보기 배포
  'http://localhost:8787',
  'http://localhost:8788',
  'http://127.0.0.1:8787',
  'http://127.0.0.1:8788',
];

// 읽기 전용 SELECT 3개 — 모든 값은 ? 바인딩
const SQL_META =
  'SELECT shop, COUNT(*) AS cnt, MAX(updated) AS max_updated ' +
  'FROM products_one WHERE hidden = 0 GROUP BY shop';

const SQL_PRODUCTS =
  'SELECT shop, pid, name, image, link, price, orig_price, low_price, low_date, ' +
  'updated, rating, reviews, soldout, lists ' +
  'FROM products_one WHERE shop = ? AND hidden = 0';

const SQL_HISTORY =
  'SELECT history FROM products_one WHERE shop = ? AND pid = ? AND hidden = 0 LIMIT 1';

// ---------------------------------------------------------------------------
// 공통 도우미
// ---------------------------------------------------------------------------

function isFiniteNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return isFinite(value) ? value : null;
  if (typeof value === 'string') {
    var t = value.replace(/,/g, '').trim();
    if (!t) return null;
    var n = Number(t);
    return isFinite(n) ? n : null;
  }
  return null;
}

function toIntOrNull(value) {
  var n = toNumberOrNull(value);
  if (n === null) return null;
  return Math.round(n);
}

function toPriceOrNull(value) {
  var n = toNumberOrNull(value);
  if (n === null || n < 0) return null;
  return Math.round(n);
}

function cleanStr(value) {
  if (typeof value === 'string') {
    var t = value.trim();
    return t ? t : null;
  }
  return null;
}

function intParam(value, def, min, max) {
  var n = parseInt(value, 10);
  if (!isFinite(n)) return def;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function isValidShop(value) {
  return SHOP_IDS.indexOf(value) !== -1;
}

function normalizeSort(value) {
  var v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SORT_KEYS.indexOf(v) !== -1 ? v : 'default';
}

/** 검색어·카테고리 문자열을 최대 길이(글자 수)로 자릅니다. */
function trimText(value, maxLen) {
  var t = typeof value === 'string' ? value.trim() : '';
  if (!t) return '';
  var arr = Array.from(t);
  if (arr.length > maxLen) arr = arr.slice(0, maxLen);
  return arr.join('');
}

/** 타임스탬프(ms/s) → KST 'YYYY-MM-DD' */
function kstDateFromMillis(millis) {
  var ms = millis > 1e11 ? millis : millis * 1000;
  // KST = UTC+9 고정 오프셋(서머타임 없음)
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function todayKst() {
  return kstDateFromMillis(Date.now());
}

function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var y = Number(s.slice(0, 4));
  var m = Number(s.slice(5, 7));
  var d = Number(s.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  var dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function addDays(isoDate, delta) {
  var y = Number(isoDate.slice(0, 4));
  var m = Number(isoDate.slice(5, 7));
  var d = Number(isoDate.slice(8, 10));
  var dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

/** '20261229' / '2026-12-29' / '2026-12-29T...' / epoch → 'YYYY-MM-DD' | null */
function normalizeDate(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && isFinite(value)) {
    if (value >= 19000101 && value <= 29991231) {
      value = String(Math.floor(value));
    } else if (value > 1e11) {
      return kstDateFromMillis(value);
    } else if (value > 1e9) {
      return kstDateFromMillis(value * 1000);
    } else {
      return null;
    }
  }
  if (typeof value !== 'string') return null;
  var s = value.trim();
  if (!s) return null;
  var m = s.match(/^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})(?:$|[T\s])/);
  if (m) {
    var iso = m[1] + '-' + m[2] + '-' + m[3];
    return isIsoDate(iso) ? iso : null;
  }
  var parsed = Date.parse(s);
  if (!isNaN(parsed)) return kstDateFromMillis(parsed);
  return null;
}

/** '20261229' 같은 updated 값 → 원본 문자열과 보기용 날짜 */
function normalizeUpdated(value) {
  if (value === null || value === undefined) return null;
  var raw = String(value).trim();
  return raw ? raw : null;
}

/** http(s) URL 만 통과 */
function safeHttpUrl(value) {
  var s = cleanStr(value);
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) return null;
  return s;
}

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

function getAllowedOrigins(env) {
  var raw = env && typeof env.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS.trim() : '';
  if (!raw) return DEFAULT_ALLOWED_ORIGINS;
  var list = raw.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return !!s; });
  return list.length ? list : DEFAULT_ALLOWED_ORIGINS;
}

function originMatches(origin, pattern) {
  if (pattern === '*') return true;
  if (pattern === origin) return true;
  if (pattern.indexOf('*') === -1) return false;
  var escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp('^' + escaped + '$').test(origin);
}

function getCorsHeaders(request, env) {
  var headers = { 'Vary': 'Origin' };
  var origin = request.headers.get('Origin');
  if (!origin) return headers;
  var allowed = getAllowedOrigins(env);
  for (var i = 0; i < allowed.length; i++) {
    if (originMatches(origin, allowed[i])) {
      headers['Access-Control-Allow-Origin'] = origin;
      break;
    }
  }
  return headers;
}

function buildHeaders(request, env, extra) {
  var headers = Object.assign({}, BASE_HEADERS, getCorsHeaders(request, env));
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) headers[keys[i]] = extra[keys[i]];
  }
  return headers;
}

function jsonResponse(request, env, body, status, cacheControl, extraHeaders) {
  var extra = Object.assign({}, extraHeaders || {}, {
    'Cache-Control': cacheControl || CACHE_NONE,
  });
  var headers = buildHeaders(request, env, extra);
  return new Response(JSON.stringify(body), { status: status || 200, headers: headers });
}

function preflightResponse(request, env) {
  var headers = Object.assign({}, getCorsHeaders(request, env), {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers: headers });
}

function methodNotAllowed(request, env, allow) {
  return jsonResponse(request, env, {
    ok: false,
    error: 'method_not_allowed',
    message: 'GET 요청만 지원합니다.',
  }, 405, CACHE_NONE, { 'Allow': allow });
}

// ---------------------------------------------------------------------------
// 이미지 썸네일 최적화 (scripts/import_ddukdduk.py 와 같은 규칙)
//   · 올리브영: .../uploads/images/goods/10/... → .../goods/400/10/...  (400×400)
//   · 네이버쇼핑: shop-phinf.pstatic.net 원본 주소 + ?type=f300 (300×300)
//   · 토스쇼핑: image-optimize/width=720,quality=75/ → width=360,quality=70/
// ---------------------------------------------------------------------------

var OLIVE_IMAGE_PREFIX = 'https://image.oliveyoung.co.kr/uploads/images/goods/';
var OLIVE_THUMB_SIZE = '400';
var NAVER_IMAGE_HOST = 'shop-phinf.pstatic.net';
var NAVER_IMAGE_TYPE = 'f300';
var TOSS_IMAGE_MARKER = 'resources-fe.toss.im/image-optimize/';
var TOSS_IMAGE_PARAMS = 'width=360,quality=70';
var TOSS_IMAGE_RE = /(image-optimize\/)width=\d+(?:,quality=\d+)?\//;

function optimizeOliveImage(url) {
  if (typeof url !== 'string') return null;
  var u = url.trim();
  if (!u) return null;
  if (u.indexOf(OLIVE_IMAGE_PREFIX) !== 0) return u;
  var rest = u.slice(OLIVE_IMAGE_PREFIX.length);
  var head = rest.split('/')[0];
  if (/^\d{3}$/.test(head)) return u; // 이미 400·550 등 크기 경로
  return OLIVE_IMAGE_PREFIX + OLIVE_THUMB_SIZE + '/' + rest;
}

function optimizeNaverImage(url) {
  if (typeof url !== 'string') return null;
  var u = url.trim();
  if (!u) return null;
  var parsed;
  try {
    parsed = new URL(u);
  } catch (err) {
    return u;
  }
  if (parsed.hostname.toLowerCase() !== NAVER_IMAGE_HOST) return u;
  var type = parsed.searchParams.get('type');
  if (type === 'f300' || type === 'f200') return u;
  parsed.searchParams.delete('type');
  parsed.searchParams.append('type', NAVER_IMAGE_TYPE);
  return parsed.toString();
}

function optimizeTossImage(url) {
  if (typeof url !== 'string') return null;
  var u = url.trim();
  if (!u) return null;
  if (u.indexOf(TOSS_IMAGE_MARKER) === -1) return u;
  return u.replace(TOSS_IMAGE_RE, '$1' + TOSS_IMAGE_PARAMS + '/');
}

function optimizeImage(shop, image) {
  var u = safeHttpUrl(image);
  if (!u) return null;
  if (shop === 'olive') return optimizeOliveImage(u);
  if (shop === 'naver') return optimizeNaverImage(u);
  if (shop === 'toss') return optimizeTossImage(u);
  return u;
}

// ---------------------------------------------------------------------------
// lists 컬럼 파싱 (카테고리·배지)
//   실제 값 예: "로켓프레시 두부#9,API 식품#36,API 헬스/건강식품#29"
//               "많이 본 가구/인테리어#10" / "하루특가#119" / "바디케어" / "스킨케어,더모 코스메틱"
//   JSON 배열·객체 형태도 방어적으로 처리합니다.
// ---------------------------------------------------------------------------

var LIST_SHIP_ONLY_RE = /^(로켓프레시|로켓배송|로켓와우)$/;
var LIST_SHIP_PREFIX_RE = /^(로켓프레시|로켓배송|로켓와우)\s+/;
var LIST_PREFIX_RE = /^(?:API|많이\s*본|많이\s*구매한|많이\s*찾는|많이\s*담은|급상승|인기|베스트|신상품|신규|추천)\s+/i;
var LIST_RANK_RE = /^(.*?)\s*#\s*(\d+)\s*$/;

function parseLists(raw) {
  var items = [];

  function addItem(label, rank) {
    if (label === null || label === undefined) return;
    var name = String(label).replace(/\s+/g, ' ').trim();
    if (!name) return;
    var r = toIntOrNull(rank);
    if (r !== null && r < 0) r = null;
    items.push({ name: name, rank: r });
  }

  function addStringEntry(entry) {
    var s = String(entry).trim();
    if (!s) return;
    var m = s.match(LIST_RANK_RE);
    if (m) addItem(m[1], m[2]);
    else addItem(s, null);
  }

  function walk(value, depth) {
    if (depth > 4 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) {
        var it = value[i];
        if (it === null || it === undefined) continue;
        if (typeof it === 'string') {
          addStringEntry(it);
        } else if (typeof it === 'object') {
          var label = it.name !== undefined ? it.name
            : (it.label !== undefined ? it.label
              : (it.title !== undefined ? it.title
                : (it.category !== undefined ? it.category : it.list)));
          if (label !== undefined && label !== null && typeof label !== 'object') {
            var rank = it.rank !== undefined ? it.rank
              : (it.position !== undefined ? it.position : it.order);
            addItem(label, rank);
          } else {
            walk(it, depth + 1);
          }
        }
      }
      return;
    }
    if (typeof value === 'object') {
      // {"lists": [...]} 같은 컨테이너
      var containerKeys = ['lists', 'items', 'list', 'data'];
      for (var c = 0; c < containerKeys.length; c++) {
        var ck = containerKeys[c];
        if (Object.prototype.hasOwnProperty.call(value, ck) && value[ck] !== null && typeof value[ck] === 'object') {
          walk(value[ck], depth + 1);
          return;
        }
      }
      // {"category": "...", "name": ...} 형태
      var catLabel = value.category !== undefined ? value.category
        : (value.name !== undefined ? value.name
          : (value.label !== undefined ? value.label : value.title));
      if (catLabel !== undefined && catLabel !== null && typeof catLabel !== 'object') {
        addItem(catLabel, value.rank !== undefined ? value.rank : value.position);
      }
      return;
    }
    if (typeof value === 'string') {
      var s = value.trim();
      if (!s) return;
      if (s.charAt(0) === '[' || s.charAt(0) === '{') {
        try {
          var parsed = JSON.parse(s);
          walk(parsed, depth + 1);
          return;
        } catch (err) {
          // JSON 이 아니면 아래 문자열 파싱으로
        }
      }
      var parts = s.split(/[,;\n]+/);
      for (var j = 0; j < parts.length; j++) addStringEntry(parts[j]);
    }
  }

  walk(raw, 0);
  return items;
}

/** 목록 이름 → 접두어를 뗀 카테고리 후보 + 배송 표시 */
function cleanListLabel(name) {
  var s = String(name || '').trim();
  var ship = null;
  var m = s.match(LIST_SHIP_PREFIX_RE);
  if (m) {
    ship = m[1];
    s = s.slice(m[0].length).trim();
  } else if (LIST_SHIP_ONLY_RE.test(s)) {
    ship = s;
    s = '';
  }
  for (var k = 0; k < 3; k++) {
    var before = s;
    s = s.replace(LIST_PREFIX_RE, '').trim();
    if (s === before) break;
  }
  if (LIST_SHIP_ONLY_RE.test(s)) {
    ship = ship || s;
    s = '';
  }
  return { text: s, ship: ship };
}

function parseProductLists(raw) {
  var items = parseLists(raw);
  var categories = [];
  var badges = [];
  var seenCats = {};
  var ship = null;

  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    var badge = item.rank !== null ? item.name + ' #' + item.rank : item.name;
    if (badges.indexOf(badge) === -1) badges.push(badge);
    var cleaned = cleanListLabel(item.name);
    if (cleaned.ship && !ship) ship = cleaned.ship;
    if (cleaned.text) {
      var cat = cleaned.text;
      if (!Object.prototype.hasOwnProperty.call(seenCats, cat)) {
        seenCats[cat] = true;
        categories.push(cat);
      }
    }
  }

  return {
    lists: items,
    categories: categories,
    category: categories.length ? categories[0] : null,
    badges: badges,
    ship: ship,
  };
}

// ---------------------------------------------------------------------------
// history 컬럼 파싱
//   실제 값: "20260925:11950;20260926:12680;..."  (YYYYMMDD:price;...)
//   방어 지원: [["YYYY-MM-DD", price, ...], ...] / [{date, price}] / {"YYYY-MM-DD": price}
//              / "YYYY-MM-DD:price,..." / "YYYY-MM-DD=price" / JSON 문자열
// ---------------------------------------------------------------------------

function extractHistoryPoints(raw) {
  var out = [];

  function push(rawDate, rawPrice) {
    var d = normalizeDate(rawDate);
    if (!d) return;
    var p = toPriceOrNull(rawPrice);
    if (p === null) return;
    out.push([d, p]);
  }

  function walkObject(obj, depth) {
    if (depth > 4 || !obj || typeof obj !== 'object') return;

    // 컨테이너 객체 {"history": [...]} / {"points": [...]} 등
    var containers = ['history', 'points', 'prices', 'items', 'records', 'data', 'list'];
    var usedContainer = false;
    for (var c = 0; c < containers.length; c++) {
      var ck = containers[c];
      if (Object.prototype.hasOwnProperty.call(obj, ck) && obj[ck] !== null && typeof obj[ck] === 'object') {
        walkValue(obj[ck], depth + 1);
        usedContainer = true;
      }
    }

    // 포인트 객체 {"date": "...", "price": ...}
    var dateKey = null;
    var dkeys = ['date', 'day', 'ymd', 'dt', 'ds', 'at', 't'];
    for (var di = 0; di < dkeys.length; di++) {
      var dv = obj[dkeys[di]];
      if (typeof dv === 'string' || typeof dv === 'number') {
        if (normalizeDate(dv)) { dateKey = dv; break; }
      }
    }
    if (dateKey !== null) {
      var pkeys = ['price', 'p', 'value', 'amount', 'cost', 'v', 'low'];
      var priceVal = null;
      var foundPrice = false;
      for (var pi = 0; pi < pkeys.length; pi++) {
        var pk = pkeys[pi];
        if (Object.prototype.hasOwnProperty.call(obj, pk) && obj[pk] !== null && obj[pk] !== undefined && typeof obj[pk] !== 'object') {
          priceVal = obj[pk];
          foundPrice = true;
          break;
        }
      }
      if (foundPrice) {
        push(dateKey, priceVal);
        return;
      }
      if (usedContainer) return;
    }

    if (usedContainer) return;

    // 날짜를 키로 하는 맵 {"2026-09-30": 12960} / {"2026-09-30": {price: 12960}}
    var keys = Object.keys(obj);
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      if (containers.indexOf(key) !== -1) continue;
      var kd = normalizeDate(key);
      if (!kd) continue;
      var val = obj[key];
      if (val === null || val === undefined) continue;
      if (typeof val === 'number' || typeof val === 'string') {
        push(kd, val);
      } else if (Array.isArray(val)) {
        if (val.length >= 1 && typeof val[0] !== 'object') push(kd, val[0]);
      } else if (typeof val === 'object') {
        var vp = val.price !== undefined ? val.price
          : (val.p !== undefined ? val.p
            : (val.value !== undefined ? val.value : null));
        if (vp !== null && typeof vp !== 'object') push(kd, vp);
      }
    }
  }

  function walkString(str, depth) {
    if (depth > 4) return;
    var s = String(str).trim();
    if (!s) return;
    if (s.charAt(0) === '[' || s.charAt(0) === '{') {
      try {
        walkValue(JSON.parse(s), depth + 1);
        return;
      } catch (err) {
        // JSON 이 아니면 문자열 패턴 파싱으로
      }
    }
    // "20260925:11950;20260926:12680" / "2026-09-25:11950,2026-09-26:12680"
    // "2026-09-25=11950" / "2026-09-25 11950" 모두 처리
    var re = /(\d{4}[-/.]?\d{2}[-/.]?\d{2})\s*[:=,\t ]\s*(\d+(?:\.\d+)?)/g;
    var m;
    while ((m = re.exec(s)) !== null) {
      push(m[1], m[2]);
    }
  }

  function walkValue(value, depth) {
    if (depth > 4 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) {
        var item = value[i];
        if (item === null || item === undefined) continue;
        if (Array.isArray(item)) {
          if (item.length >= 2) push(item[0], item[1]);
        } else if (typeof item === 'object') {
          walkObject(item, depth + 1);
        } else if (typeof item === 'string') {
          walkString(item, depth + 1);
        }
      }
      return;
    }
    if (typeof value === 'object') {
      walkObject(value, depth + 1);
      return;
    }
    if (typeof value === 'string') {
      walkString(value, depth + 1);
    }
  }

  walkValue(raw, 0);
  return out;
}

/** 최근 90일(기준일 포함) 날짜 오름차순 [[YYYY-MM-DD, price], ...] */
function normalizeHistory(raw, cutoff, today) {
  var points = extractHistoryPoints(raw);
  var map = {};
  for (var i = 0; i < points.length; i++) {
    var d = points[i][0];
    var p = points[i][1];
    if (!d || d < cutoff || d > today) continue;
    map[d] = p;
  }
  var dates = Object.keys(map).sort();
  var out = [];
  for (var j = 0; j < dates.length; j++) out.push([dates[j], map[dates[j]]]);
  if (out.length > HISTORY_DAYS) out = out.slice(out.length - HISTORY_DAYS);
  return out;
}

// ---------------------------------------------------------------------------
// products_one 행 → API 상품 객체
// ---------------------------------------------------------------------------

function rowToProduct(row) {
  var price = toPriceOrNull(row.price);
  var origPrice = toPriceOrNull(row.orig_price);
  var lowPrice = toPriceOrNull(row.low_price);
  var pct = null;
  if (price !== null && origPrice !== null && origPrice > price && origPrice > 0) {
    pct = Math.round(((origPrice - price) * 100) / origPrice);
  }
  var updatedRaw = normalizeUpdated(row.updated);
  var soldoutNum = toIntOrNull(row.soldout);
  var listsParsed = parseProductLists(row.lists);

  return {
    shop: row.shop,
    id: row.pid,
    name: row.name || '',
    price: price,
    originalPrice: origPrice,
    pct: pct,
    lowPrice: lowPrice,
    lowDate: normalizeDate(row.low_date),
    updated: updatedRaw,
    updatedAt: normalizeDate(updatedRaw),
    rating: toNumberOrNull(row.rating),
    reviews: toIntOrNull(row.reviews),
    soldout: soldoutNum !== null && soldoutNum !== 0,
    imageUrl: optimizeImage(row.shop, row.image),
    url: safeHttpUrl(row.link),
    category: listsParsed.category,
    categories: listsParsed.categories,
    badges: listsParsed.badges,
    lists: listsParsed.lists,
    ship: listsParsed.ship,
  };
}

// ---------------------------------------------------------------------------
// Cache API (caches.default) — 1시간 캐시
// ---------------------------------------------------------------------------

function getCache() {
  try {
    if (typeof caches !== 'undefined' && caches && caches.default) return caches.default;
  } catch (err) {
    // Cache API 를 쓸 수 없는 환경(로컬 테스트 등)은 캐시 없이 동작
  }
  return null;
}

function cacheRequest(keyUrl) {
  return new Request(keyUrl, { method: 'GET' });
}

async function cacheMatch(cache, keyUrl) {
  if (!cache) return null;
  try {
    var res = await cache.match(cacheRequest(keyUrl));
    return res || null;
  } catch (err) {
    return null;
  }
}

async function cachePutJson(cache, keyUrl, bodyObj, maxAgeSeconds) {
  if (!cache) return;
  try {
    var res = new Response(JSON.stringify(bodyObj), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=' + maxAgeSeconds + ', s-maxage=' + maxAgeSeconds,
        'X-Content-Type-Options': 'nosniff',
      },
    });
    await cache.put(cacheRequest(keyUrl), res);
  } catch (err) {
    // 캐시 저장 실패는 무시하고 응답은 그대로 반환
  }
}

/**
 * 응답 캐시 조회 → 없으면 buildFn 결과를 계산해 1시간 캐시에 저장.
 * buildFn 은 { status, body, cacheable } 를 돌려줍니다.
 */
async function cachedJson(request, env, cacheKeyUrl, buildFn) {
  var cache = getCache();

  if (cache) {
    var hit = await cacheMatch(cache, cacheKeyUrl);
    if (hit) {
      var hitText = null;
      try {
        hitText = await hit.text();
      } catch (err) {
        hitText = null;
      }
      if (hitText) {
        var hitHeaders = buildHeaders(request, env, {
          'Cache-Control': CACHE_HEADER,
          'X-Cache-Status': 'HIT',
        });
        return new Response(hitText, { status: 200, headers: hitHeaders });
      }
    }
  }

  var result = await buildFn();
  if (!result || result.status !== 200 || !result.cacheable) {
    var status = result && result.status ? result.status : 500;
    var body = result && result.body ? result.body : { ok: false, error: 'internal_error' };
    return jsonResponse(request, env, body, status, CACHE_NONE, { 'X-Cache-Status': 'BYPASS' });
  }

  var text = JSON.stringify(result.body);

  if (cache) {
    try {
      var storeHeaders = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': CACHE_HEADER,
        'X-Content-Type-Options': 'nosniff',
      };
      await cache.put(cacheRequest(cacheKeyUrl), new Response(text, { status: 200, headers: storeHeaders }));
    } catch (err) {
      // 저장 실패해도 응답은 정상 반환
    }
  }

  var missHeaders = buildHeaders(request, env, {
    'Cache-Control': CACHE_HEADER,
    'X-Cache-Status': 'MISS',
  });
  return new Response(text, { status: 200, headers: missHeaders });
}

/** 플랫폼별 상품 목록(hidden=0)을 내부 데이터셋 캐시(1시간)에 보관 */
async function loadShopProducts(env, origin, shop) {
  var cache = getCache();
  var dataKeyUrl = origin + '/__partner_reader_cache/dataset/' + encodeURIComponent(shop);

  if (cache) {
    var hit = await cacheMatch(cache, dataKeyUrl);
    if (hit) {
      try {
        var data = await hit.json();
        if (data && Array.isArray(data.products)) return data.products;
      } catch (err) {
        // 데이터셋 캐시가 깨졌으면 D1 에서 다시 읽음
      }
    }
  }

  var res = await env.DB.prepare(SQL_PRODUCTS).bind(shop).all();
  var rows = (res && res.results) ? res.results : [];
  var products = [];
  for (var i = 0; i < rows.length; i++) products.push(rowToProduct(rows[i]));

  if (cache) {
    await cachePutJson(cache, dataKeyUrl, {
      ok: true,
      shop: shop,
      count: products.length,
      products: products,
      cachedAt: new Date().toISOString(),
    }, CACHE_SECONDS);
  }

  return products;
}

// ---------------------------------------------------------------------------
// 필터·정렬
// ---------------------------------------------------------------------------

function normalizeSearchText(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function compareStr(a, b) {
  var as = a === null || a === undefined ? '' : String(a);
  var bs = b === null || b === undefined ? '' : String(b);
  if (as < bs) return -1;
  if (as > bs) return 1;
  return 0;
}

function compareNumNullLast(a, b, direction) {
  var av = typeof a === 'number' && isFinite(a) ? a : null;
  var bv = typeof b === 'number' && isFinite(b) ? b : null;
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;
  if (av === bv) return 0;
  return direction * (av < bv ? -1 : 1);
}

function buildComparator(sort) {
  if (sort === 'price_asc') {
    return function (a, b) {
      return compareNumNullLast(a.price, b.price, 1) || compareStr(a.id, b.id);
    };
  }
  if (sort === 'pct_desc') {
    return function (a, b) {
      return compareNumNullLast(a.pct, b.pct, -1) || compareStr(a.id, b.id);
    };
  }
  if (sort === 'reviews_desc') {
    return function (a, b) {
      return compareNumNullLast(a.reviews, b.reviews, -1) || compareStr(a.id, b.id);
    };
  }
  // default: 할인율(pct) 높은 순 → 리뷰 많은 순 → id 순 (null 은 뒤로)
  return function (a, b) {
    return compareNumNullLast(a.pct, b.pct, -1) ||
      compareNumNullLast(a.reviews, b.reviews, -1) ||
      compareStr(a.id, b.id);
  };
}

function buildCategoryCounts(products) {
  var counts = {};
  for (var i = 0; i < products.length; i++) {
    var cats = products[i].categories || [];
    for (var j = 0; j < cats.length; j++) {
      var c = cats[j];
      if (!c) continue;
      counts[c] = (counts[c] || 0) + 1;
    }
  }
  var names = Object.keys(counts);
  var list = [];
  for (var k = 0; k < names.length; k++) list.push({ category: names[k], count: counts[names[k]] });
  list.sort(function (a, b) {
    if (b.count !== a.count) return b.count - a.count;
    return compareStr(a.category, b.category);
  });
  return list;
}

// ---------------------------------------------------------------------------
// GET /api/meta
// ---------------------------------------------------------------------------

async function handleMeta(request, env, url) {
  var cacheKeyUrl = url.origin + '/api/meta';
  return cachedJson(request, env, cacheKeyUrl, async function () {
    var res = await env.DB.prepare(SQL_META).all();
    var rows = (res && res.results) ? res.results : [];

    var counts = {};
    var updatedRaw = {};
    for (var s = 0; s < SHOPS.length; s++) {
      counts[SHOPS[s].id] = 0;
      updatedRaw[SHOPS[s].id] = null;
    }

    var total = 0;
    var latest = null;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!isValidShop(r.shop)) continue;
      var cnt = Number(r.cnt) || 0;
      counts[r.shop] = cnt;
      total += cnt;
      var upd = normalizeUpdated(r.max_updated);
      updatedRaw[r.shop] = upd;
      var iso = normalizeDate(upd);
      if (iso && (!latest || iso > latest)) latest = iso;
    }

    var platforms = SHOPS.map(function (s) {
      return {
        id: s.id,
        name: s.name,
        color: s.color,
        count: counts[s.id],
        updated: updatedRaw[s.id],
        updatedAt: normalizeDate(updatedRaw[s.id]),
        disclosure: s.disclosure,
      };
    });

    return {
      status: 200,
      cacheable: true,
      body: {
        ok: true,
        total: total,
        counts: counts,
        updated: updatedRaw,
        updatedAt: latest,
        platforms: platforms,
        historyDays: HISTORY_DAYS,
        cacheSeconds: CACHE_SECONDS,
        generatedAt: new Date().toISOString(),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// GET /api/products?shop=coupang&q=&category=&sort=&page=1&limit=24
// ---------------------------------------------------------------------------

async function handleProducts(request, env, url) {
  var params = url.searchParams;
  var shop = (params.get('shop') || '').trim().toLowerCase();
  if (!isValidShop(shop)) {
    return jsonResponse(request, env, {
      ok: false,
      error: 'invalid_shop',
      message: 'shop 은 coupang | olive | toss | naver 중 하나여야 합니다.',
    }, 400, CACHE_NONE);
  }

  var q = trimText(params.get('q'), MAX_Q_LEN);
  var category = trimText(params.get('category'), MAX_CATEGORY_LEN);
  var sort = normalizeSort(params.get('sort'));
  var limit = intParam(params.get('limit'), DEFAULT_LIMIT, 1, MAX_LIMIT);
  var page = intParam(params.get('page'), 1, 1, MAX_PAGE);
  var offset = (page - 1) * limit;

  // 정규화 캐시 키 (shop·q·category·sort·page·limit 만 사용)
  var canonical = new URL(url.origin + '/api/products');
  canonical.searchParams.set('shop', shop);
  if (q) canonical.searchParams.set('q', q);
  if (category) canonical.searchParams.set('category', category);
  canonical.searchParams.set('sort', sort);
  canonical.searchParams.set('page', String(page));
  canonical.searchParams.set('limit', String(limit));

  return cachedJson(request, env, canonical.toString(), async function () {
    var all = await loadShopProducts(env, url.origin, shop);
    var categories = buildCategoryCounts(all);

    var qNorm = normalizeSearchText(q);
    var catNeedle = normalizeSearchText(category);

    var filtered = [];
    for (var i = 0; i < all.length; i++) {
      var p = all[i];
      if (catNeedle) {
        var cats = p.categories || [];
        var catHit = false;
        for (var c = 0; c < cats.length; c++) {
          if (normalizeSearchText(cats[c]) === catNeedle) { catHit = true; break; }
        }
        if (!catHit) continue;
      }
      if (qNorm) {
        var hay = normalizeSearchText((p.name || '') + ' ' + (p.category || '') + ' ' + (p.badges || []).join(' '));
        if (hay.indexOf(qNorm) === -1) continue;
      }
      filtered.push(p);
    }

    filtered.sort(buildComparator(sort));

    var total = filtered.length;
    var sliced = filtered.slice(offset, offset + limit);

    return {
      status: 200,
      cacheable: true,
      body: {
        ok: true,
        shop: shop,
        page: page,
        limit: limit,
        total: total,
        totalPages: limit > 0 ? Math.ceil(total / limit) : 0,
        hasMore: offset + sliced.length < total,
        sort: sort,
        q: q || null,
        category: category || null,
        count: sliced.length,
        categories: categories,
        products: sliced,
        cacheSeconds: CACHE_SECONDS,
        generatedAt: new Date().toISOString(),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// GET /api/products/:shop/:pid/history
// ---------------------------------------------------------------------------

async function handleHistory(request, env, url, shopRaw, pidRaw) {
  var shop = String(shopRaw || '').trim().toLowerCase();
  if (!isValidShop(shop)) {
    return jsonResponse(request, env, {
      ok: false,
      error: 'invalid_shop',
      message: 'shop 은 coupang | olive | toss | naver 중 하나여야 합니다.',
    }, 400, CACHE_NONE);
  }
  var pid = String(pidRaw || '').trim();
  if (!pid || pid.length > MAX_PID_LEN || pid.indexOf('\u0000') !== -1) {
    return jsonResponse(request, env, {
      ok: false,
      error: 'invalid_id',
      message: '상품 id 가 비어 있거나 너무 깁니다.',
    }, 400, CACHE_NONE);
  }

  var cacheKeyUrl = url.origin + '/api/products/' + encodeURIComponent(shop) + '/' +
    encodeURIComponent(pid) + '/history';

  return cachedJson(request, env, cacheKeyUrl, async function () {
    var res = await env.DB.prepare(SQL_HISTORY).bind(shop, pid).all();
    var rows = (res && res.results) ? res.results : [];
    if (!rows.length) {
      return {
        status: 404,
        cacheable: false,
        body: {
          ok: false,
          error: 'not_found',
          message: '해당 플랫폼에 공개된 그 상품이 없습니다.',
          shop: shop,
          id: pid,
        },
      };
    }

    var today = todayKst();
    var cutoff = addDays(today, -(HISTORY_DAYS - 1));
    var history = normalizeHistory(rows[0].history, cutoff, today);

    return {
      status: 200,
      cacheable: true,
      body: {
        ok: true,
        shop: shop,
        id: pid,
        days: HISTORY_DAYS,
        from: cutoff,
        to: today,
        count: history.length,
        history: history,
        cacheSeconds: CACHE_SECONDS,
        generatedAt: new Date().toISOString(),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Worker 엔트리
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env) {
    try {
      var url = new URL(request.url);
      var path = url.pathname;
      if (path.length > 1) path = path.replace(/\/+$/, '');

      if (request.method === 'OPTIONS') return preflightResponse(request, env);

      if (path === '/api/meta') {
        if (request.method !== 'GET') return methodNotAllowed(request, env, 'GET, OPTIONS');
        return await handleMeta(request, env, url);
      }

      if (path === '/api/products') {
        if (request.method !== 'GET') return methodNotAllowed(request, env, 'GET, OPTIONS');
        return await handleProducts(request, env, url);
      }

      var histMatch = path.match(/^\/api\/products\/([^/]+)\/([^/]+)\/history$/);
      if (histMatch) {
        if (request.method !== 'GET') return methodNotAllowed(request, env, 'GET, OPTIONS');
        var shop = '';
        var pid = '';
        try {
          shop = decodeURIComponent(histMatch[1]);
          pid = decodeURIComponent(histMatch[2]);
        } catch (err) {
          return jsonResponse(request, env, {
            ok: false,
            error: 'invalid_path',
            message: '경로 인코딩이 올바르지 않습니다.',
          }, 400, CACHE_NONE);
        }
        return await handleHistory(request, env, url, shop, pid);
      }

      if (path === '/' || path === '/api') {
        return jsonResponse(request, env, {
          ok: true,
          service: 'ddukdduk-shopping-read',
          readOnly: true,
          cacheSeconds: CACHE_SECONDS,
          endpoints: [
            'GET /api/meta',
            'GET /api/products?shop=coupang&q=&category=&sort=default|price_asc|pct_desc|reviews_desc&page=1&limit=24',
            'GET /api/products/:shop/:pid/history',
          ],
        }, 200, CACHE_NONE);
      }

      return jsonResponse(request, env, {
        ok: false,
        error: 'not_found',
        message: '없는 경로입니다: ' + path,
      }, 404, CACHE_NONE);
    } catch (err) {
      var message = (err && err.message) ? String(err.message) : String(err);
      return jsonResponse(request, env, {
        ok: false,
        error: 'internal_error',
        message: message,
      }, 500, CACHE_NONE);
    }
  },
};
