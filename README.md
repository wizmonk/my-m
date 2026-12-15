# My.M — 내 사진 패션잡지 놀이

모모모 매거진과 **독립 서비스**다. 저장소 `wizmonk/my-m`, 공개 주소 https://my-m-eight.vercel.app

## 구성

- `index.html` — 지면 시스템 (좌측 탭, 최대 10페이지, 가상 광고 2페이지, 뒷표지 인스타 QR,
  레이어 배치·풀샷 1장, 스타일 3종, PDF 저장 = 발행)
- `api/instagram/auth.js` — 본인 계정 연결 시작 (공식 API, Instagram Login)
- `api/instagram/callback.js` — 인증 코드 교환, 토큰 암호화 저장, 세션 발급
- `api/instagram/media.js` — 연결된 본인 계정 사진 + 이전 발행 사진 키
- `api/instagram/logout.js` — 연결 해제
- `api/issues.js` — 발행본 공개 갤러리 저장/조회, 이전 발행 사진 서버 기록
- `api/_lib.js` — 공용 (Supabase, 세션 쿠키, 토큰 AES-256-GCM 암호화)
- `supabase/schema.sql` — My.M 전용 테이블 (mym_accounts / mym_issues / mym_used_photos)

서버가 설정되지 않은 상태에서도 화면은 그대로 동작한다: 사진 올리기·샘플·PDF 발행은
브라우저 로컬 기록으로 남고, 공개 갤러리/서버 제외는 설정 후 자동으로 붙는다.

## 원칙

- 본인 계정 전용. 타인 계정 아이디 입력·수집 금지.
- 공개 갤러리 발행은 본인 계정 연결(세션)이 있어야 한다. 아이디는 연결된 계정에서
  가져오므로 남의 아이디로 발행할 수 없다.
- 인스타 토큰 원문은 브라우저로 내려보내지 않고, DB에는 암호화된 값만 저장한다.
- 글자는 얼굴을 가리지 않는다 (제호 별도 밴드, 커버라인·광고 카피 하단 띠, 상단 크롭).

## 설정 순서 (운영자)

1. **Supabase**: 새 프로젝트 `my-m` 생성(모모모와 분리) → SQL Editor에서
   `supabase/schema.sql` 실행.
2. **Meta 앱**: developers.facebook.com에서 앱 생성 → Instagram 제품 추가 →
   "API setup with Instagram login" → 리디렉션 URI에
   `https://my-m-eight.vercel.app/api/instagram/callback` 등록.
   - 공식 API는 프로페셔널(비즈니스·크리에이터) 계정만 지원한다. 개인 계정은 불가.
   - 본인 계정 테스트는 앱 역할(관리자/테스터)에 계정을 추가하면 심사 없이 가능하고,
     일반 공개 전에는 `instagram_business_basic` 앱 심사가 필요하다.
3. **Vercel 환경변수** (프로젝트 my-m, Production):
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`,
     `INSTAGRAM_REDIRECT_URI=https://my-m-eight.vercel.app/api/instagram/callback`
   - `SESSION_SECRET` (긴 무작위 문자열)
   - `TOKEN_ENCRYPTION_KEY` (32바이트: hex 64자 또는 base64.
     예: `openssl rand -hex 32`)
4. 재배포 후 확인: `/api/issues`가 `configured:true`, 화면 계정 탭에서 연결 →
   사진 불러오기 → PDF 발행 → 공개 갤러리에 표지 카드가 뜨는지.

주의: `TOKEN_ENCRYPTION_KEY`를 바꾸면 저장된 토큰을 읽을 수 없어 재연결이 필요하다.
