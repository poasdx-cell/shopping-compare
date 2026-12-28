/**
 * 뚝뚝 쇼핑 · Cloudflare Workers + D1 API (worker.js)
 * ---------------------------------------------------------------------------
 * 기존 GitHub Pages 정적 사이트(data/*.json)는 그대로 두고, 같은 데이터를
 * D1에서 필요한 만큼만(페이징 24개 등) 읽어 주는 공개 읽기 API + 수집기 적재 API.
 *
 * 엔드포인트
 *   GET  /api/meta
 *        → 플랫폼별 상품 수 + 최근 갱신일(updatedAt)
 *   GET  /api/products?platform=coupang&q=&category=&sort=default|price_asc|pct_desc|reviews_desc&page=1&limit=24
 *        → 해당 플랫폼에서 limit개(기본 24, 최대 100)만 조회. categories 목록 동봉.
 *        → &with=history 를 붙이면 각 상품에 최근 90일 history([[date, price], ...]) 도 함께.
 *   GET  /api/products/:platform/:id/history
 *        → 최근 90일 가격 기록 [[date, price], ...] 날짜 오름차순
 *   POST /api/ingest
 *        → Authorization: Bearer ${env.INGEST_TOKEN} 필수.
 *          뚝뚝_앱리스트.json 의 shops 포맷을 그대로 받아 배치 upsert +
 *          price_history 90일 누적(hidden 상품 제외, 이미지 썸네일 URL 최적화).
 *          쿼리 옵션: ?backfill=1(쿠팡 원본 90일 history 백필), ?prune=0(오래된 기록 정리 끄기),
 *                    ?only=olive,naver(플랫폼 선택), ?skip=0&take=500(구간 분할), ?date=YYYY-MM-DD(기준일)
 *
 * 규칙
 *   - 모든 사용자 입력은 D1 바인딩(?)으로만 전달합니다. 정렬은 화이트리스트 매핑만 사용.
 *   - D1 바인딩 파라미터는 쿼리당 최대 100개 → 상품 6행/문(15열×6=90), history 25행/문(4열×25=100).
 *   - db.batch() 한 번은 Worker 쿼리 1회로 계산됩니다(Free: 1,000쿼리/호출).
 *   - 날짜는 모두 한국 시간(Asia/Seoul) 'YYYY-MM-DD'.
 */

const PLATFORMS = [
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

const PLATFORM_IDS = PLATFORMS.map(function (p) { return p.id; });

const HISTORY_DAYS = 90;
const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;
const MAX_PAGE = 10000;

// D1 제한: 쿼리당 바인딩 100개, LIKE/GLOB 패턴 50바이트, SQL문 100KB
const MAX_BIND_PARAMS = 100;
const MAX_LIKE_PATTERN_BYTES = 50;

// db.batch() 한 번에 넣을 문장 수 (한 트랜잭션 크기 조절)
const INGEST_BATCH_STMTS = 100;
const INGEST_BATCH_STMTS_BACKFILL = 150;

// history 함께 조회할 때 IN (...) 청크 크기 (1 + N + 2 ≤ 100)
const HISTORY_ID_CHUNK = 60;

// 정렬: 사용자 값 → 고정 SQL (화이트리스트 외 값은 default)
const SORT_SQL = {
  // 기본: 할인율 높은 순 → 리뷰 많은 순 → id 순
  default: 'CASE WHEN pct IS NULL THEN 1 ELSE 0 END ASC, pct DESC, CASE WHEN reviews IS NULL THEN 1 ELSE 0 END ASC, reviews DESC, id ASC',
  price_asc: 'CASE WHEN price IS NULL THEN 1 ELSE 0 END ASC, price ASC, id ASC',
  pct_desc: 'CASE WHEN pct IS NULL THEN 1 ELSE 0 END ASC, pct DESC, id ASC',
  reviews_desc: 'CASE WHEN reviews IS NULL THEN 1 ELSE 0 END ASC, reviews DESC, id ASC',
};

const CACHE_READ = 'public, max-age=300, stale-while-revalidate=600';
const CACHE_NONE = 'no-store';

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

// ---------------------------------------------------------------------------
// 공통 도우미
// ---------------------------------------------------------------------------

function isFiniteNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

function cleanStr(value) {
  if (typeof value === 'string') {
    const t = value.trim();
    return t ? t : null;
  }
  return null;
}

function numOrNull(value) {
  return isFiniteNumber(value) ? value : null;
}

function intOrNull(value) {
  const n = numOrNull(value);
  if (n === null) return null;
  return Math.floor(n) === n ? n : Math.round(n);
}

function intParam(value, def, min, max) {
  const n = parseInt(value, 10);
  if (!isFinite(n)) return def;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function isValidPlatform(value) {
  return PLATFORM_IDS.indexOf(value) !== -1;
}

function normalizeSort(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.prototype.hasOwnProperty.call(SORT_SQL, v) ? v : 'default';
}

function utf8Length(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; }
    else n += 3;
  }
  return n;
}

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&');
}

