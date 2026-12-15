// /api/instagram/media — 연결된 본인 계정 확인 + 게시물 사진 (Meta 통합 로그인)
// GET  : 게시물 목록(posts, 캐러셀 자식 사진 전부 + 캡션) + 펼친 사진(photos)
//        + 이전 발행 사진 키 + 공유된 계정 목록
// GET ?session=1 : 연결 상태/사용자명/이전 발행 키/계정 목록만 (사진 목록 제외)
// POST {ig_user_id} : 공유된 계정 목록 안에서 연결 계정 전환
// 세션 쿠키가 없으면 401. 토큰은 서버에서만 복호화해 쓰고 응답에 넣지 않는다.
// 통합 로그인 토큰은 구성에서 만료 Never가 기본이라 갱신 흐름이 없다.
// 조회할 때마다 /me/assigned_instagram_accounts로 지금도 공유된 본인 계정인지
// 다시 확인한 뒤 graph.facebook.com/{ig-user-id}/media를 읽는다.
'use strict';
const { supabaseConfig, supabaseRequest, sendJson, notConfigured, upstreamError,
  readSession, setSessionCookie, getAccount, getUsedPhotoKeys, decryptToken,
  encryptToken, parseBody, graphGet, tokenCacheKey, cacheGet, cacheSet,
  fetchAssignedInstagramAccounts, fetchInstagramProfile } = require('../_lib');

function notConnected(res, error, message) {
  return sendJson(res, 401, { ok: false, connected: false, error, message });
}

// 세션 계정 + 복호화한 토큰을 준비한다. 실패하면 응답을 보내고 null 반환.
async function loadConnection(req, res, db) {
  const session = readSession(req);
  if (!session) {
    notConnected(res, 'not_connected', '인스타그램 본인 계정이 연결되어 있지 않습니다.');
    return null;
  }
  const { account, error } = await getAccount(db, session.igUserId);
  if (error) { upstreamError(res, 'GET mym_accounts', error); return null; }
  if (!account) {
    notConnected(res, 'not_connected', '연결 정보를 찾을 수 없습니다. 다시 연결해 주세요.');
    return null;
  }
  if (account.account_type !== 'unified') {
    // 옛 Instagram Login 토큰은 graph.facebook.com에서 동작하지 않는다.
    notConnected(res, 'reconnect_required',
      '연결 방식이 바뀌었어요. 인스타그램 본인 계정을 다시 연결해 주세요.');
    return null;
  }
  if (account.token_expires_at &&
      Date.parse(account.token_expires_at) <= Date.now()) {
    notConnected(res, 'token_expired', '연결이 만료됐어요. 다시 연결해 주세요.');
    return null;
  }
  const accessToken = decryptToken(account.access_token_encrypted);
  if (!accessToken) {
    notConnected(res, 'token_unreadable', '연결 토큰을 읽을 수 없습니다. 다시 연결해 주세요.');
    return null;
  }
  return { session, account, accessToken };
}

// 게시물 1건을 사진 목록으로 펼친다. 캐러셀은 children의 모든 사진을
// 가져오고(호출 추가 없이 fields에 포함), 캡션은 게시물 캡션을 그대로 붙인다.
function expandPost(m) {
  const caption = typeof m.caption === 'string' ? m.caption : '';
  const postKey = 'ig:' + m.id;
  const raw = [];
  const children = m.children && Array.isArray(m.children.data)
    ? m.children.data : [];
  if (m.media_type === 'CAROUSEL_ALBUM' && children.length) {
    children.forEach((ch) => { if (ch && ch.id != null) raw.push(ch); });
  }
  if (!raw.length) raw.push(m); // 단일 사진/동영상, 또는 children이 비어 온 경우
  const seen = new Set();
  const photos = [];
  raw.forEach((item) => {
    const src = item.media_type === 'VIDEO'
      ? (item.thumbnail_url || item.media_url || '')
      : (item.media_url || item.thumbnail_url || '');
    if (!src || seen.has(src)) return; // media_url 없는 항목(저작권 등) 제외
    seen.add(src);
    photos.push({
      key: 'ig:' + item.id, // 자식 사진 단위 키 (이전 발행 제외용)
      post_key: postKey, post_id: String(m.id),
      child_index: photos.length,
      src, caption, // 글 텍스트는 게시물 캡션 원문 그대로
      permalink: m.permalink || item.permalink || null,
      timestamp: m.timestamp || item.timestamp || null,
      media_type: item.media_type || m.media_type || null,
    });
  });
  if (!photos.length) return null;
  return {
    id: String(m.id), key: postKey, caption,
    permalink: m.permalink || null, timestamp: m.timestamp || null,
    media_type: m.media_type || null,
    media_product_type: m.media_product_type || null,
    cover_src: photos[0].src, photo_count: photos.length, photos,
  };
}

