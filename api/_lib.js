// My.M 공용 서버 라이브러리 (Vercel Serverless, CommonJS)
// 비밀값은 전부 Vercel 환경변수로만 받는다. 코드/저장소에 넣지 않는다.
// - SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY : My.M 전용 Supabase 프로젝트
// - SESSION_SECRET        : 세션 쿠키 서명용 긴 무작위 문자열
// - TOKEN_ENCRYPTION_KEY  : 인스타 토큰 암호화용 32바이트 키 (hex 64자 또는 base64)
// - INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_CONFIG_ID, INSTAGRAM_REDIRECT_URI
//   (Meta 통합 로그인 = Facebook Login for Business 구성. 권한은 구성에 고정되며
//    읽기 전용이면 instagram_basic. instagram_business_basic은 옛 Instagram
//    Login 권한명이라 통합 로그인 구성에서는 동작하지 않는다.)
'use strict';
const crypto = require('crypto');

function env(name) { return (process.env[name] || '').trim(); }

function supabaseConfig() {
  // 실수로 붙인 따옴표와 /rest/v1 접미사를 걷어낸다 (이중 경로 방지).
  const url = env('SUPABASE_URL').replace(/^["']|["']$/g, '')
    .replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  const key = env('SUPABASE_SERVICE_ROLE_KEY').replace(/^["']|["']$/g, '');
  if (!url || !key) return null;
  try { new URL(url); } catch (_) { return null; }
  return { url, key };
}

function instagramConfig() {
  const appId = env('INSTAGRAM_APP_ID');
  const appSecret = env('INSTAGRAM_APP_SECRET');
  const configId = env('INSTAGRAM_CONFIG_ID');
  const redirectUri = env('INSTAGRAM_REDIRECT_URI');
  if (!appId || !appSecret || !configId || !redirectUri) return null;
  return { appId, appSecret, configId, redirectUri };
}

/* ---- Meta Graph API (통합 로그인: graph.facebook.com) ---- */
function graphVersion() {
  const v = env('GRAPH_API_VERSION');
  return /^v\d+\.\d+$/.test(v) ? v : 'v27.0';
}
function graphBase() { return 'https://graph.facebook.com/' + graphVersion(); }

// 토큰은 Authorization 헤더로만 보낸다 (URL/로그에 남기지 않는다).
async function graphGet(accessToken, path, params) {
  const url = new URL(graphBase() + '/' + String(path).replace(/^\/+/, ''));
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  });
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(() => null);
  return { response, data, ok: response.ok && !(data && data.error) };
}

/* 짧은 인메모리 캐시 (서버리스 인스턴스 단위, 30~60초).
   계정 연결/세션 확인 때마다 Meta Graph를 다시 부르는 지연을 줄인다.
   키는 토큰 해시라 토큰 원문이 남지 않는다. */
const graphCache = new Map();
function tokenCacheKey(accessToken, label) {
  return crypto.createHash('sha256').update(String(accessToken)).digest('hex') +
    ':' + label;
}
function cacheGet(key) {
  const hit = graphCache.get(key);
  if (!hit) return null;
  if (hit.exp <= Date.now()) { graphCache.delete(key); return null; }
  return hit.value;
}
function cacheSet(key, value, ttlMs) {
  if (graphCache.size > 500) graphCache.clear();
  graphCache.set(key, { value, exp: Date.now() + ttlMs });
}

// 통합 로그인 토큰이 실제로 받은 권한 목록. 조회 자체가 실패하면 null.
async function fetchGrantedPermissions(accessToken) {
  try {
    const { ok, data } = await graphGet(accessToken, 'me/permissions');
    if (!ok || !data || !Array.isArray(data.data)) return null;
    return data.data.filter((p) => p && p.status === 'granted')
      .map((p) => String(p.permission || '')).filter(Boolean);
  } catch (_) { return null; }
}

// 동의 과정에서 공유된 인스타그램 계정 목록 (본인 계정 확인의 근거).
// /me는 시스템 사용자라 인스타 계정이 아니므로 이 목록으로 확인한다.
async function fetchAssignedInstagramAccounts(accessToken) {
  const cacheKey = tokenCacheKey(accessToken, 'assigned');
  const cached = cacheGet(cacheKey);
  if (cached) return { accounts: cached };
  const accounts = new Map();
  let after;
  for (let page = 0; page < 20; page++) {
    const { response, data, ok } = await graphGet(accessToken,
      'me/assigned_instagram_accounts', { fields: 'id,username', limit: 100, after });
    if (!ok || !data || !Array.isArray(data.data)) {
      return { error: response.status, accounts: null };
    }
    data.data.forEach((a) => {
      if (a && a.id != null) {
        accounts.set(String(a.id),
          { ig_user_id: String(a.id), username: a.username ? String(a.username) : null });
      }
    });
    const next = data.paging && data.paging.cursors && data.paging.cursors.after;
    if (!data.data.length || !next || next === after) break;
    after = next;
  }
  const list = [...accounts.values()];
  cacheSet(cacheKey, list, 30000); // 공유 해제 반영은 최대 30초 지연
  return { accounts: list };
}

async function fetchInstagramProfile(accessToken, igUserId) {
  const { response, data, ok } = await graphGet(accessToken,
    encodeURIComponent(igUserId),
    { fields: 'id,username,name,profile_picture_url,media_count' });
  if (!ok || !data || !data.username) return { error: response.status, profile: null };
  return { profile: data };
}

function sendJson(res, status, payload, cacheControl) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl || 'no-store');
  return res.status(status).json(payload);
}