/** 'q' 검색어 → LIKE 패턴. D1 LIKE 패턴 50바이트 제한에 맞춰 끝을 잘라 냅니다. */
function buildLikePattern(q) {
  let text = String(q || '').trim();
  let pattern = '%' + escapeLike(text) + '%';
  while (text.length > 0 && utf8Length(pattern) > MAX_LIKE_PATTERN_BYTES) {
    text = Array.from(text).slice(0, -1).join('');
    pattern = '%' + escapeLike(text) + '%';
  }
  return pattern;
}

function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function kstDateFromMillis(millis) {
  const ms = millis > 1e11 ? millis : millis * 1000;
  // KST = UTC+9 고정 오프셋(서머타임 없음)
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 에포크(ms/s) 또는 문자열(YYYY-MM-DD... / ISO) → KST 날짜 'YYYY-MM-DD' */
function kstDateFromValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const t = value.trim();
    if (t.length >= 10 && t[4] === '-' && t[7] === '-') {
      const day = t.slice(0, 10);
      return isIsoDate(day) ? day : null;
    }
    const parsed = Date.parse(t);
    if (!isNaN(parsed)) return kstDateFromMillis(parsed);
    return null;
  }
  if (typeof value === 'number' && isFinite(value)) return kstDateFromMillis(value);
  return null;
}

