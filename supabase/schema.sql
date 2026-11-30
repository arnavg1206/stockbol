-- StockBol accounts. Run once in Supabase: SQL Editor > New query > paste > Run.
create table if not exists public.stockbol_accounts (
  phone        text primary key,
  pin_hash     text not null,
  salt         text not null,
  data         jsonb not null default '{}'::jsonb,
  version      bigint not null default 1,
  attempts     int not null default 0,
  locked_until timestamptz,
  created_at   timestamptz not null default now()
);

-- Only the server (secret key) may touch accounts: row level security with no policies blocks everyone else.
alter table public.stockbol_accounts enable row level security;
revoke all on public.stockbol_accounts from anon, authenticated;

-- Counts a PIN attempt in one step, so many guesses sent at once cannot slip past the lock.
-- Five wrong PINs lock the number for 15 minutes. A correct PIN resets the count.
create or replace function public.stockbol_attempt(p_phone text)
returns setof public.stockbol_accounts
language sql
as $$
  update public.stockbol_accounts
     set attempts     = case when attempts >= 4 then 0 else attempts + 1 end,
         locked_until = case when attempts >= 4 then now() + interval '15 minutes' else locked_until end
   where phone = p_phone
     and (locked_until is null or locked_until < now())
  returning *;
$$;
revoke execute on function public.stockbol_attempt(text) from public, anon, authenticated;
grant execute on function public.stockbol_attempt(text) to service_role;
grant select, insert, update, delete on public.stockbol_accounts to service_role;
