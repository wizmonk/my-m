// POST /api/instagram/logout — 연결 해제
// 기본은 세션 쿠키만 지운다. {disconnect:true}면 저장된 토큰 행까지 삭제한다
// (발행본/이전 발행 기록도 함께 삭제되므로 화면에서 확인 후 호출할 것).
'use strict';
const { supabaseConfig, supabaseRequest, sendJson, readSession,
  clearSessionCookie, parseBody } = require('../_lib');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const body = parseBody(req) || {};
  const session = readSession(req);
  clearSessionCookie(res);
  if (body.disconnect === true && session) {
    const db = supabaseConfig();
    if (db) {
      await supabaseRequest(db, 'mym_accounts?ig_user_id=eq.' +
        encodeURIComponent(session.igUserId),
        { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
    }
  }
  return sendJson(res, 200, { ok: true, connected: false });
};