function addDays(isoDate, delta) {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  const d = Number(isoDate.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function todayKst() {
  return kstDateFromMillis(Date.now());
}

/** a == b 를 길이·상수 시간에 가깝게 비교 (토큰 비교용) */
async function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  const enc = new TextEncoder();
  const pair = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const a = new Uint8Array(pair[0]);
  const b = new Uint8Array(pair[1]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

function getAllowedOrigins(env) {
  const raw = env && typeof env.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS.trim() : '';
  if (!raw) return DEFAULT_ALLOWED_ORIGINS;
  const list = raw.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return !!s; });
  return list.length ? list : DEFAULT_ALLOWED_ORIGINS;
}

function originMatches(origin, pattern) {
  if (pattern === '*') return true;
  if (pattern === origin) return true;
  if (pattern.indexOf('*') === -1) return false;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp('^' + escaped + '$').test(origin);
}

function getCorsHeaders(request, env) {
  const headers = { 'Vary': 'Origin' };
  const origin = request.headers.get('Origin');
  if (!origin) return headers;
  const allowed = getAllowedOrigins(env);
  for (let i = 0; i < allowed.length; i++) {
    if (originMatches(origin, allowed[i])) {
      headers['Access-Control-Allow-Origin'] = origin;
      break;
    }
  }
  return headers;
}

function makeResponse(request, env, body, status, cacheControl, extraHeaders) {
  const headers = Object.assign({}, BASE_HEADERS, getCorsHeaders(request, env), {
    'Cache-Control': cacheControl || CACHE_NONE,
  });
  if (extraHeaders) {
    const keys = Object.keys(extraHeaders);
    for (let i = 0; i < keys.length; i++) headers[keys[i]] = extraHeaders[keys[i]];
  }
  return new Response(JSON.stringify(body), { status: status || 200, headers: headers });
}

function preflightResponse(request, env) {
  const headers = Object.assign({}, getCorsHeaders(request, env), {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers: headers });
}

// ---------------------------------------------------------------------------
// 이미지 썸네일 최적화 (scripts/import_ddukdduk.py 와 같은 규칙)
//   · 올리브영: .../uploads/images/goods/10/... → .../goods/400/10/...  (400×400)
//   · 네이버쇼핑: shop-phinf.pstatic.net 원본 주소 + ?type=f300 (300×300)
//   · 토스쇼핑: image-optimize/width=720,quality=75/ → width=360,quality=70/
// ---------------------------------------------------------------------------

const OLIVE_IMAGE_PREFIX = 'https://image.oliveyoung.co.kr/uploads/images/goods/';
const OLIVE_THUMB_SIZE = '400';
const NAVER_IMAGE_HOST = 'shop-phinf.pstatic.net';
const NAVER_IMAGE_TYPE = 'f300';
const TOSS_IMAGE_MARKER = 'resources-fe.toss.im/image-optimize/';
const TOSS_IMAGE_PARAMS = 'width=360,quality=70';
const TOSS_IMAGE_RE = /(image-optimize\/)width=\d+(?:,quality=\d+)?\//;

function optimizeOliveImage(url) {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (!u) return null;
  if (u.indexOf(OLIVE_IMAGE_PREFIX) !== 0) return u;
  const rest = u.slice(OLIVE_IMAGE_PREFIX.length);
  const head = rest.split('/')[0];
  if (/^\d{3}$/.test(head)) return u; // 이미 400·550 등 크기 경로
  return OLIVE_IMAGE_PREFIX + OLIVE_THUMB_SIZE + '/' + rest;
}

function optimizeNaverImage(url) {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (!u) return null;
  let parsed;
  try {
    parsed = new URL(u);
  } catch (err) {
    return u;
  }
  if (parsed.hostname.toLowerCase() !== NAVER_IMAGE_HOST) return u;
  const type = parsed.searchParams.get('type');
  if (type === 'f300' || type === 'f200') return u;
  parsed.searchParams.delete('type');
  parsed.searchParams.append('type', NAVER_IMAGE_TYPE);
  return parsed.toString();
}

function optimizeTossImage(url) {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (!u) return null;
  if (u.indexOf(TOSS_IMAGE_MARKER) === -1) return u;
  return u.replace(TOSS_IMAGE_RE, '$1' + TOSS_IMAGE_PARAMS + '/');
}

// ---------------------------------------------------------------------------
// 수집기 데이터(뚝뚝_앱리스트.json shops) → products / price_history 행 변환
// ---------------------------------------------------------------------------

function computePct(price, originalPrice) {
  if (price === null || originalPrice === null) return null;
  if (price <= 0 || originalPrice <= price) return null;
  const pct = Math.round((1 - price / originalPrice) * 100);
  return pct > 0 && pct < 100 ? pct : null;
}

function pushHistory(ctx, platform, id, points) {
  const days = Object.keys(points).sort();
  for (let i = 0; i < days.length; i++) {
    ctx.history.push([platform, id, days[i], points[days[i]]]);
  }
}

function collectCoupang(items, ctx) {
  for (let i = 0; i < items.length; i++) {
    const src = items[i];
    if (!src || typeof src !== 'object' || src.hidden) continue;
    const id = cleanStr(src.key);
    if (!id) continue;

    const price = intOrNull(src.price);
    const original = intOrNull(src.originalPrice);
    const originalPrice = (original !== null && price !== null && original > price) ? original : null;
    let pct = computePct(price, originalPrice);
    if (pct !== null) {
      const given = intOrNull(src.pct);
      if (given !== null && given > 0 && given < 100) pct = given;
    }

    const url = cleanStr(src.partnerUrl) || cleanStr(src.coupangUrl) || null;

    ctx.products.push({
      platform: 'coupang',
      id: id,
      name: cleanStr(src.name) || '',
      price: price,
      original_price: originalPrice,
      pct: pct,
      category: null,
      ship: cleanStr(src.ship),
      rating: null,
      reviews: null,
      price_from: null,
      url: url,
      image_url: null, // 쿠팡은 사진 파일명(photo_name)만 두고 이미지는 R2/추후 매칭
      photo_name: cleanStr(src.photo),
      updated_at: ctx.refDate,
    });

    const points = {};
    if (ctx.backfill && Array.isArray(src.history)) {
      for (let j = 0; j < src.history.length; j++) {
        const pt = src.history[j];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const day = typeof pt[0] === 'string' ? pt[0].slice(0, 10) : null;
        const p = intOrNull(pt[1]);
        if (!day || !isIsoDate(day) || p === null || p <= 0) continue;
        if (day < ctx.cutoff || day > ctx.refDate) continue;
        points[day] = p;
      }
    }
    if (price !== null && price > 0 && points[ctx.refDate] === undefined) points[ctx.refDate] = price;
    pushHistory(ctx, 'coupang', id, points);
  }
}

function collectOlive(items, ctx) {
  for (let i = 0; i < items.length; i++) {
    const src = items[i];
    if (!src || typeof src !== 'object' || src.hidden) continue;
    const id = cleanStr(src.id);
    if (!id) continue;

    const price = intOrNull(src.price);
    const original = intOrNull(src.originalPrice);
    const originalPrice = (original !== null && price !== null && original > price) ? original : null;

    let category = cleanStr(src.category);
    if (!category && Array.isArray(src.siteCategories) && src.siteCategories.length > 0) {
      category = cleanStr(src.siteCategories[0]);
    }
    const rating = numOrNull(src.rating);
    const reviews = intOrNull(src.reviews);

    ctx.products.push({
      platform: 'olive',
      id: id,
      name: cleanStr(src.name) || '',
      price: price,
      original_price: originalPrice,
      pct: computePct(price, originalPrice),
      category: category,
      ship: null,
      rating: (rating !== null && rating > 0) ? rating : null,
      reviews: (reviews !== null && reviews > 0) ? reviews : null,
      price_from: null,
      url: cleanStr(src.link),
      image_url: optimizeOliveImage(src.photo),
      photo_name: null,
      updated_at: ctx.refDate,
    });

    const day = kstDateFromValue(src.priceAt) || ctx.refDate;
    const points = {};
    if (price !== null && price > 0 && day >= ctx.cutoff && day <= ctx.refDate) points[day] = price;
    pushHistory(ctx, 'olive', id, points);
  }
}

function collectToss(items, ctx) {
  for (let i = 0; i < items.length; i++) {
    const src = items[i];
    if (!src || typeof src !== 'object' || src.hidden) continue;
    const id = cleanStr(src.id);
    if (!id) continue;

    const price = intOrNull(src.price);
    const original = intOrNull(src.originalPrice);
    const originalPrice = (original !== null && price !== null && original > price) ? original : null;
    const rating = numOrNull(src.rating);
    const reviews = intOrNull(src.reviews);

    ctx.products.push({
      platform: 'toss',
      id: id,
      name: cleanStr(src.name) || '',
      price: price,
      original_price: originalPrice,
      pct: computePct(price, originalPrice),
      category: cleanStr(src.category),
      ship: null,
      rating: (rating !== null && rating > 0) ? rating : null,
      reviews: (reviews !== null && reviews > 0) ? reviews : null,
      price_from: cleanStr(src.priceFrom),
      url: cleanStr(src.link),
      image_url: optimizeTossImage(src.photo),
      photo_name: null,
      updated_at: ctx.refDate,
    });

    const day = kstDateFromValue(src.priceAt) || ctx.refDate;
    const points = {};
    if (price !== null && price > 0 && day >= ctx.cutoff && day <= ctx.refDate) points[day] = price;
    pushHistory(ctx, 'toss', id, points);
  }
}

function collectNaver(items, ctx) {
  for (let i = 0; i < items.length; i++) {
    const src = items[i];
    if (!src || typeof src !== 'object' || src.hidden) continue; // hidden 상품 제외
    const id = cleanStr(src.id);
    if (!id) continue;

    const price = intOrNull(src.price);
    let category = cleanStr(src.category);
    if (!category && Array.isArray(src.siteCategories) && src.siteCategories.length > 0) {
      category = cleanStr(src.siteCategories[0]);
    }
    const rating = numOrNull(src.rating);
    const reviews = intOrNull(src.reviews);

    ctx.products.push({
      platform: 'naver',
      id: id,
      name: cleanStr(src.name) || '',
      price: price,
      original_price: null,
      pct: null,
      category: category,
      ship: null,
      rating: (rating !== null && rating > 0) ? rating : null,
      reviews: (reviews !== null && reviews > 0) ? reviews : null,
      price_from: null,
      url: cleanStr(src.link),
      image_url: optimizeNaverImage(src.photo),
      photo_name: null,
      updated_at: ctx.refDate,
    });

    const points = {};
    const prevPrice = intOrNull(src.prevPrice);
    const prevDay = kstDateFromValue(src.prevPriceAt);
    if (prevPrice !== null && prevPrice > 0 && prevDay && prevDay >= ctx.cutoff && prevDay <= ctx.refDate) {
      points[prevDay] = prevPrice;
    }
    const day = kstDateFromValue(src.priceAt) || ctx.refDate;
    if (price !== null && price > 0 && day >= ctx.cutoff && day <= ctx.refDate) points[day] = price;
    pushHistory(ctx, 'naver', id, points);
  }
}

function countHidden(items) {
  let n = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i] && typeof items[i] === 'object' && items[i].hidden) n += 1;
  }
  return n;
}

