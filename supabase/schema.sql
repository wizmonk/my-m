-- My.M 전용 Supabase 스키마 (독립 서비스: 모모모 매거진과 별도 프로젝트 권장)
-- Supabase 대시보드 > SQL Editor에 붙여넣어 실행한다. 여러 번 실행해도 안전하다.
--
-- 설계 원칙
-- - 모든 테이블 RLS 활성화 + anon/authenticated 권한 회수 + 정책 없음.
--   즉 브라우저에서 직접 접근할 수 없고, Vercel API(service_role)만 읽고 쓴다.
-- - 인스타 액세스 토큰은 평문 저장 금지: API가 AES-256-GCM으로 암호화한 값만 넣는다.
-- - 공개 갤러리는 API(GET /api/issues)가 공개 컬럼만 골라 반환한다.

create extension if not exists pgcrypto;

-- 본인 계정 연결 정보 (인스타 공식 API 인증을 마친 계정만 들어온다)
create table if not exists public.mym_accounts (
  ig_user_id text primary key,
  username text not null check (char_length(username) between 1 and 64),
  account_type text,
  access_token_encrypted text not null,
  token_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 발행본 (PDF 출력 = 발행). 호수는 계정별로 유일하다.
create table if not exists public.mym_issues (
  id uuid primary key default gen_random_uuid(),
  ig_user_id text not null references public.mym_accounts(ig_user_id) on delete cascade,
  username text not null check (char_length(username) between 1 and 64),
  vol integer not null check (vol >= 1),
  style text not null default 'auto' check (style in ('auto','a','b','c')),
  page_count integer not null check (page_count between 1 and 10),
  cover_thumbnail text check (cover_thumbnail is null or char_length(cover_thumbnail) <= 300000),
  layout jsonb not null default '[]'::jsonb,
  published_at timestamptz not null default now(),
  unique (ig_user_id, vol)
);
create index if not exists mym_issues_published_idx
  on public.mym_issues (published_at desc);
create index if not exists mym_issues_username_idx
  on public.mym_issues (username, vol desc);

-- 이전 발행에 쓴 사진 (다음 호에서 제외하기 위한 서버 기록)
-- photo_key: 인스타 게시물은 'ig:<media_id>', 업로드 사진은 브라우저 해시 키.
create table if not exists public.mym_used_photos (
  ig_user_id text not null references public.mym_accounts(ig_user_id) on delete cascade,
  photo_key text not null check (char_length(photo_key) between 1 and 128),
  issue_id uuid references public.mym_issues(id) on delete set null,
  first_used_at timestamptz not null default now(),
  primary key (ig_user_id, photo_key)
);

alter table public.mym_accounts enable row level security;
alter table public.mym_issues enable row level security;
alter table public.mym_used_photos enable row level security;

revoke all on public.mym_accounts from anon, authenticated;
revoke all on public.mym_issues from anon, authenticated;
revoke all on public.mym_used_photos from anon, authenticated;
-- 정책을 만들지 않는다: service_role(API)만 접근한다.
