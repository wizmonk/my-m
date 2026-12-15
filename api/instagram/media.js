// GET /api/instagram/media — 연결된 본인 계정의 게시물 사진 + 이전 발행 사진 키
// GET /api/instagram/media?session=1 — 연결 상태/사용자명/이전 발행 키만 (사진 목록 제외)
// 세션 쿠키가 없으면 401. 토큰은 서버에서만 복호화해 쓰고 응답에 넣지 않는다.
// 만료 7일 이내면 장기 토큰을 갱신해 다시 암호화 저장한다.
'use strict';
const { supabaseConfig, supabaseRequest, sendJson, notConfigured, upstreamError,
  readSession, getAccount, getUsedPhotoKeys, decryptToken, encryptToken } = require('../_lib');

async function maybeRefreshToken(db, account, accessToken) {
  const exp = account.token_expires_at ? Date.parse(account.token_expires_at) : 0;
  if (!exp || exp - Date.now() > 7 * 86400000) return accessToken;
  try {
    const url = 'https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token' +
      '&access_token=' + encodeURIComponent(accessToken);
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || !d.access_token) return accessToken;
    const encrypted = encryptToken(d.access_token);
    if (encrypted) {
      await supabaseRequest(db, 'mym_accounts?ig_user_id=eq.' +
        encodeURIComponent(account.ig_user_id), {
        method: 'PATCH', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ access_token_encrypted: encrypted,
          token_expires_at: new Date(Date.now() + (d.expires_in || 5184000) * 1000).toISOString(),
          updated_at: new Date().toISOString() }),
      });
    }
    return d.access_token;
  } catch (_) { return accessToken; }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const db = supabaseConfig();
  if (!db) return notConfigured(res, '서버 저장이');
  const session = readSession(req);
  if (!session) {
    return sendJson(res, 401, { ok: false, connected: false, error: 'not_connected',
      message: '인스타그램 본인 계정이 연결되어 있지 않습니다.' });
  }
  const { account, error } = await getAccount(db, session.igUserId);
  if (error) return upstreamError(res, 'GET mym_accounts', error);
  if (!account) {
    return sendJson(res, 401, { ok: false, connected: false, error: 'not_connected',
      message: '연결 정보를 찾을 수 없습니다. 다시 연결해 주세요.' });
  }
  const used = await getUsedPhotoKeys(db, session.igUserId);
  if (used.error) return upstreamError(res, 'GET mym_used_photos', used.error);

  const base = { ok: true, connected: true, username: account.username,
    account_type: account.account_type, used_photo_keys: used.keys };
  if (String((req.query || {}).session || '') === '1') return sendJson(res, 200, base);

  let accessToken = decryptToken(account.access_token_encrypted);
  if (!accessToken) {
    return sendJson(res, 401, { ok: false, connected: false, error: 'token_unreadable',
      message: '연결 토큰을 읽을 수 없습니다. 다시 연결해 주세요.' });
  }
  accessToken = await maybeRefreshToken(db, account, accessToken);

  const fields = 'id,caption,media_type,media_url,permalink,thumbnail_url,timestamp,username';
  const url = 'https://graph.instagram.com/me/media?fields=' + fields +
    '&limit=50&access_token=' + encodeURIComponent(accessToken);
  let mediaRes; let mediaData;
  try {
    mediaRes = await fetch(url, { signal: AbortSignal.timeout(10000) });
    mediaData = await mediaRes.json().catch(() => null);
  } catch (_) {
    return sendJson(res, 502, { ok: false, error: 'instagram_error',
      message: '인스타그램에서 사진을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' });
  }
  if (!mediaRes.ok || !mediaData || !Array.isArray(mediaData.data)) {
    console.error('Instagram media failed:', mediaRes.status);
    return sendJson(res, 502, { ok: false, error: 'instagram_error',
      message: '인스타그램에서 사진을 불러오지 못했습니다. 연결이 만료됐으면 다시 연결해 주세요.' });
  }

  // 사진만: IMAGE는 media_url, CAROUSEL_ALBUM은 대표(media_url), VIDEO는 썸네일만.
  // media_url이 빠진 게시물(저작권 등)은 제외한다.
  const photos = mediaData.data.map((m) => {
    const src = m.media_type === 'VIDEO' ? (m.thumbnail_url || '') : (m.media_url || '');
    if (!src) return null;
    return { key: 'ig:' + m.id, src, caption: m.caption || '',
      permalink: m.permalink || null, timestamp: m.timestamp || null,
      media_type: m.media_type || null };
  }).filter(Boolean);

  return sendJson(res, 200, Object.assign({}, base, { photos }));
};