// ---------------------------------------------------------------------------
// D1 배치 upsert 문장 만들기
// ---------------------------------------------------------------------------

const PRODUCT_COL_SQL = '(platform, id, name, price, original_price, pct, category, ship, rating, reviews, price_from, url, image_url, photo_name, updated_at)';
const PRODUCT_ON_CONFLICT =
  ' ON CONFLICT(platform, id) DO UPDATE SET ' +
  'name = excluded.name, price = excluded.price, original_price = excluded.original_price, pct = excluded.pct, ' +
  'category = excluded.category, ship = excluded.ship, rating = excluded.rating, reviews = excluded.reviews, ' +
  'price_from = excluded.price_from, url = excluded.url, image_url = excluded.image_url, ' +
  'photo_name = excluded.photo_name, updated_at = excluded.updated_at';
const PRODUCT_ROWS_PER_STMT = Math.floor(MAX_BIND_PARAMS / 15); // 6행 (90개 파라미터)

const HISTORY_COL_SQL = '(platform, product_id, date, price)';
const HISTORY_ON_CONFLICT = ' ON CONFLICT(platform, product_id, date) DO UPDATE SET price = excluded.price';
const HISTORY_ROWS_PER_STMT = Math.floor(MAX_BIND_PARAMS / 4); // 25행 (100개 파라미터)