async function supabaseRequest(config, path, options) {
  const opts = Object.assign({ signal: AbortSignal.timeout(8000) }, options || {});
  // 새 Supabase API 키(sb_secret_…/sb_publishable_…)는 JWT가 아니라서
  // Authorization: Bearer로 보내면 401(Invalid API key)이 난다. apikey 헤더만 쓴다.
  // 옛 service_role JWT(eyJ…)는 apikey + Bearer 둘 다 보낸다.
  const headers = { apikey: config.key, 'Content-Type': 'application/json' };
  if (!/^sb_(secret|publishable)_/.test(config.key)) {
    headers.Authorization = 'Bearer ' + config.key;
  }
  opts.headers = Object.assign(headers, (options && options.headers) || {});
  const response = await fetch(config.url + '/rest/v1/' + path, opts);
  const text = await response.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch (_) { data = null; } }
  if (!response.ok) {
    // 원인 파악용 로그: 키/토큰은 절대 남기지 않고 PostgREST 오류 코드·메시지만.
    const info = supabaseErrorInfo(data);
    console.error('Supabase request failed:', opts.method || 'GET',
      String(path).split('?')[0], 'status', response.status,
      'code', info.code, 'message', info.message, 'hint', info.hint);
  }
  return { response, data };
}

// PostgREST 오류 본문에서 안전한 진단 정보만 뽑는다.
function supabaseErrorInfo(data) {
  const clean = (v) => (v == null ? null : String(v).slice(0, 300));
  if (!data || typeof data !== 'object') return { code: null, message: null, hint: null };
  return { code: clean(data.code), message: clean(data.message), hint: clean(data.hint) };
}

function upstreamError(res, context, status) {
  console.error('Supabase request failed:', context, 'status', status);
  return sendJson(res, 502, { ok: false, configured: true, error: 'supabase_error',
    message: 'DB 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.' });
}

function notConfigured(res, what) {
  return sendJson(res, 503, { ok: false, configured: false, error: 'not_configured',
    message: what + ' 아직 설정되지 않았습니다. README의 환경변수 설정을 마친 뒤 다시 시도해 주세요.' });
}

/* ---- 세션 쿠키: ig_user_id + 만료를 HMAC 서명해 담는다 (서버 세션 테이블 없음) ---- */
const SESSION_COOKIE = 'mym_session';
const SESSION_DAYS = 30;

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }

function signSession(igUserId) {
  const secret = env('SESSION_SECRET');
  if (!secret) return null;
  const payload = b64url(JSON.stringify({ uid: String(igUserId),
    exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 }));
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return payload + '.' + sig;
}

function readSession(req) {
  const secret = env('SESSION_SECRET');
  if (!secret) return null;
  const cookie = (req.headers && req.headers.cookie) || '';
  const m = cookie.match(new RegExp('(?:^|;\\s*)' + SESSION_COOKIE + '=([^;]+)'));
  if (!m) return null;
  const parts = decodeURIComponent(m[1]).split('.');
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac('sha256', secret).update(parts[0]).digest('base64url');
  const a = Buffer.from(parts[1]); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!data.uid || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return { igUserId: String(data.uid) };
  } catch (_) { return null; }
}

function sessionCookieHeader(value, maxAgeSec) {
  return SESSION_COOKIE + '=' + encodeURIComponent(value) +
    '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAgeSec;
}
function setSessionCookie(res, igUserId) {
  const v = signSession(igUserId);
  if (v) res.setHeader('Set-Cookie', sessionCookieHeader(v, SESSION_DAYS * 86400));
  return !!v;
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', sessionCookieHeader('', 0));
}

