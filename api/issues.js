// /api/issues — 발행본 공개 갤러리 + 이전 발행 사진 서버 기록
// GET  : 공개 갤러리 목록 (표지 썸네일·아이디·호수·발행일·페이지 수). ?username=, ?limit=
// POST : 발행 저장. 인스타 본인 계정 연결(세션)이 있어야 한다 — 아이디는 클라이언트
//        입력이 아니라 연결된 계정에서 가져오므로 남의 아이디로 발행할 수 없다.
//        호수는 서버가 계정별 다음 번호로 정하고, 쓴 사진 키를 mym_used_photos에
//        기록해 다음 호에서 제외할 수 있게 한다.
'use strict';
const { supabaseConfig, supabaseRequest, sendJson, notConfigured, upstreamError,
  readSession, getAccount, rateLimited, parseBody } = require('./_lib');

const MAX_COVER_LENGTH = 300000;
const MAX_PHOTO_KEYS = 40;
const MAX_LAYOUT_LENGTH = 60000;

async function handleGet(req, res, db) {
  const query = req.query || {};
  const limitRaw = Number.parseInt(query.limit, 10);
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, 60) : 30;
  const params = new URLSearchParams({
    select: 'id,username,vol,style,page_count,cover_thumbnail,published_at',
    order: 'published_at.desc', limit: String(limit),
  });
  if (query.username !== undefined) {
    const username = String(query.username).trim().replace(/^@/, '');
    if (!/^[A-Za-z0-9._]{1,64}$/.test(username)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_username' });
    }
    params.set('username', 'eq.' + username);
  }
  const { response, data } = await supabaseRequest(db,
    'mym_issues?' + params.toString(), { method: 'GET' });
  if (!response.ok || !Array.isArray(data)) return upstreamError(res, 'GET mym_issues', response.status);
  return sendJson(res, 200, { ok: true, configured: true, issues: data },
    'public, s-maxage=15, stale-while-revalidate=120');
}

async function handlePost(req, res, db) {
  if (rateLimited(req, 'mym-issues-post', 20, 10 * 60 * 1000)) {
    return sendJson(res, 429, { ok: false, error: 'rate_limited',
      message: '시도가 너무 많아요. 잠시 후 다시 해주세요.' });
  }
  const session = readSession(req);
  if (!session) {
    return sendJson(res, 401, { ok: false, error: 'not_connected',
      message: '공개 갤러리에 발행하려면 인스타그램 본인 계정 연결이 필요해요. ' +
        '연결 전 발행은 이 브라우저에만 기록됩니다.' });
  }
  const { account, error } = await getAccount(db, session.igUserId);
  if (error) return upstreamError(res, 'GET mym_accounts', error);
  if (!account) return sendJson(res, 401, { ok: false, error: 'not_connected' });
  if (account.account_type !== 'unified') {
    // 옛 Instagram Login 연결은 통합 로그인으로 다시 연결해야 발행할 수 있다.
    return sendJson(res, 401, { ok: false, error: 'reconnect_required',
      message: '연결 방식이 바뀌었어요. 인스타그램 본인 계정을 다시 연결해 주세요.' });
  }

  const body = parseBody(req);
  if (body === null) return sendJson(res, 400, { ok: false, error: 'invalid_json' });
  const style = ['auto', 'a', 'b', 'c'].includes(body.style) ? body.style : 'auto';
  const pageCount = Number.parseInt(body.page_count, 10);
  if (!Number.isFinite(pageCount) || pageCount < 1 || pageCount > 10) {
    return sendJson(res, 400, { ok: false, error: 'invalid_page_count' });
  }
  const cover = typeof body.cover_thumbnail === 'string' && body.cover_thumbnail
    ? body.cover_thumbnail : null;
  if (cover && (cover.length > MAX_COVER_LENGTH ||
      !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(cover))) {
    return sendJson(res, 400, { ok: false, error: 'invalid_cover_thumbnail' });
  }
  const photoKeys = Array.isArray(body.photo_keys)
    ? [...new Set(body.photo_keys.filter((k) =>
        typeof k === 'string' && k.length >= 1 && k.length <= 128))].slice(0, MAX_PHOTO_KEYS)
    : [];
  let layout = Array.isArray(body.layout) ? body.layout : [];
  if (JSON.stringify(layout).length > MAX_LAYOUT_LENGTH) layout = [];

  // 다음 호수: 계정별 최대 vol + 1 (unique 제약이 동시 발행을 막고, 충돌 시 재시도)
  for (let attempt = 0; attempt < 3; attempt++) {
    const last = await supabaseRequest(db,
      'mym_issues?ig_user_id=eq.' + encodeURIComponent(session.igUserId) +
      '&select=vol&order=vol.desc&limit=1', { method: 'GET' });
    if (!last.response.ok || !Array.isArray(last.data)) {
      return upstreamError(res, 'GET mym_issues vol', last.response.status);
    }
    const vol = (last.data[0] ? last.data[0].vol : 0) + 1;
    const inserted = await supabaseRequest(db, 'mym_issues', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ ig_user_id: session.igUserId, username: account.username,
        vol, style, page_count: pageCount, cover_thumbnail: cover, layout }),
    });
    if (inserted.response.status === 409) continue; // 동시 발행 충돌 -> 다음 번호로 재시도
    if (!inserted.response.ok || !Array.isArray(inserted.data) || !inserted.data[0]) {
      return upstreamError(res, 'POST mym_issues', inserted.response.status);
    }
    const issue = inserted.data[0];

    // 이전 발행 사진 기록 (이미 있는 키는 무시)
    let usedRecorded = 0;
    if (photoKeys.length) {
      const rows = photoKeys.map((k) => ({ ig_user_id: session.igUserId,
        photo_key: k, issue_id: issue.id }));
      const usedRes = await supabaseRequest(db,
        'mym_used_photos?on_conflict=ig_user_id,photo_key', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
          body: JSON.stringify(rows),
        });
      if (usedRes.response.ok && Array.isArray(usedRes.data)) usedRecorded = usedRes.data.length;
      else console.error('mym_used_photos insert failed:', usedRes.response.status);
    }
    return sendJson(res, 201, { ok: true, configured: true,
      issue: { id: issue.id, username: issue.username, vol: issue.vol,
        style: issue.style, page_count: issue.page_count, published_at: issue.published_at },
      used_photo_keys_recorded: usedRecorded });
  }
  return sendJson(res, 409, { ok: false, error: 'vol_conflict',
    message: '호수를 정하지 못했어요. 잠시 후 다시 발행해 주세요.' });
}

module.exports = async function handler(req, res) {
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const db = supabaseConfig();
  if (!db) {
    if (req.method === 'GET') {
      return sendJson(res, 200, { ok: true, configured: false, issues: [] });
    }
    return notConfigured(res, '서버 저장이');
  }
  return req.method === 'GET' ? handleGet(req, res, db) : handlePost(req, res, db);
};