async function handleGet(req, res, db) {
  const conn = await loadConnection(req, res, db);
  if (!conn) return;
  const { account, accessToken } = conn;

  // 이전 발행 키(DB)와 공유 계정 확인(Graph)을 병렬로 — 연결/조회 지연 단축.
  // 공유 목록은 _lib에서 30초 캐시된다.
  const [used, assigned] = await Promise.all([
    getUsedPhotoKeys(db, account.ig_user_id),
    fetchAssignedInstagramAccounts(accessToken),
  ]);
  if (used.error) return upstreamError(res, 'GET mym_used_photos', used.error);
  if (!assigned.accounts) {
    console.error('assigned_instagram_accounts failed:', assigned.error);
    return sendJson(res, 502, { ok: false, error: 'instagram_error',
      message: '인스타그램 계정 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' });
  }
  if (!assigned.accounts.some((a) => a.ig_user_id === account.ig_user_id)) {
    return notConnected(res, 'account_not_shared',
      '연결된 계정이 더 이상 공유되어 있지 않아요. 다시 연결해 주세요.');
  }

  const base = { ok: true, connected: true, username: account.username,
    ig_user_id: account.ig_user_id, accounts: assigned.accounts,
    used_photo_keys: used.keys };
  if (String((req.query || {}).session || '') === '1') return sendJson(res, 200, base);

  // 게시물 목록 60초 캐시 (계정+토큰 해시 키). 재방문/재클릭 시 Graph 생략.
  const cacheKey = tokenCacheKey(accessToken, 'media:' + account.ig_user_id);
  const cached = cacheGet(cacheKey);
  if (cached) return sendJson(res, 200, Object.assign({}, base, cached));

  // 게시물 조회: 최근 게시물 50건까지 최대 2페이지. 캐러셀 자식은
  // children 필드로 같은 호출에 받아 게시물별 추가 호출을 없앤다.
  const fields = 'id,caption,media_type,media_product_type,media_url,permalink,' +
    'thumbnail_url,timestamp,username,' +
    'children{id,media_type,media_url,thumbnail_url,permalink,timestamp}';
  const posts = [];
  let after;
  for (let page = 0; page < 2 && posts.length < 50; page++) {
    let result;
    try {
      result = await graphGet(accessToken,
        encodeURIComponent(account.ig_user_id) + '/media',
        { fields, limit: 50, after });
    } catch (_) {
      return sendJson(res, 502, { ok: false, error: 'instagram_error',
        message: '인스타그램에서 사진을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' });
    }
    if (!result.ok || !result.data || !Array.isArray(result.data.data)) {
      console.error('Instagram media failed:', result.response.status,
        result.data && result.data.error && result.data.error.message);
      return sendJson(res, 502, { ok: false, error: 'instagram_error',
        message: '인스타그램에서 사진을 불러오지 못했습니다. 연결이 만료됐으면 다시 연결해 주세요.' });
    }
    result.data.data.forEach((m) => {
      if (posts.length >= 50) return;
      const post = expandPost(m);
      if (post) posts.push(post);
    });
    const next = result.data.paging && result.data.paging.cursors &&
      result.data.paging.cursors.after;
    if (!result.data.data.length || !next || next === after) break;
    after = next;
  }

  const photos = posts.flatMap((post) => post.photos);
  const payload = { posts, photos };
  cacheSet(cacheKey, payload, 60000);
  return sendJson(res, 200, Object.assign({}, base, payload));
}

// 공유된 계정 목록 안에서만 전환할 수 있다 (목록 밖 아이디는 거부).
async function handleSwitch(req, res, db) {
  const conn = await loadConnection(req, res, db);
  if (!conn) return;
  const { account, accessToken } = conn;
  const body = parseBody(req);
  if (body === null) return sendJson(res, 400, { ok: false, error: 'invalid_json' });
  const targetId = String(body.ig_user_id || '');
  if (!/^\d{1,32}$/.test(targetId)) {
    return sendJson(res, 400, { ok: false, error: 'invalid_account' });
  }
  const assigned = await fetchAssignedInstagramAccounts(accessToken);
  if (!assigned.accounts) {
    return sendJson(res, 502, { ok: false, error: 'instagram_error',
      message: '인스타그램 계정 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' });
  }
  const target = assigned.accounts.find((a) => a.ig_user_id === targetId);
  if (!target) {
    return sendJson(res, 403, { ok: false, error: 'account_not_shared',
      message: '공유된 본인 계정 목록에 없는 계정이에요.' });
  }
  const { profile } = await fetchInstagramProfile(accessToken, targetId);
  const username = (profile && profile.username) || target.username;
  if (!username) {
    return sendJson(res, 502, { ok: false, error: 'instagram_error',
      message: '계정 정보를 읽지 못했어요. 잠시 후 다시 시도해 주세요.' });
  }
  const encrypted = encryptToken(accessToken);
  if (!encrypted) return notConfigured(res, '서버 저장이');
  const { response } = await supabaseRequest(db,
    'mym_accounts?on_conflict=ig_user_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ ig_user_id: targetId,
        username: String(username).slice(0, 64), account_type: 'unified',
        access_token_encrypted: encrypted,
        token_expires_at: account.token_expires_at || null,
        updated_at: new Date().toISOString() }),
    });
  if (!response.ok) return upstreamError(res, 'POST mym_accounts switch', response.status);
  if (!setSessionCookie(res, targetId)) return notConfigured(res, '서버 저장이');
  const used = await getUsedPhotoKeys(db, targetId);
  if (used.error) return upstreamError(res, 'GET mym_used_photos', used.error);
  return sendJson(res, 200, { ok: true, connected: true, username,
    ig_user_id: targetId, accounts: assigned.accounts, used_photo_keys: used.keys });
}

module.exports = async function handler(req, res) {
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const db = supabaseConfig();
  if (!db) return notConfigured(res, '서버 저장이');
  return req.method === 'GET' ? handleGet(req, res, db) : handleSwitch(req, res, db);
};
