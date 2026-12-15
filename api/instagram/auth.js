// GET /api/instagram/auth — 본인 계정 연결 시작 (Meta 통합 로그인)
// Instagram API with Unified Login = Facebook Login for Business + 구성(config_id).
// 권한은 Meta 앱 대시보드의 구성에 고정되므로 scope를 보내지 않는다.
// 읽기 전용 구성 권한은 instagram_basic이다 (instagram_business_basic은 옛
// Instagram Login 권한명이라 통합 로그인에서는 동작하지 않는다).
// 필요한 환경변수: INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_CONFIG_ID,
//                  INSTAGRAM_REDIRECT_URI
// 참고: 프로페셔널(비즈니스/크리에이터) 계정이 Meta 비즈니스 포트폴리오에
//       있어야 한다. Facebook 페이지는 필요 없다. 로그인은 Facebook/Instagram
//       어느 쪽으로든 할 수 있다 (prompt=login이 선택 화면을 띄운다).
// ?username= 힌트: 화면에 입력한 아이디. 콜백에서 공유된 계정 목록과 대조한다.
'use strict';
const crypto = require('crypto');
const { instagramConfig, sendJson, setStateCookie, rateLimited } = require('../_lib');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  if (rateLimited(req, 'mym-ig-auth', 20, 10 * 60 * 1000)) {
    return sendJson(res, 429, { ok: false, error: 'rate_limited',
      message: '시도가 너무 많아요. 잠시 후 다시 해주세요.' });
  }
  const ig = instagramConfig();
  if (!ig) {
    return sendJson(res, 503, { ok: false, configured: false, error: 'instagram_not_configured',
      message: '인스타그램 본인 계정 연결이 아직 설정되지 않았습니다. ' +
        'Meta 앱에서 통합 로그인 구성을 만들고 INSTAGRAM_APP_ID/INSTAGRAM_APP_SECRET/' +
        'INSTAGRAM_CONFIG_ID/INSTAGRAM_REDIRECT_URI를 등록하면 열립니다. ' +
        '그 전까지는 내 사진 올리기로 만들 수 있어요.' });
  }
  const hintRaw = String((req.query || {}).username || '').trim().replace(/^@/, '');
  const usernameHint = /^[A-Za-z0-9._]{1,64}$/.test(hintRaw) ? hintRaw : null;

  const state = crypto.randomBytes(16).toString('hex');
  setStateCookie(res, state, usernameHint);
  const url = 'https://www.facebook.com/dialog/oauth' +
    '?client_id=' + encodeURIComponent(ig.appId) +
    '&config_id=' + encodeURIComponent(ig.configId) +
    '&redirect_uri=' + encodeURIComponent(ig.redirectUri) +
    '&response_type=code' +
    // Login for Business 구성이 code를 돌려주게 한다. prompt=login을 넣지
    // 않아 이미 로그인돼 있으면 선택 화면 없이 바로 자산 확인으로 간다
    // (원클릭 연결: 단계·대기 축소).
    '&override_default_response_type=true' +
    '&state=' + encodeURIComponent(state);
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = 302;
  res.setHeader('Location', url);
  return res.end();
};
