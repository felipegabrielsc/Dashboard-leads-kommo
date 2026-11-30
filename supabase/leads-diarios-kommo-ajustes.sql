-- Ajustes dos leads diários pelo Kommo: marcação ignorada, nome do negócio na conferência e remoção de dias.
-- Rode no SQL Editor depois de supabase/leads-diarios-kommo.sql. Pode rodar de novo sem problema.

-- Regra "Ignorar": o negócio com essa marcação não conta em dia nenhum, nem como pendente.
alter table public.kommo_day_rules add column if not exists ignore boolean not null default false;
alter table public.kommo_day_rules alter column category_id drop not null;
alter table public.kommo_day_rules drop constraint if exists kommo_day_rules_target_check;
alter table public.kommo_day_rules add constraint kommo_day_rules_target_check
  check ((ignore and category_id is null) or (not ignore and category_id is not null));

-- Dia removido: a rodada automática não o cria de novo. Só volta quando alguém o lança na prévia.
create table if not exists public.kommo_day_skips (
  day date primary key,
  created_at timestamptz not null default now()
);

alter table public.kommo_day_skips enable row level security;
drop policy if exists "authenticated manage kommo_day_skips" on public.kommo_day_skips;
create policy "authenticated manage kommo_day_skips" on public.kommo_day_skips for all to authenticated using (true) with check (true);
revoke all on public.kommo_day_skips from anon;
grant select, insert, update, delete on public.kommo_day_skips to authenticated, service_role;

-- Vale também para o dia excluído na tela de Leads diários.
create or replace function public.days_remember_removed() returns trigger
language plpgsql
set search_path = public
as $$
begin
  insert into public.kommo_day_skips (day) values (old.day)
  on conflict (day) do update set created_at = now();
  return old;
end $$;

drop trigger if exists days_remember_removed on public.days;
create trigger days_remember_removed after delete on public.days
for each row execute function public.days_remember_removed();

drop function if exists public.kommo_daily_leads(bigint, timestamptz, timestamptz);
create function public.kommo_daily_leads(p_account bigint, p_from timestamptz, p_to timestamptz)
returns table (
  id bigint,
  name text,
  created_at timestamptz,
  pipeline_id bigint,
  status_id bigint,
  loss_reason_id bigint,
  loss_reason text,
  tags text[],
  fields jsonb
)
language sql
stable
security invoker
set search_path = public
as $$
  select l.id, l.name, l.created_at, l.pipeline_id, l.status_id,
         m.loss_reason_id, coalesce(m.loss_reason, ''), coalesce(m.tags, '{}'), coalesce(m.fields, '[]'::jsonb)
  from public.kommo_leads l
  left join public.kommo_lead_marks m on m.account_id = l.account_id and m.lead_id = l.id
  where l.account_id = p_account
    and not l.is_deleted
    and l.created_at >= p_from
    and l.created_at < p_to
  order by l.created_at, l.id
$$;

-- p_force: dias editados à mão ou removidos que a pessoa confirmou lançar com os números do Kommo.
create or replace function public.kommo_write_days(p_days jsonb, p_force date[] default '{}', p_actor text default 'Kommo')
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_item jsonb;
  v_day date;
  v_source text;
  v_skipped boolean;
  v_forced boolean;
  v_pending integer;
  v_created integer := 0;
  v_updated integer := 0;
  v_kept integer := 0;
begin
  perform set_config('app.kommo_days', 'on', true);
  for v_item in select value from jsonb_array_elements(coalesce(p_days, '[]'::jsonb))
  loop
    v_day := (v_item->>'day')::date;
    v_pending := greatest(0, coalesce((v_item->>'pending')::integer, 0));
    v_source := null;
    select d.source into v_source from public.days d where d.day = v_day;
    v_skipped := exists (select 1 from public.kommo_day_skips s where s.day = v_day);
    v_forced := v_day = any(coalesce(p_force, '{}'));
    if (v_source = 'manual' or (v_source is null and v_skipped)) and not v_forced then
      v_kept := v_kept + 1;
      continue;
    end if;
    delete from public.kommo_day_skips where day = v_day;
    insert into public.days (day, review, pending_count, declared_quantity, source, kommo_at)
    values (v_day, case when v_pending > 0 then 'pendente' else 'ok' end, v_pending, null, 'kommo', now())
    on conflict (day) do update set
      review = excluded.review,
      pending_count = excluded.pending_count,
      declared_quantity = null,
      source = 'kommo',
      kommo_at = now();
    delete from public.day_counts where day = v_day;
    insert into public.day_counts (day, category_id, value)
    select v_day, c.key, c.value::integer
    from jsonb_each_text(coalesce(v_item->'counts', '{}'::jsonb)) c
    join public.categories cat on cat.id = c.key
    where c.value::integer > 0;
    insert into public.change_log (actor, kind, day, summary)
    values (p_actor, 'kommo', v_day, coalesce(nullif(v_item->>'summary', ''), 'Dia montado pelo Kommo.'));
    if v_source is null then
      v_created := v_created + 1;
    else
      v_updated := v_updated + 1;
    end if;
  end loop;
  return jsonb_build_object('created', v_created, 'updated', v_updated, 'kept', v_kept);
end $$;

-- Remove os dias do período. p_only_kommo = true deixa de fora os dias editados à mão.
-- p_dry_run = true só devolve quais dias sairiam.
create or replace function public.kommo_remove_days(
  p_from date,
  p_to date,
  p_only_kommo boolean default true,
  p_dry_run boolean default false,
  p_actor text default 'conta'
) returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_days date[];
  v_manual integer;
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Período inválido.';
  end if;
  select coalesce(array_agg(d.day order by d.day), '{}') into v_days
  from public.days d
  where d.day between p_from and p_to
    and (not p_only_kommo or d.source = 'kommo');
  select count(*) into v_manual
  from public.days d
  where d.day between p_from and p_to and d.source = 'manual';
  if p_dry_run then
    return jsonb_build_object('days', to_jsonb(v_days), 'manual', v_manual);
  end if;
  perform set_config('app.kommo_days', 'on', true);
  delete from public.days where day = any(v_days);
  insert into public.kommo_day_skips (day)
  select unnest(v_days)
  on conflict (day) do update set created_at = now();
  insert into public.change_log (actor, kind, day, summary)
  select p_actor, 'dia', x, 'Removeu o lançamento do dia pela tela do Kommo.'
  from unnest(v_days) as x;
  return jsonb_build_object('days', to_jsonb(v_days), 'manual', v_manual, 'removed', coalesce(array_length(v_days, 1), 0));
end $$;

revoke all on function public.kommo_daily_leads(bigint, timestamptz, timestamptz) from public, anon;
revoke all on function public.kommo_write_days(jsonb, date[], text) from public, anon;
revoke all on function public.kommo_remove_days(date, date, boolean, boolean, text) from public, anon;
grant execute on function public.kommo_daily_leads(bigint, timestamptz, timestamptz) to authenticated, service_role;
grant execute on function public.kommo_write_days(jsonb, date[], text) to authenticated, service_role;
grant execute on function public.kommo_remove_days(date, date, boolean, boolean, text) to authenticated, service_role;
