# My.M — 내 사진 패션잡지 놀이

모모모 매거진과 **독립 서비스**다. 저장소 `wizmonk/my-m`, 공개 주소 https://my-m-eight.vercel.app

## 구성

- `index.html` — 지면 시스템 (좌측 탭, 최대 10페이지, 가상 광고 2페이지, 뒷표지 인스타 QR,
  레이어 배치·풀샷 1장, 스타일 3종, PDF 저장 = 발행). 전체 보기는 개별 페이지와
  같은 디자인 크기로 렌더링한 뒤 통째로 축소해 개별 보기와 같은 모양으로 보인다.
  게시물 선택은 기간(시작일~종료일)·검색어(캡션·해시태그) 조건으로 검색하면 해당
  게시물만 목록에 나오고 그 게시물이 선택으로 확정돼 사진이 바로 등록·지면 반영되며
  (초기화하면 전체 게시물로 지면까지 되돌아간다), 선택한 게시물의 사진만 등록된다(선택 해제·업로드·샘플·연결 해제 시
  ‘내 사진 올리기’에 남은 사진은 지워진다). 사진 셔플은 레이아웃 템플릿을 유지한 채
  사진 순서만 섞으며(인스타는 게시물 단위·캐러셀 내부 순서 유지, 업로드는 한 장씩),
  레이아웃 셔플과 분리돼 있다. 다수 배치 사진의 빈공간은 캡션 분위기에 맞춘
  캔버스 생성 이미지(배경·타일)와 하단 이모지 장식으로 채우고, 선택된 메인
  사진 인물의 피부톤·머리 색/길이·옷 형태(원피스·코트·스커트·바지)/패턴/소매·
  신발·포인트 색을 읽어 그 인물의 미니미 소품(고품질 SVG, 캡션 분위기 포즈)을
  만들어 하단 빈 모서리에 배치한다(얼굴 인식·신원 판정 없이 색상·형태 단서만
  사용, 읽을 수 없으면 분위기 팔레트로 대체, 얼굴을 가리지 않음).
  생성 미니미 스티커 70종(빨간 가디건 10종·회색 스웨터 10종·추가 5종류 각
  10종, 외부 흰 테두리 투명 PNG)을 모두 섞어서 화보 페이지 하단 빈 모서리에
  랜덤 배치한다(못 불러오면 SVG 미니미로 대체).
  문구 작성 카드에서는 페이지마다 70종 썸네일에서 미니미를 골라 여러 개
  추가·삭제할 수 있고, 각 미니미의 가로·세로 위치와 크기를 슬라이더로
  조정한다(기본 위치는 얼굴을 피한 아래쪽, 화보·광고는 자동 미니미 끄기
  가능). 직접 고른 미니미는 화면과 PDF에 보이는 대로 반영된다.
  스티커 다운로드는 앱에서 제공하지 않는다.
  스티커 관리에서는 내 스티커 이미지를 업로드해 브라우저(localStorage)에
  저장하고, 목록 켜기/끄기·개별 켜기/끄기·삭제·이름 바꾸기를 할 수 있다.
  켜 둔 스티커만 미니미 선택·랜덤·자동 배치에 나오며, 내 스티커는
  dataURL로 화면과 PDF에 그대로 반영된다. 기본 스티커는 삭제 대신 꺼 둔다.
- `assets/mini/` — 미니미 스티커 PNG 70종
  (`red-1.png`~`red-10.png`, `gray-1.png`~`gray-10.png`,
  `mini1-01.png`~`mini5-10.png`, 흰 배경 투명 처리 + 외부 흰 테두리)
- `api/instagram/auth.js` — 본인 계정 연결 시작 (Meta 통합 로그인,
  `facebook.com/dialog/oauth?client_id&config_id&redirect_uri&response_type=code`)
- `api/instagram/callback.js` — `graph.facebook.com` 토큰 교환, 권한·공유 계정
  확인, 토큰 암호화 저장, 세션 발급
- `api/instagram/media.js` — 공유된 본인 계정 재확인 후 게시물 조회
  (캐러셀 자식 사진 전부 + 캡션 원문, 게시물 단위 `posts` 응답),
  계정 전환, 이전 발행 사진 키. 공유 목록 30초·게시물 60초 인메모리 캐시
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
2. **Meta 앱 (통합 로그인)**: developers.facebook.com에서 앱 생성 →
   Instagram 사용 사례 → "API setup with Unified login" → 구성(Configuration) 생성.
   - 자산: Instagram 계정(필수)만. 광고 계정 자산은 끈다.
   - 권한: 읽기 전용이면 `instagram_basic`만 남긴다. 템플릿 기본값인
     광고/메시지/댓글/게시 권한은 지운다.
     주의: `instagram_business_basic`은 옛 Instagram Login 권한명이라
     통합 로그인 구성에서는 동작하지 않는다.
   - 토큰: 시스템 사용자 토큰, 만료 Never 권장 (갱신 흐름 없음).
   - 리디렉션 URI에 `https://my-m-eight.vercel.app/api/instagram/callback` 등록,
     구성 ID(`config_id`) 복사.
   - 프로페셔널(비즈니스·크리에이터) 계정이 Meta 비즈니스 포트폴리오에 있어야
     한다. Facebook 페이지는 필요 없다. 개인 계정은 불가.
   - 본인 계정 테스트는 앱 역할(Instagram 테스터 등)에 계정을 추가하면 심사 없이
     가능하고, 일반 공개 전에는 `instagram_basic` 앱 심사가 필요하다.
3. **Vercel 환경변수** (프로젝트 my-m, Production):
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_CONFIG_ID`,
     `INSTAGRAM_REDIRECT_URI=https://my-m-eight.vercel.app/api/instagram/callback`
   - (선택) `GRAPH_API_VERSION` — 기본 `v27.0`
   - `SESSION_SECRET` (긴 무작위 문자열)
   - `TOKEN_ENCRYPTION_KEY` (32바이트: hex 64자 또는 base64.
     예: `openssl rand -hex 32`)
4. 재배포 후 확인: `/api/issues`가 `configured:true`, 화면 계정 탭에서
   "인스타그램 연결하고 사진 불러오기" 한 번 → 게시물이 자동으로 불러와지고
   선택 목록이 뜨는지 → 체크를 바꿔 지면이 바로 바뀌는지 → PDF 발행 →
   공개 갤러리에 표지 카드가 뜨는지.

주의: `TOKEN_ENCRYPTION_KEY`를 바꾸면 저장된 토큰을 읽을 수 없어 재연결이 필요하다.
옛 Instagram Login으로 연결된 행(`account_type`이 `unified`가 아님)은 통합
로그인 토큰이 아니므로, 화면에서 다시 연결해야 사진 조회·발행이 된다.
