// GET /api/instagram/callback — 통합 로그인 인증 코드 교환 (Meta 통합 로그인)
// 1) 코드 -> 비즈니스 통합 시스템 사용자 토큰
//    GET graph.facebook.com/{version}/oauth/access_token
//    (구성에서 토큰 만료를 Never로 두면 만료/갱신 흐름이 없다)
// 2) /me/permissions 로 instagram_basic 승인 확인
//    (instagram_business_basic은 옛 Instagram Login 권한명이라 통합 로그인
//     구성에 넣어도 미디어 조회가 되지 않는다. 구성에는 instagram_basic을 넣을 것)
// 3) /me/assigned_instagram_accounts 로 공유된 본인 계정 확인
//    (/me 자체는 시스템 사용자라 인스타 계정이 아니다)
// 4) 선택한 계정 프로필 확인 -> 토큰 암호화 저장 -> 세션 쿠키 발급
// 토큰 원문/앱 시크릿은 브라우저로 절대 내려보내지 않는다.
'use strict';
const crypto = require('crypto');
const { instagramConfig, supabaseConfig, supabaseRequest, supabaseErrorInfo, encryptToken,
  setSessionCookie, readOAuthState, clearStateCookie, graphBase,
  fetchGrantedPermissions, fetchAssignedInstagramAccounts,
  fetchInstagramProfile } = require('../_lib');

function redirect(res, path) {
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = 302;
  res.setHeader('Location', path);
  return res.end();
}

function stateMatches(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.statusCode = 405; return res.end(); }
  const ig = instagramConfig();
  const db = supabaseConfig();
  if (!ig || !db) return redirect(res, '/?ig=not_configured');

  const query = req.query || {};
  const saved = readOAuthState(req);
  clearStateCookie(res);
  if (query.error) return redirect(res, '/?ig=cancelled'); // 동의 취소/거부
  const code = String(query.code || '');
  if (!code || !saved || !stateMatches(query.state, saved.state)) {
    return redirect(res, '/?ig=state_error');
  }

  try {
    // 1) 코드 -> 시스템 사용자 토큰 (앱 시크릿이 필요해 서버 전용)
    const tokenUrl = new URL(graphBase() + '/oauth/access_token');
    tokenUrl.search = new URLSearchParams({
      client_id: ig.appId, client_secret: ig.appSecret,
      redirect_uri: ig.redirectUri, code,
    }).toString();
    const tokenRes = await fetch(tokenUrl, { signal: AbortSignal.timeout(10000) });
    const tokenData = await tokenRes.json().catch(() => null);
    if (!tokenRes.ok || !tokenData || tokenData.error || !tokenData.access_token) {
      console.error('Unified login code exchange failed:', tokenRes.status);
      return redirect(res, '/?ig=token_error');
    }
    const accessToken = tokenData.access_token;
    // 만료 Never 구성이면 expires_in이 없거나 0이다 -> 만료 없음(null)으로 저장.
    const expiresIn = Number(tokenData.expires_in);
    const tokenExpiresAt = Number.isFinite(expiresIn) && expiresIn > 0
      ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;

    // 2) 권한 확인 + 3) 공유된 본인 계정 확인을 병렬로 (연결 지연 단축).
    //    권한 목록 조회가 되면 instagram_basic 승인이 있어야 한다.
    //    (옛 이름 instagram_business_basic만 승인된 경우도 일단 계정 확인까지
    //     진행하고, 실제 조회 가능 여부로 최종 판단한다.)
    const [granted, assigned] = await Promise.all([
      fetchGrantedPermissions(accessToken),
      fetchAssignedInstagramAccounts(accessToken),
    ]);
    if (granted && granted.length &&
        !granted.includes('instagram_basic') &&
        !granted.includes('instagram_business_basic')) {
      console.error('Unified login missing instagram_basic permission');
      return redirect(res, '/?ig=permission_error');
    }
    if (!assigned.accounts) {
      console.error('assigned_instagram_accounts failed:', assigned.error);
      return redirect(res, '/?ig=profile_error');
    }
    if (!assigned.accounts.length) return redirect(res, '/?ig=no_account');

    let selected = null;
    if (saved.usernameHint) {
      const hint = saved.usernameHint.toLowerCase();
      selected = assigned.accounts.find(
        (a) => a.username && a.username.toLowerCase() === hint) || null;
      // 입력한 아이디가 공유 목록에 없으면 엉뚱한 계정을 연결하지 않는다.
      if (!selected) return redirect(res, '/?ig=account_mismatch');
    } else {
      // 여러 개면 첫 계정으로 시작하고, 화면 계정 선택에서 바꿀 수 있다.
      selected = assigned.accounts[0];
    }

    // 4) 아이디 확정. 공유 목록에 아이디가 이미 있으면 프로필 호출을 생략한다
    //    (연결 단계에서 Graph 호출 1회 절약). 없을 때만 프로필을 읽는다.
    let username = selected.username;
    if (!username) {
      const { profile, error: profileError } =
        await fetchInstagramProfile(accessToken, selected.ig_user_id);
      if (!profile) {
        console.error('Instagram profile failed:', profileError);
        return redirect(res, '/?ig=profile_error');
      }
      username = profile.username;
    }

    const encrypted = encryptToken(accessToken);
    if (!encrypted) return redirect(res, '/?ig=not_configured');

    const row = {
      ig_user_id: selected.ig_user_id,
      username: String(username).slice(0, 64),
      // account_type 열은 인증 방식 표시로 쓴다: 'unified'면 통합 로그인 토큰.
      // 옛 Instagram Login 행은 graph.facebook.com에서 동작하지 않아 재연결 대상.
      account_type: 'unified',
      access_token_encrypted: encrypted,
      token_expires_at: tokenExpiresAt,
      updated_at: new Date().toISOString(),
    };
    let { response, data } = await supabaseRequest(db,
      'mym_accounts?on_conflict=ig_user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row),
      });
    if (!response.ok && [400, 409, 422].includes(response.status)) {
      // upsert 추론이 막힌 경우를 위한 우회: 수정 먼저, 없으면 삽입.
      console.error('mym_accounts upsert fallback:', response.status,
        supabaseErrorInfo(data));
      const patched = await supabaseRequest(db,
        'mym_accounts?ig_user_id=eq.' + encodeURIComponent(row.ig_user_id), {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(row),
        });
      if (patched.response.ok && Array.isArray(patched.data) && patched.data.length) {
        response = patched.response; data = patched.data;
      } else if (patched.response.ok) {
        const inserted = await supabaseRequest(db, 'mym_accounts', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(row),
        });
        response = inserted.response; data = inserted.data;
      } else {
        response = patched.response; data = patched.data;
      }
    }
    if (!response.ok) {
      const info = supabaseErrorInfo(data);
      console.error('mym_accounts save failed:', response.status, info);
      const code = info.code && /^[A-Za-z0-9_]+$/.test(info.code)
        ? '&dbcode=' + encodeURIComponent(info.code) : '';
      return redirect(res, '/?ig=db_error' + code);
    }
    if (!setSessionCookie(res, selected.ig_user_id)) {
      return redirect(res, '/?ig=not_configured');
    }
    return redirect(res, '/?ig=connected');
  } catch (err) {
    console.error('Unified login callback error:', err && err.message);
    return redirect(res, '/?ig=error');
  }
};
