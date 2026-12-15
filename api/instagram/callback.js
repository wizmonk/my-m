// GET /api/instagram/callback — 인스타 인증 코드 교환
// 1) 코드 -> 단기 토큰 (POST api.instagram.com/oauth/access_token)
// 2) 단기 -> 장기 토큰 60일 (GET graph.instagram.com/access_token, 앱 시크릿 필요라 서버 전용)
// 3) /me 로 본인 계정 확인 -> 토큰을 암호화해 mym_accounts에 저장 -> 세션 쿠키 발급
// 토큰 원문은 브라우저로 절대 내려보내지 않는다.
'use strict';
const { instagramConfig, supabaseConfig, supabaseRequest, encryptToken,
  setSessionCookie, readStateCookie, clearStateCookie } = require('../_lib');

function redirect(res, path) {
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = 302;
  res.setHeader('Location', path);
  return res.end();
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.statusCode = 405; return res.end(); }
  const ig = instagramConfig();
  const db = supabaseConfig();
  if (!ig || !db) return redirect(res, '/?ig=not_configured');

  const query = req.query || {};
  const code = String(query.code || '').replace(/#_$/, '');
  const state = String(query.state || '');
  const expectedState = readStateCookie(req);
  clearStateCookie(res);
  if (!code || !state || !expectedState || state !== expectedState) {
    return redirect(res, '/?ig=state_error');
  }

  try {
    // 1) 코드 -> 단기 토큰
    const tokenRes = await fetch('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: ig.appId, client_secret: ig.appSecret,
        grant_type: 'authorization_code', redirect_uri: ig.redirectUri, code,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const tokenData = await tokenRes.json().catch(() => null);
    if (!tokenRes.ok || !tokenData || !tokenData.access_token) {
      console.error('Instagram code exchange failed:', tokenRes.status);
      return redirect(res, '/?ig=token_error');
    }

    // 2) 단기 -> 장기 토큰 (60일)
    const longUrl = 'https://graph.instagram.com/access_token?grant_type=ig_exchange_token' +
      '&client_secret=' + encodeURIComponent(ig.appSecret) +
      '&access_token=' + encodeURIComponent(tokenData.access_token);
    const longRes = await fetch(longUrl, { signal: AbortSignal.timeout(10000) });
    const longData = await longRes.json().catch(() => null);
    const accessToken = (longData && longData.access_token) || tokenData.access_token;
    const expiresIn = (longData && longData.expires_in) || 3600;

    // 3) 본인 계정 확인
    const meUrl = 'https://graph.instagram.com/me?fields=user_id,username,account_type' +
      '&access_token=' + encodeURIComponent(accessToken);
    const meRes = await fetch(meUrl, { signal: AbortSignal.timeout(10000) });
    const me = await meRes.json().catch(() => null);
    if (!meRes.ok || !me || !me.username) {
      console.error('Instagram /me failed:', meRes.status);
      return redirect(res, '/?ig=profile_error');
    }
    const igUserId = String(me.user_id || me.id || tokenData.user_id || '');
    if (!igUserId) return redirect(res, '/?ig=profile_error');

    const encrypted = encryptToken(accessToken);
    if (!encrypted) return redirect(res, '/?ig=not_configured');

    const row = {
      ig_user_id: igUserId,
      username: String(me.username).slice(0, 64),
      account_type: me.account_type ? String(me.account_type).slice(0, 32) : null,
      access_token_encrypted: encrypted,
      token_expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    };
    const { response } = await supabaseRequest(db,
      'mym_accounts?on_conflict=ig_user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row),
      });
    if (!response.ok) {
      console.error('mym_accounts upsert failed:', response.status);
      return redirect(res, '/?ig=db_error');
    }
    if (!setSessionCookie(res, igUserId)) return redirect(res, '/?ig=not_configured');
    return redirect(res, '/?ig=connected');
  } catch (err) {
    console.error('Instagram callback error:', err && err.message);
    return redirect(res, '/?ig=error');
  }
};