function buildProductStatements(env, products) {
  const statements = [];
  for (let i = 0; i < products.length; i += PRODUCT_ROWS_PER_STMT) {
    const slice = products.slice(i, i + PRODUCT_ROWS_PER_STMT);
    const placeholders = [];
    for (let j = 0; j < slice.length; j++) placeholders.push('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const sql = 'INSERT INTO products ' + PRODUCT_COL_SQL + ' VALUES ' + placeholders.join(', ') + PRODUCT_ON_CONFLICT;
    const binds = [];
    for (let k = 0; k < slice.length; k++) {
      const p = slice[k];
      binds.push(p.platform, p.id, p.name, p.price, p.original_price, p.pct, p.category, p.ship, p.rating, p.reviews, p.price_from, p.url, p.image_url, p.photo_name, p.updated_at);
    }
    const stmt = env.DB.prepare(sql);
    statements.push(stmt.bind.apply(stmt, binds));
  }
  return statements;
}

function buildHistoryStatements(env, rows) {
  const statements = [];
  for (let i = 0; i < rows.length; i += HISTORY_ROWS_PER_STMT) {
    const slice = rows.slice(i, i + HISTORY_ROWS_PER_STMT);
    const placeholders = [];
    for (let j = 0; j < slice.length; j++) placeholders.push('(?, ?, ?, ?)');
    const sql = 'INSERT INTO price_history ' + HISTORY_COL_SQL + ' VALUES ' + placeholders.join(', ') + HISTORY_ON_CONFLICT;
    const binds = [];
    for (let k = 0; k < slice.length; k++) {
      const r = slice[k];
      binds.push(r[0], r[1], r[2], r[3]);
    }
    const stmt = env.DB.prepare(sql);
    statements.push(stmt.bind.apply(stmt, binds));
  }
  return statements;
}

/** db.batch() 로 나눠 실행하고 실제로 쓰인 행 수(meta.changes 합)를 돌려줍니다. */
async function runBatched(env, statements, batchSize) {
  let changes = 0;
  let batches = 0;
  for (let i = 0; i < statements.length; i += batchSize) {
    const chunk = statements.slice(i, i + batchSize);
    const results = await env.DB.batch(chunk);
    batches += 1;
    if (Array.isArray(results)) {
      for (let j = 0; j < results.length; j++) {
        const r = results[j];
        if (r && r.meta && typeof r.meta.changes === 'number') changes += r.meta.changes;
      }
    }
  }
  return { changes: changes, batches: batches };
}

// ---------------------------------------------------------------------------
// 응답 행 → 사이트(data/*.json)와 같은 camelCase 상품 객체
// ---------------------------------------------------------------------------

function rowToProduct(r) {
  return {
    id: r.id,
    name: r.name || '',
    price: r.price,
    originalPrice: r.original_price,
    pct: r.pct,
    category: r.category,
    ship: r.ship,
    rating: r.rating,
    reviews: r.reviews,
    priceFrom: r.price_from,
    url: r.url,
    imageUrl: r.image_url,
    photoName: r.photo_name,
    updatedAt: r.updated_at,
  };
}

// ---------------------------------------------------------------------------
// GET /api/meta
// ---------------------------------------------------------------------------

async function handleMeta(request, env) {
  const res = await env.DB.prepare(
    'SELECT platform, COUNT(*) AS cnt, MAX(updated_at) AS updated_at FROM products GROUP BY platform'
  ).all();
  const rows = (res && res.results) ? res.results : [];

  const counts = {};
  const updatedBy = {};
  for (let i = 0; i < PLATFORMS.length; i++) {
    counts[PLATFORMS[i].id] = 0;
    updatedBy[PLATFORMS[i].id] = null;
  }
  let total = 0;
  let latest = null;
  for (let j = 0; j < rows.length; j++) {
    const r = rows[j];
    if (!isValidPlatform(r.platform)) continue;
    const c = Number(r.cnt) || 0;
    counts[r.platform] = c;
    total += c;
    updatedBy[r.platform] = r.updated_at || null;
    if (r.updated_at && (!latest || r.updated_at > latest)) latest = r.updated_at;
  }

  const platforms = PLATFORMS.map(function (p) {
    return {
      id: p.id,
      name: p.name,
      color: p.color,
      count: counts[p.id],
      updatedAt: updatedBy[p.id],
      disclosure: p.disclosure,
    };
  });

  return makeResponse(request, env, {
    ok: true,
    total: total,
    updatedAt: latest,
    counts: counts,
    platforms: platforms,
    generatedAt: new Date().toISOString(),
  }, 200, CACHE_READ);
}

// ---------------------------------------------------------------------------
// GET /api/products
// ---------------------------------------------------------------------------

async function attachHistory(env, platform, products) {
  const today = todayKst();
  const cutoff = addDays(today, -(HISTORY_DAYS - 1));
  const map = {};

  for (let i = 0; i < products.length; i += HISTORY_ID_CHUNK) {
    const ids = [];
    const end = Math.min(i + HISTORY_ID_CHUNK, products.length);
    for (let j = i; j < end; j++) ids.push(products[j].id);
    const placeholders = ids.map(function () { return '?'; }).join(', ');
    const sql =
      'SELECT product_id, date, price FROM price_history ' +
      'WHERE platform = ? AND product_id IN (' + placeholders + ') AND date >= ? AND date <= ? ' +
      'ORDER BY product_id ASC, date ASC';
    const args = [platform].concat(ids, [cutoff, today]);
    const stmt = env.DB.prepare(sql);
    const res = await stmt.bind.apply(stmt, args).all();
    const rows = (res && res.results) ? res.results : [];
    for (let k = 0; k < rows.length; k++) {
      const r = rows[k];
      if (!map[r.product_id]) map[r.product_id] = [];
      map[r.product_id].push([r.date, r.price]);
    }
  }

  for (let i = 0; i < products.length; i++) {
    products[i].history = map[products[i].id] || [];
  }
}

async function handleProducts(request, env, url) {
  const params = url.searchParams;
  const platform = (params.get('platform') || '').trim();
  if (!isValidPlatform(platform)) {
    return makeResponse(request, env, {
      ok: false,
      error: 'invalid_platform',
      message: 'platform 은 coupang | olive | toss | naver 중 하나여야 합니다.',
    }, 400, CACHE_NONE);
  }

  const q = (params.get('q') || '').trim();
  const category = (params.get('category') || '').trim();
  const sort = normalizeSort(params.get('sort'));
  const limit = intParam(params.get('limit'), DEFAULT_LIMIT, 1, MAX_LIMIT);
  const page = intParam(params.get('page'), 1, 1, MAX_PAGE);
  const offset = (page - 1) * limit;
  const withParam = (params.get('with') || '').trim().toLowerCase();
  const withHistory = withParam === 'history' || params.get('history') === '1';

  const where = ['platform = ?'];
  const binds = [platform];
  if (category) {
    where.push('category = ?');
    binds.push(category);
  }
  if (q) {
    where.push("name LIKE ? ESCAPE '\\'");
    binds.push(buildLikePattern(q));
  }
  const whereSql = where.join(' AND ');

  const countSql = 'SELECT COUNT(*) AS total FROM products WHERE ' + whereSql;
  const listSql =
    'SELECT id, name, price, original_price, pct, category, ship, rating, reviews, price_from, url, image_url, photo_name, updated_at ' +
    'FROM products WHERE ' + whereSql + ' ORDER BY ' + SORT_SQL[sort] + ' LIMIT ? OFFSET ?';
  const catSql =
    "SELECT category, COUNT(*) AS cnt FROM products " +
    "WHERE platform = ? AND category IS NOT NULL AND category <> '' " +
    'GROUP BY category ORDER BY cnt DESC, category ASC';

  const countStmt = env.DB.prepare(countSql);
  const listStmt = env.DB.prepare(listSql);
  const catStmt = env.DB.prepare(catSql);

  const batchRes = await env.DB.batch([
    countStmt.bind.apply(countStmt, binds),
    listStmt.bind.apply(listStmt, binds.concat([limit, offset])),
    catStmt.bind(platform),
  ]);

  const countRows = (batchRes[0] && batchRes[0].results) ? batchRes[0].results : [];
  const total = countRows.length ? (Number(countRows[0].total) || 0) : 0;
  const rows = (batchRes[1] && batchRes[1].results) ? batchRes[1].results : [];
  const catRows = (batchRes[2] && batchRes[2].results) ? batchRes[2].results : [];

  const products = rows.map(rowToProduct);
  if (withHistory && products.length > 0) {
    await attachHistory(env, platform, products);
  }
  const categories = catRows.map(function (r) {
    return { category: r.category, count: Number(r.cnt) || 0 };
  });

  return makeResponse(request, env, {
    ok: true,
    platform: platform,
    page: page,
    limit: limit,
    total: total,
    totalPages: limit > 0 ? Math.ceil(total / limit) : 0,
    hasMore: offset + products.length < total,
    sort: sort,
    q: q || null,
    category: category || null,
    count: products.length,
    categories: categories,
    products: products,
    generatedAt: new Date().toISOString(),
  }, 200, CACHE_READ);
}

// ---------------------------------------------------------------------------
// GET /api/products/:platform/:id/history
// ---------------------------------------------------------------------------

async function handleHistory(request, env, url, platform, id) {
  if (!isValidPlatform(platform)) {
    return makeResponse(request, env, {
      ok: false,
      error: 'invalid_platform',
      message: 'platform 은 coupang | olive | toss | naver 중 하나여야 합니다.',
    }, 400, CACHE_NONE);
  }
  if (!id || id.length > 200) {
    return makeResponse(request, env, { ok: false, error: 'invalid_id', message: '상품 id 가 비어 있거나 너무 깁니다.' }, 400, CACHE_NONE);
  }

  const dateParam = (url.searchParams.get('date') || '').trim();
  const today = isIsoDate(dateParam) ? dateParam : todayKst();
  const cutoff = addDays(today, -(HISTORY_DAYS - 1));

  const existsStmt = env.DB.prepare('SELECT id FROM products WHERE platform = ? AND id = ? LIMIT 1');
  const histStmt = env.DB.prepare(
    'SELECT date, price FROM price_history WHERE platform = ? AND product_id = ? AND date >= ? AND date <= ? ORDER BY date ASC'
  );
  const batchRes = await env.DB.batch([
    existsStmt.bind(platform, id),
    histStmt.bind(platform, id, cutoff, today),
  ]);

  const existsRows = (batchRes[0] && batchRes[0].results) ? batchRes[0].results : [];
  if (existsRows.length === 0) {
    return makeResponse(request, env, {
      ok: false,
      error: 'not_found',
      message: '해당 플랫폼에 그 상품이 없습니다.',
      platform: platform,
      id: id,
    }, 404, CACHE_NONE);
  }

  const histRows = (batchRes[1] && batchRes[1].results) ? batchRes[1].results : [];
  const history = histRows.map(function (r) { return [r.date, r.price]; });

  return makeResponse(request, env, {
    ok: true,
    platform: platform,
    id: id,
    days: HISTORY_DAYS,
    from: cutoff,
    to: today,
    count: history.length,
    history: history,
  }, 200, CACHE_READ);
}

// ---------------------------------------------------------------------------
// POST /api/ingest
// ---------------------------------------------------------------------------

async function handleIngest(request, env, url) {
  const startedAt = Date.now();

  const expected = typeof env.INGEST_TOKEN === 'string' ? env.INGEST_TOKEN.trim() : '';
  if (!expected) {
    return makeResponse(request, env, {
      ok: false,
      error: 'ingest_not_configured',
      message: 'INGEST_TOKEN 시크릿이 설정되지 않았습니다. wrangler secret put INGEST_TOKEN 을 먼저 실행하세요.',
    }, 503, CACHE_NONE);
  }

  const auth = request.headers.get('Authorization') || '';
  const token = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : '';
  const authed = await tokenMatches(token, expected);
  if (!authed) {
    return makeResponse(request, env, {
      ok: false,
      error: 'unauthorized',
      message: 'Authorization: Bearer <INGEST_TOKEN> 이 필요합니다.',
    }, 401, CACHE_NONE, { 'WWW-Authenticate': 'Bearer' });
  }

  let payload;
  try {
    payload = await request.json();
  } catch (err) {
    return makeResponse(request, env, { ok: false, error: 'invalid_json', message: 'JSON 본문을 읽지 못했습니다.' }, 400, CACHE_NONE);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return makeResponse(request, env, { ok: false, error: 'invalid_payload', message: 'JSON 객체 본문이 필요합니다.' }, 400, CACHE_NONE);
  }

  // 뚝뚝_앱리스트.json 전체({shops:{...}}) 또는 shops 객체({coupang:[...],...}) 둘 다 허용
  const shops = (payload.shops && typeof payload.shops === 'object' && !Array.isArray(payload.shops)) ? payload.shops : payload;
  let hasAnyArray = false;
  for (let i = 0; i < PLATFORM_IDS.length; i++) {
    if (Array.isArray(shops[PLATFORM_IDS[i]])) { hasAnyArray = true; break; }
  }
  if (!hasAnyArray) {
    return makeResponse(request, env, {
      ok: false,
      error: 'no_shops',
      message: 'shops.coupang / shops.olive / shops.toss / shops.naver 배열이 필요합니다.',
    }, 400, CACHE_NONE);
  }

  const params = url.searchParams;
  const dateParam = (params.get('date') || '').trim();
  const refDate = isIsoDate(dateParam) ? dateParam : (kstDateFromValue(payload.madeAt) || todayKst());
  const cutoff = addDays(refDate, -(HISTORY_DAYS - 1));

  function flag(name, def) {
    const v = params.get(name);
    if (v === null) return def;
    return ['1', 'true', 'yes', 'on'].indexOf(v.trim().toLowerCase()) !== -1;
  }
  const backfill = flag('backfill', false);
  const prune = flag('prune', true);

  const onlyRaw = (params.get('only') || '').trim();
  let only = null;
  if (onlyRaw) {
    only = onlyRaw.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return isValidPlatform(s); });
    if (only.length === 0) {
      return makeResponse(request, env, {
        ok: false,
        error: 'invalid_only',
        message: 'only 는 coupang,olive,toss,naver 조합이어야 합니다.',
      }, 400, CACHE_NONE);
    }
  }
  const skip = intParam(params.get('skip'), 0, 0, 10000000);
  const take = intParam(params.get('take'), 0, 0, 10000000); // 0 = 제한 없음

  const ctx = { refDate: refDate, cutoff: cutoff, backfill: backfill, products: [], history: [], stats: {} };

  for (let i = 0; i < PLATFORM_IDS.length; i++) {
    const pid = PLATFORM_IDS[i];
    if (only && only.indexOf(pid) === -1) continue;
    const allItems = Array.isArray(shops[pid]) ? shops[pid] : [];
    const received = allItems.length;
    let items = allItems;
    if (skip > 0 || take > 0) items = allItems.slice(skip, take > 0 ? skip + take : undefined);
    const before = ctx.products.length;
    if (pid === 'coupang') collectCoupang(items, ctx);
    else if (pid === 'olive') collectOlive(items, ctx);
    else if (pid === 'toss') collectToss(items, ctx);
    else collectNaver(items, ctx);
    ctx.stats[pid] = {
      received: received,
      processed: items.length,
      saved: ctx.products.length - before,
      skippedHidden: countHidden(items),
    };
  }

  let productResult = { changes: 0, batches: 0 };
  let historyResult = { changes: 0, batches: 0 };
  let deleted = 0;

  if (prune) {
    const delRes = await env.DB.prepare('DELETE FROM price_history WHERE date < ?').bind(cutoff).run();
    deleted = (delRes && delRes.meta && typeof delRes.meta.changes === 'number') ? delRes.meta.changes : 0;
  }

  const productStmts = buildProductStatements(env, ctx.products);
  if (productStmts.length > 0) {
    productResult = await runBatched(env, productStmts, INGEST_BATCH_STMTS);
  }
  const historyStmts = buildHistoryStatements(env, ctx.history);
  if (historyStmts.length > 0) {
    historyResult = await runBatched(env, historyStmts, backfill ? INGEST_BATCH_STMTS_BACKFILL : INGEST_BATCH_STMTS);
  }

  const totalWritten = productResult.changes + historyResult.changes + deleted;
  return makeResponse(request, env, {
    ok: true,
    refDate: refDate,
    cutoff: cutoff,
    backfill: backfill,
    prune: prune,
    platforms: ctx.stats,
    products: ctx.products.length,
    historyPoints: ctx.history.length,
    rowsWritten: {
      products: productResult.changes,
      priceHistory: historyResult.changes,
      deletedOldHistory: deleted,
      total: totalWritten,
    },
    batches: productResult.batches + historyResult.batches + (prune ? 1 : 0),
    ms: Date.now() - startedAt,
  }, 200, CACHE_NONE);
}

