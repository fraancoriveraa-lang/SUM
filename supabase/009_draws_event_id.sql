-- ============================================================================
-- SUM · Migración 009: Vincular Sorteos (public.draws) a Eventos (group_events)
--       - Agrega draws.event_id (ON DELETE SET NULL) + índice (group_id, event_id)
--       - Actualiza create_member_draw (agrega p_event_id uuid default null)
--       - Actualiza create_items_draw (agrega p_event_id uuid default null)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Columna opcional event_id en public.draws + índice
-- ============================================================================

alter table public.draws
  add column if not exists event_id uuid null references public.group_events(id) on delete set null;

create index if not exists draws_group_event_idx
  on public.draws (group_id, event_id);

-- ============================================================================
-- 2. RPC: create_member_draw (reemplaza firma de 6 parámetros por 7 parámetros)
-- ============================================================================

drop function if exists public.create_member_draw(uuid, text, uuid[], int, uuid, text[]);

create or replace function public.create_member_draw(
  p_group_id uuid,
  p_title text,
  p_participant_ids uuid[],
  p_winner_count int default 1,
  p_excluded_previous_draw_id uuid default null,
  p_guest_names text[] default '{}'::text[],
  p_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_title text;
  v_unique_ids uuid[];
  v_requested_members integer := 0;
  v_valid_members integer := 0;
  v_bad_guest text;
  v_total_count integer := 0;
  v_creator_name text;
  v_excluded_draw_id uuid;
  v_participants jsonb;
  v_winners jsonb;
  v_draw public.draws%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para hacer un sorteo.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para el sorteo.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 100 then
    raise exception 'El título del sorteo no puede superar los 100 caracteres.'
      using errcode = '22023';
  end if;

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = p_group_id
  ) then
    raise exception 'El evento seleccionado no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  if p_participant_ids is not null and array_length(p_participant_ids, 1) is not null then
    select array_agg(distinct pid)
    into v_unique_ids
    from unnest(p_participant_ids) as pid
    where pid is not null;
  else
    v_unique_ids := '{}'::uuid[];
  end if;

  v_unique_ids := coalesce(v_unique_ids, '{}'::uuid[]);
  v_requested_members := coalesce(array_length(v_unique_ids, 1), 0);

  if v_requested_members > 0 then
    select count(*)
    into v_valid_members
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.status = 'active'
      and gm.id = any(v_unique_ids);

    if v_valid_members <> v_requested_members then
      raise exception 'Todos los integrantes seleccionados deben estar activos en el grupo.'
        using errcode = '22023';
    end if;
  end if;

  select btrim(raw_name)
  into v_bad_guest
  from unnest(coalesce(p_guest_names, '{}'::text[])) as raw_name
  where char_length(btrim(coalesce(raw_name, ''))) > 50
  limit 1;

  if v_bad_guest is not null then
    raise exception 'Cada invitado no puede superar los 50 caracteres.'
      using errcode = '22023';
  end if;

  with selected_members as (
    select
      gm.id as member_id,
      gm.display_name
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.status = 'active'
      and gm.id = any(v_unique_ids)
  ),
  raw_guests as (
    select
      btrim(t.name) as display_name,
      t.ord
    from unnest(coalesce(p_guest_names, '{}'::text[])) with ordinality as t(name, ord)
    where char_length(btrim(coalesce(t.name, ''))) > 0
  ),
  dedup_guests as (
    select distinct on (lower(rg.display_name))
      null::uuid as member_id,
      rg.display_name
    from raw_guests rg
    where not exists (
      select 1
      from selected_members sm
      where lower(sm.display_name) = lower(rg.display_name)
    )
    order by lower(rg.display_name), rg.ord
  ),
  combined_pool as (
    select member_id, display_name from selected_members
    union all
    select member_id, display_name from dedup_guests
  )
  select
    count(*),
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'member_id', cp.member_id,
          'display_name', cp.display_name
        )
        order by lower(cp.display_name), coalesce(cp.member_id::text, '')
      ),
      '[]'::jsonb
    )
  into v_total_count, v_participants
  from combined_pool cp;

  if v_total_count < 2 then
    raise exception 'Necesitás al menos 2 participantes para hacer un sorteo.'
      using errcode = '22023';
  end if;

  if v_total_count > 50 then
    raise exception 'El sorteo admite hasta 50 participantes en total.'
      using errcode = '22023';
  end if;

  if p_winner_count is null
     or p_winner_count < 1
     or p_winner_count >= v_total_count then
    raise exception 'La cantidad de ganadores debe ser entre 1 y %.',
      (v_total_count - 1)
      using errcode = '22023';
  end if;

  v_excluded_draw_id := null;
  if p_excluded_previous_draw_id is not null then
    select d.id
    into v_excluded_draw_id
    from public.draws d
    where d.id = p_excluded_previous_draw_id
      and d.group_id = p_group_id
      and d.draw_type = 'members';
  end if;

  select gm.display_name
  into v_creator_name
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  v_creator_name := coalesce(nullif(btrim(v_creator_name), ''), 'Integrante');

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'member_id', picked.member_id,
        'display_name', picked.display_name
      )
    ),
    '[]'::jsonb
  )
  into v_winners
  from (
    select
      nullif(elem ->> 'member_id', '')::uuid as member_id,
      elem ->> 'display_name' as display_name
    from jsonb_array_elements(v_participants) as elem
    order by random()
    limit p_winner_count
  ) as picked;

  insert into public.draws (
    group_id,
    event_id,
    draw_type,
    title,
    participants,
    winners,
    winner_count,
    excluded_previous_draw_id,
    created_by_user_id,
    created_by_name
  )
  values (
    p_group_id,
    p_event_id,
    'members',
    v_title,
    v_participants,
    v_winners,
    p_winner_count,
    v_excluded_draw_id,
    v_uid,
    v_creator_name
  )
  returning * into v_draw;

  return to_jsonb(v_draw);
