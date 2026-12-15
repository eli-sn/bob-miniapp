-- Debt Run live co-op backend (Supabase / Postgres).
-- Phones never write game state, only an append-only, ordered log of actions per party.
-- The public (anon / publishable) key can: read parties and actions, create a party, append an action.
-- It cannot update or delete anything. No player names or ids beyond a random per-phone token are stored.

create table if not exists public.dr_rooms (
  code text primary key check (code ~ '^[A-Z]{4}$'),
  seed integer not null,
  created_at timestamptz not null default now()
);

create table if not exists public.dr_actions (
  room text not null references public.dr_rooms(code) on delete cascade,
  seq integer not null,
  a jsonb not null check (octet_length(a::text) < 4000),
  created_at timestamptz not null default now(),
  primary key (room, seq)
);

alter table public.dr_rooms enable row level security;
alter table public.dr_actions enable row level security;

drop policy if exists "read recent rooms" on public.dr_rooms;
create policy "read recent rooms" on public.dr_rooms for select to anon, authenticated using (true);
drop policy if exists "read actions" on public.dr_actions;
create policy "read actions" on public.dr_actions for select to anon, authenticated using (true);

revoke insert, update, delete, truncate on public.dr_rooms, public.dr_actions from anon, authenticated;

-- open a party: random 4-letter code + seed. Also sweeps parties older than 14 days.
create or replace function public.dr_create_room()
returns table (code text, seed integer)
language plpgsql security definer set search_path = public as $$
declare c text; s integer;
begin
  delete from public.dr_rooms r where r.created_at < now() - interval '14 days';
  if (select count(*) from public.dr_rooms r where r.created_at > now() - interval '1 hour') > 50 then
    raise exception 'too many parties, try later';
  end if;
  loop
    c := (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ', 1 + floor(random() * 24)::int, 1), '') from generate_series(1, 4));
    exit when not exists (select 1 from public.dr_rooms r where r.code = c);
  end loop;
  s := floor(random() * 2147483647)::int;
  insert into public.dr_rooms(code, seed) values (c, s);
  return query select c, s;
end $$;

-- append one action; the server hands out the next sequence number so every phone sees one order.
create or replace function public.dr_push(p_room text, p_a jsonb)
returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not exists (select 1 from public.dr_rooms r where r.code = p_room) then raise exception 'no such party'; end if;
  if jsonb_typeof(p_a) <> 'object' or octet_length(p_a::text) >= 4000 then raise exception 'bad action'; end if;
  perform pg_advisory_xact_lock(hashtext('dr:' || p_room));
  select coalesce(max(seq), 0) + 1 into n from public.dr_actions where room = p_room;
  if n > 20000 then raise exception 'party log full'; end if;
  insert into public.dr_actions(room, seq, a) values (p_room, n, p_a);
  return n;
end $$;

revoke all on function public.dr_create_room() from public;
revoke all on function public.dr_push(text, jsonb) from public;
grant execute on function public.dr_create_room() to anon, authenticated;
grant execute on function public.dr_push(text, jsonb) to anon, authenticated;

-- realtime: phones get new actions pushed as they're inserted
do $$ begin
  alter publication supabase_realtime add table public.dr_actions;
exception when duplicate_object then null; end $$;
