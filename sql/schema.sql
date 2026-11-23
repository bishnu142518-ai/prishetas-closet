-- ============================================================
-- Prisheta's Closet — Supabase setup
-- Run this once in Supabase → SQL Editor → New query → Run.
-- It creates the synced wardrobe tables, locks them to each
-- signed-in user, and prepares the photo bucket.
-- ============================================================

-- 1. synced wardrobe ------------------------------------------------
create table if not exists public.items (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.outfits (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists items_user_idx on public.items (user_id, updated_at desc);
create index if not exists outfits_user_idx on public.outfits (user_id, updated_at desc);

alter table public.items enable row level security;
alter table public.outfits enable row level security;

-- each person only sees and edits their own row
drop policy if exists "items are private" on public.items;
create policy "items are private"
  on public.items for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "outfits are private" on public.outfits;
create policy "outfits are private"
  on public.outfits for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 2. photo bucket ---------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wardrobe', 'wardrobe', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- public read so the app can show the photos; writes stay owner-only
drop policy if exists "wardrobe photos are readable" on storage.objects;
create policy "wardrobe photos are readable"
  on storage.objects for select
  using (bucket_id = 'wardrobe');

drop policy if exists "wardrobe photos are insertable by owner" on storage.objects;
create policy "wardrobe photos are insertable by owner"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'wardrobe'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "wardrobe photos are updatable by owner" on storage.objects;
create policy "wardrobe photos are updatable by owner"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'wardrobe'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'wardrobe'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "wardrobe photos are deletable by owner" on storage.objects;
create policy "wardrobe photos are deletable by owner"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'wardrobe'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