end;
$$;

revoke all on function public.create_member_draw(uuid, text, uuid[], int, uuid, text[], uuid) from public, anon;
grant execute on function public.create_member_draw(uuid, text, uuid[], int, uuid, text[], uuid) to authenticated;

-- ============================================================================
-- 3. RPC: create_items_draw (reemplaza firma de 4 parámetros por 5 parámetros)
-- ============================================================================

drop function if exists public.create_items_draw(uuid, text, text[], int);

create or replace function public.create_items_draw(
  p_group_id uuid,
  p_title text,
  p_options text[],
  p_winner_count int default 1,
  p_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_title text;
  v_bad_option text;
  v_total_count integer := 0;
  v_creator_name text;
  v_participants jsonb;
  v_winners jsonb;
  v_draw public.draws%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para hacer un sorteo.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para el sorteo.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 100 then
    raise exception 'El título del sorteo no puede superar los 100 caracteres.'
      using errcode = '22023';
  end if;

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = p_group_id
  ) then
    raise exception 'El evento seleccionado no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  select btrim(raw_opt)
  into v_bad_option
  from unnest(coalesce(p_options, '{}'::text[])) as raw_opt
  where char_length(btrim(coalesce(raw_opt, ''))) > 80
  limit 1;

  if v_bad_option is not null then
    raise exception 'Cada opción no puede superar los 80 caracteres.'
      using errcode = '22023';
  end if;

  with raw_options as (
    select
      btrim(t.opt) as display_name,
      t.ord
    from unnest(coalesce(p_options, '{}'::text[])) with ordinality as t(opt, ord)
    where char_length(btrim(coalesce(t.opt, ''))) > 0
  ),
  dedup_options as (
    select distinct on (lower(ro.display_name))
      ro.display_name,
      ro.ord
    from raw_options ro
    order by lower(ro.display_name), ro.ord
  )
  select
    count(*),
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'member_id', null::uuid,
          'display_name', dopt.display_name
        )
        order by lower(dopt.display_name), dopt.ord
      ),
      '[]'::jsonb
    )
  into v_total_count, v_participants
  from dedup_options dopt;

  if v_total_count < 2 then
    raise exception 'Necesitás al menos 2 opciones distintas para sortear.'
      using errcode = '22023';
  end if;

  if v_total_count > 50 then
    raise exception 'El sorteo admite hasta 50 opciones.'
      using errcode = '22023';
  end if;

  if p_winner_count is null
     or p_winner_count < 1
     or p_winner_count >= v_total_count then
    raise exception 'La cantidad de ganadores debe ser entre 1 y %.',
      (v_total_count - 1)
      using errcode = '22023';
  end if;

  select gm.display_name
  into v_creator_name
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  v_creator_name := coalesce(nullif(btrim(v_creator_name), ''), 'Integrante');

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'member_id', null::uuid,
        'display_name', picked.display_name
      )
    ),
    '[]'::jsonb
  )
  into v_winners
  from (
    select elem ->> 'display_name' as display_name
    from jsonb_array_elements(v_participants) as elem
    order by random()
    limit p_winner_count
  ) as picked;

  insert into public.draws (
    group_id,
    event_id,
    draw_type,
    title,
    participants,
    winners,
    winner_count,
    excluded_previous_draw_id,
    created_by_user_id,
    created_by_name
  )
  values (
    p_group_id,
    p_event_id,
    'items',
    v_title,
    v_participants,
    v_winners,
    p_winner_count,
    null,
    v_uid,
    v_creator_name
  )
  returning * into v_draw;

  return to_jsonb(v_draw);
end;
$$;

revoke all on function public.create_items_draw(uuid, text, text[], int, uuid) from public, anon;
grant execute on function public.create_items_draw(uuid, text, text[], int, uuid) to authenticated;

commit;
