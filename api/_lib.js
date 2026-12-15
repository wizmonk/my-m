// My.M 공용 서버 라이브러리 (Vercel Serverless, CommonJS)
// 비밀값은 전부 Vercel 환경변수로만 받는다. 코드/저장소에 넣지 않는다.
// - SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY : My.M 전용 Supabase 프로젝트
// - SESSION_SECRET        : 세션 쿠키 서명용 긴 무작위 문자열
// - TOKEN_ENCRYPTION_KEY  : 인스타 토큰 암호화용 32바이트 키 (hex 64자 또는 base64)
// - INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_REDIRECT_URI
'use strict';
const crypto = require('crypto');

function env(name) { return (process.env[name] || '').trim(); }

function supabaseConfig() {
  const url = env('SUPABASE_URL').replace(/\/+$/, '');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return null;
  try { new URL(url); } catch (_) { return null; }
  return { url, key };
}

function instagramConfig() {
  const appId = env('INSTAGRAM_APP_ID');
  const appSecret = env('INSTAGRAM_APP_SECRET');
  const redirectUri = env('INSTAGRAM_REDIRECT_URI');
  if (!appId || !appSecret || !redirectUri) return null;
  return { appId, appSecret, redirectUri };
}

function sendJson(res, status, payload, cacheControl) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl || 'no-store');
  return res.status(status).json(payload);
}

async function supabaseRequest(config, path, options) {
  const opts = Object.assign({ signal: AbortSignal.timeout(8000) }, options || {});
  opts.headers = Object.assign({
    apikey: config.key,
    Authorization: 'Bearer ' + config.key,
    'Content-Type': 'application/json',
  }, (options && options.headers) || {});
  const response = await fetch(config.url + '/rest/v1/' + path, opts);
  const text = await response.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch (_) { data = null; } }
  return { response, data };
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

/* OAuth state(CSRF) 쿠키 */
const STATE_COOKIE = 'mym_oauth_state';
function setStateCookie(res, state) {
  res.setHeader('Set-Cookie', STATE_COOKIE + '=' + encodeURIComponent(state) +
    '; Path=/api/instagram; HttpOnly; Secure; SameSite=Lax; Max-Age=600');
}
function readStateCookie(req) {
  const cookie = (req.headers && req.headers.cookie) || '';
  const m = cookie.match(new RegExp('(?:^|;\\s*)' + STATE_COOKIE + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function clearStateCookie(res) {
  res.setHeader('Set-Cookie', STATE_COOKIE +
    '=; Path=/api/instagram; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
}

/* ---- 인스타 액세스 토큰 암호화 저장 (AES-256-GCM) ---- */
function encryptionKey() {
  const raw = env('TOKEN_ENCRYPTION_KEY');
  if (!raw) return null;
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex');
  else { try { key = Buffer.from(raw, 'base64'); } catch (_) { key = null; } }
  return key && key.length === 32 ? key : null;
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
  env, supabaseConfig, instagramConfig, sendJson, supabaseRequest, upstreamError,
  notConfigured, readSession, setSessionCookie, clearSessionCookie,
  setStateCookie, readStateCookie, clearStateCookie,
  encryptToken, decryptToken, rateLimited, parseBody, getAccount, getUsedPhotoKeys,
};
