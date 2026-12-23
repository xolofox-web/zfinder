-- Penyimpanan error bot untuk Telegram webhook + route API Vercel.
-- Jalankan manual di Supabase SQL Editor. Jangan dipasang otomatis.
-- Retensi: 30 hari (lihat file retention terpisah).

create table if not exists public.bot_errors (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  environment text not null default 'production',
  source text not null,
  function_name text not null,
  route text,
  error_name text,
  message text not null check (char_length(message) between 1 and 1000),
  http_status smallint,
  request_id text,
  constraint bot_errors_source_len check (char_length(source) between 1 and 80),
  constraint bot_errors_function_len check (char_length(function_name) between 1 and 120),
  constraint bot_errors_route_len check (route is null or char_length(route) <= 200),
  constraint bot_errors_request_id_len check (request_id is null or char_length(request_id) <= 200)
);

create index if not exists bot_errors_created_at_idx
  on public.bot_errors (created_at desc);

create index if not exists bot_errors_source_fn_idx
  on public.bot_errors (source, function_name, created_at desc);

alter table public.bot_errors enable row level security;

revoke all on table public.bot_errors from anon, authenticated;

-- Tidak ada policy untuk anon/authenticated.
-- Akses hanya service role (server) atau owner lewat Supabase SQL Editor.