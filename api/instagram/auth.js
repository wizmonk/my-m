// GET /api/instagram/auth — 본인 계정 연결 시작 (Instagram API with Instagram Login)
// 인스타그램 공식 인증 화면으로 보낸다. 타인 계정 아이디 입력·수집은 하지 않는다.
// 필요한 환경변수: INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_REDIRECT_URI
// 참고: 공식 API는 프로페셔널 계정(비즈니스/크리에이터)만 지원한다. 개인 계정은
//       크리에이터 계정으로 전환하거나 '내 사진 올리기'로 진행해야 한다.
'use strict';
const crypto = require('crypto');
const { instagramConfig, sendJson, setStateCookie } = require('../_lib');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const ig = instagramConfig();
  if (!ig) {
    return sendJson(res, 503, { ok: false, configured: false, error: 'instagram_not_configured',
      message: '인스타그램 본인 계정 연결이 아직 설정되지 않았습니다. ' +
        'Meta 앱을 만들고 INSTAGRAM_APP_ID/INSTAGRAM_APP_SECRET/INSTAGRAM_REDIRECT_URI를 ' +
        '등록하면 열립니다. 그 전까지는 내 사진 올리기로 만들 수 있어요.' });
  }
  const state = crypto.randomBytes(16).toString('hex');
  setStateCookie(res, state);
  const url = 'https://www.instagram.com/oauth/authorize' +
    '?client_id=' + encodeURIComponent(ig.appId) +
    '&redirect_uri=' + encodeURIComponent(ig.redirectUri) +
    '&response_type=code' +
    '&scope=' + encodeURIComponent('instagram_business_basic') +
    '&state=' + encodeURIComponent(state);
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = 302;
  res.setHeader('Location', url);
  return res.end();
};