// ---------------------------------------------------------------------------
// 라우터
// ---------------------------------------------------------------------------

function methodNotAllowed(request, env, allow) {
  return makeResponse(request, env, {
    ok: false,
    error: 'method_not_allowed',
    message: allow + ' 만 허용합니다.',
  }, 405, CACHE_NONE, { 'Allow': allow });
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      let path = url.pathname;
      if (path.length > 1) path = path.replace(/\/+$/, '');

      if (request.method === 'OPTIONS') return preflightResponse(request, env);

      if (path === '/api/meta') {
        if (request.method !== 'GET') return methodNotAllowed(request, env, 'GET, OPTIONS');
        return await handleMeta(request, env);
      }

      if (path === '/api/products') {
        if (request.method !== 'GET') return methodNotAllowed(request, env, 'GET, OPTIONS');
        return await handleProducts(request, env, url);
      }

      if (path === '/api/ingest') {
        if (request.method !== 'POST') return methodNotAllowed(request, env, 'POST, OPTIONS');
        return await handleIngest(request, env, url);
      }

      const histMatch = path.match(/^\/api\/products\/([^/]+)\/([^/]+)\/history$/);
      if (histMatch) {
        if (request.method !== 'GET') return methodNotAllowed(request, env, 'GET, OPTIONS');
        let platform = '';
        let productId = '';
        try {
          platform = decodeURIComponent(histMatch[1]);
          productId = decodeURIComponent(histMatch[2]);
        } catch (err) {
          return makeResponse(request, env, { ok: false, error: 'invalid_path', message: '경로 인코딩이 올바르지 않습니다.' }, 400, CACHE_NONE);
        }
        return await handleHistory(request, env, url, platform, productId);
      }

      if (path === '/' || path === '/api') {
        return makeResponse(request, env, {
          ok: true,
          service: 'ddukdduk-shopping-api',
          endpoints: [
            'GET /api/meta',
            'GET /api/products?platform=coupang&q=&category=&sort=default|price_asc|pct_desc|reviews_desc&page=1&limit=24',
            'GET /api/products/:platform/:id/history',
            'POST /api/ingest (Authorization: Bearer <INGEST_TOKEN>)',
          ],
        }, 200, CACHE_NONE);
      }

      return makeResponse(request, env, { ok: false, error: 'not_found', message: '없는 경로입니다: ' + path }, 404, CACHE_NONE);
    } catch (err) {
      const message = (err && err.message) ? String(err.message) : String(err);
      return makeResponse(request, env, { ok: false, error: 'internal_error', message: message }, 500, CACHE_NONE);
    }
  },
};
