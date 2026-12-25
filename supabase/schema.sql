-- Solon Watch accounts database. Paste all of this into Supabase: SQL Editor > New query > Run.
-- It is safe to run more than once.
--
-- What it stores, and nothing else:
--   profiles: each person's ZIP code, district and whether the daily digest is on
--   follows:  the bills each person follows
-- Email addresses stay in Supabase's own sign-in system (auth.users).
-- Row-level security means a signed-in person can read and change only their own rows.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  zip text check (zip is null or zip ~ '^[0-9]{5}$'),
  district text check (district is null or district ~ '^[A-Z]{2}-([0-9]{2}|AL)$'),
  digest boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.follows (
  user_id uuid not null references auth.users (id) on delete cascade,
  bill_id text not null check (bill_id ~ '^[a-z]+[0-9]+-[0-9]+$'),
  created_at timestamptz not null default now(),
  primary key (user_id, bill_id)
);

alter table public.profiles enable row level security;
alter table public.follows enable row level security;

drop policy if exists "own profile: read" on public.profiles;
drop policy if exists "own profile: add" on public.profiles;
drop policy if exists "own profile: change" on public.profiles;
drop policy if exists "own profile: remove" on public.profiles;
create policy "own profile: read" on public.profiles for select to authenticated using (auth.uid() = id);
create policy "own profile: add" on public.profiles for insert to authenticated with check (auth.uid() = id);
create policy "own profile: change" on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
create policy "own profile: remove" on public.profiles for delete to authenticated using (auth.uid() = id);

drop policy if exists "own follows: read" on public.follows;
drop policy if exists "own follows: add" on public.follows;
drop policy if exists "own follows: remove" on public.follows;
create policy "own follows: read" on public.follows for select to authenticated using (auth.uid() = user_id);
create policy "own follows: add" on public.follows for insert to authenticated with check (auth.uid() = user_id);
create policy "own follows: remove" on public.follows for delete to authenticated using (auth.uid() = user_id);

-- Limit on follows per person, so one account can't fill the free database.
create or replace function public.follows_limit() returns trigger language plpgsql as $$
begin
  if (select count(*) from public.follows where user_id = new.user_id) >= 200 then
    raise exception 'You can follow up to 200 bills.';
  end if;
  return new;
end $$;
drop trigger if exists follows_limit on public.follows;
create trigger follows_limit before insert on public.follows for each row execute function public.follows_limit();

-- "Delete my account": removes the person's sign-in record, which also removes their
-- profile and follows (on delete cascade). Runs only for the signed-in person.
create or replace function public.delete_me() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_me() from public, anon;
grant execute on function public.delete_me() to authenticated;
