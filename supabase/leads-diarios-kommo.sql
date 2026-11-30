-- Leads diários montados a partir do Kommo.
-- Rode no SQL Editor depois de supabase/schema.sql e supabase/kommo.sql. Depois rode "Trazer histórico" em Configurações do Kommo,
-- para a leitura guardar o motivo de perda, as tags e os campos de lista dos negócios que já estavam no banco.
-- O de-para diz qual motivo da dashboard cada marcação do Kommo vira. O dia que alguém editou à mão nunca é sobrescrito sem confirmação.

create table if not exists public.kommo_lead_marks (
  account_id bigint not null,
  lead_id bigint not null,
  loss_reason_id bigint,
  loss_reason text not null default '',
  tags text[] not null default '{}',
  fields jsonb not null default '[]'::jsonb,
  synced_at timestamptz not null default now(),
  primary key (account_id, lead_id)
);

create table if not exists public.kommo_day_rules (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('loss_reason', 'field', 'tag', 'status')),
  match_key text not null,
  match_label text not null default '',
  category_id text not null references public.categories(id) on delete cascade,
  updated_at timestamptz not null default now(),
  unique (source, match_key)
);

create table if not exists public.kommo_day_settings (
  id boolean primary key default true check (id),
  auto boolean not null default false,
  start_day date,
  pipeline_ids bigint[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.days add column if not exists source text not null default 'manual';
alter table public.days add column if not exists kommo_at timestamptz;
alter table public.days drop constraint if exists days_source_check;
alter table public.days add constraint days_source_check check (source in ('manual', 'kommo'));

do $$
declare
  tbl text;
begin
  foreach tbl in array array['kommo_lead_marks', 'kommo_day_rules', 'kommo_day_settings']
  loop
    execute format('alter table public.%1$s enable row level security', tbl);
    execute format('drop policy if exists "authenticated manage %1$s" on public.%1$s', tbl);
    execute format('create policy "authenticated manage %1$s" on public.%1$s for all to authenticated using (true) with check (true)', tbl);
    execute format('revoke all on public.%1$s from anon', tbl);
    execute format('grant select, insert, update, delete on public.%1$s to authenticated', tbl);
    execute format('grant select, insert, update, delete on public.%1$s to service_role', tbl);
  end loop;
end $$;

grant select, insert, update, delete on public.days, public.day_counts to service_role;
grant select on public.categories to service_role;
grant insert on public.change_log to service_role;

-- Qualquer gravação fora de kommo_write_days marca o dia como editado à mão.
create or replace function public.days_mark_manual() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('app.kommo_days', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'days' then
    new.source := 'manual';
    return new;
  end if;
  update public.days set source = 'manual'
  where day = coalesce(new.day, old.day) and source <> 'manual';
  return coalesce(new, old);
end $$;

drop trigger if exists days_mark_manual on public.days;
create trigger days_mark_manual before insert or update on public.days
for each row execute function public.days_mark_manual();

drop trigger if exists day_counts_mark_manual on public.day_counts;
create trigger day_counts_mark_manual after insert or update or delete on public.day_counts
for each row execute function public.days_mark_manual();

create or replace function public.kommo_daily_leads(p_account bigint, p_from timestamptz, p_to timestamptz)
returns table (
  id bigint,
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
  select l.id, l.created_at, l.pipeline_id, l.status_id,
         m.loss_reason_id, coalesce(m.loss_reason, ''), coalesce(m.tags, '{}'), coalesce(m.fields, '[]'::jsonb)
  from public.kommo_leads l
  left join public.kommo_lead_marks m on m.account_id = l.account_id and m.lead_id = l.id
  where l.account_id = p_account
    and not l.is_deleted
    and l.created_at >= p_from
    and l.created_at < p_to
  order by l.created_at, l.id
$$;

-- p_days: [{ "day": "2026-11-10", "pending": 2, "counts": { "curriculo": 5 }, "summary": "..." }]
-- p_force: dias editados à mão que a pessoa confirmou trocar pelos números do Kommo.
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
    select d.source into v_source from public.days d where d.day = v_day;
    if v_source = 'manual' and not (v_day = any(coalesce(p_force, '{}'))) then
      v_kept := v_kept + 1;
      continue;
    end if;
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

revoke all on function public.kommo_daily_leads(bigint, timestamptz, timestamptz) from public, anon;
revoke all on function public.kommo_write_days(jsonb, date[], text) from public, anon;
grant execute on function public.kommo_daily_leads(bigint, timestamptz, timestamptz) to authenticated, service_role;
grant execute on function public.kommo_write_days(jsonb, date[], text) to authenticated, service_role;