/* OAuth state(CSRF) 쿠키. 화면에 입력한 아이디 힌트도 함께 담아, 콜백에서
   공유된 계정 목록에 그 아이디가 있는지 대조한다 (엉뚱한 계정 연결 방지). */
const STATE_COOKIE = 'mym_oauth_state';
function setStateCookie(res, state, usernameHint) {
  const value = b64url(JSON.stringify({ s: state, u: usernameHint || null }));
  res.setHeader('Set-Cookie', STATE_COOKIE + '=' + encodeURIComponent(value) +
    '; Path=/api/instagram; HttpOnly; Secure; SameSite=Lax; Max-Age=600');
}
function readOAuthState(req) {
  const cookie = (req.headers && req.headers.cookie) || '';
  const m = cookie.match(new RegExp('(?:^|;\\s*)' + STATE_COOKIE + '=([^;]+)'));
  if (!m) return null;
  try {
    const data = JSON.parse(Buffer.from(decodeURIComponent(m[1]), 'base64url').toString('utf8'));
    if (!data || !data.s) return null;
    return { state: String(data.s),
      usernameHint: data.u ? String(data.u) : null };
  } catch (_) { return null; }
}
function clearStateCookie(res) {
  res.setHeader('Set-Cookie', STATE_COOKIE +
    '=; Path=/api/instagram; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
}

/* ---- 인스타 액세스 토큰 암호화 저장 (AES-256-GCM) ---- */
function encryptionKey() {
  const raw = env('TOKEN_ENCRYPTION_KEY').replace(/^["']|["']$/g, '').replace(/\s+/g, '');
  if (!raw) return null;
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex');
  else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
    try { key = Buffer.from(raw, 'base64url'); } catch (_) { key = null; }
  }
  if ((!key || key.length !== 32) && Buffer.byteLength(raw, 'utf8') === 32) {
    key = Buffer.from(raw, 'utf8'); // 32자 원문 키도 허용
  }
  if (!key || key.length !== 32) {
    console.error('TOKEN_ENCRYPTION_KEY format invalid: need 32 bytes ' +
      '(hex 64 chars or base64), got length', raw.length);
    return null;
  }
  return key;
}
function encryptToken(plain) {
  const key = encryptionKey();
  if (!key) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'),
    enc.toString('base64url')].join('.');
}
function decryptToken(stored) {
  const key = encryptionKey();
  if (!key || typeof stored !== 'string') return null;
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')),
      decipher.final()]).toString('utf8');
  } catch (_) { return null; }
}

/* ---- 간단한 인메모리 속도 제한 (인스턴스 단위) ---- */
const buckets = new Map();
function rateLimited(req, bucket, limit, windowMs) {
  const ip = String((req.headers && (req.headers['x-forwarded-for'] || '')) || 'unknown')
    .split(',')[0].trim();
  const key = bucket + ':' + ip;
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) buckets.clear();
  return hits.length > limit;
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { const p = JSON.parse(req.body); return p && typeof p === 'object' ? p : {}; }
    catch (_) { return null; }
  }
  return {};
}

async function getAccount(config, igUserId) {
  const { response, data } = await supabaseRequest(config,
    'mym_accounts?ig_user_id=eq.' + encodeURIComponent(igUserId) +
    '&select=ig_user_id,username,account_type,access_token_encrypted,token_expires_at&limit=1',
    { method: 'GET' });
  if (!response.ok || !Array.isArray(data)) return { error: response.status };
  return { account: data[0] || null };
}

async function getUsedPhotoKeys(config, igUserId) {
  const { response, data } = await supabaseRequest(config,
    'mym_used_photos?ig_user_id=eq.' + encodeURIComponent(igUserId) +
    '&select=photo_key&limit=1000', { method: 'GET' });
  if (!response.ok || !Array.isArray(data)) return { error: response.status };
  return { keys: data.map((r) => r.photo_key) };
}

module.exports = {
  env, supabaseConfig, instagramConfig, sendJson, supabaseRequest, supabaseErrorInfo, upstreamError,
  notConfigured, readSession, setSessionCookie, clearSessionCookie,
  setStateCookie, readOAuthState, clearStateCookie,
  encryptToken, decryptToken, rateLimited, parseBody, getAccount, getUsedPhotoKeys,
  graphVersion, graphBase, graphGet, tokenCacheKey, cacheGet, cacheSet,
  fetchGrantedPermissions,
  fetchAssignedInstagramAccounts, fetchInstagramProfile,
};
