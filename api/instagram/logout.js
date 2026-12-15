// POST /api/instagram/logout — 연결 해제 (Meta 통합 로그인)
// 기본은 세션 쿠키만 지운다. {disconnect:true}면 저장된 토큰 행까지 삭제한다
// (발행본/이전 발행 기록도 함께 삭제되므로 화면에서 확인 후 호출할 것).
// 계정 전환으로 행이 여러 개 생겼을 수 있어, 공유 목록을 조회해 함께 지운다.
'use strict';
const { supabaseConfig, supabaseRequest, sendJson, readSession, getAccount,
  clearSessionCookie, parseBody, decryptToken,
  fetchAssignedInstagramAccounts } = require('../_lib');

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
      const ids = new Set([session.igUserId]);
      try {
        const { account } = await getAccount(db, session.igUserId);
        const token = account && decryptToken(account.access_token_encrypted);
        if (token) {
          const assigned = await fetchAssignedInstagramAccounts(token);
          (assigned.accounts || []).forEach((a) => ids.add(a.ig_user_id));
        }
      } catch (_) { /* 목록 조회 실패 시 현재 계정 행만 지운다 */ }
      for (const id of ids) {
        await supabaseRequest(db, 'mym_accounts?ig_user_id=eq.' +
          encodeURIComponent(id),
          { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
      }
    }
  }
  return sendJson(res, 200, { ok: true, connected: false });
};
