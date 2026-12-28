-- ============================================================================
-- SUM · Migración 021: Asistentes opcionales en eventos (group_events)
--       - Columna public.group_events.participant_member_ids uuid[] null
--         (null = todos los integrantes del grupo)
--       - Actualiza create_group_event y update_group_event agregando
--         p_participant_member_ids uuid[] default null al final (dropeando
--         firmas previas para evitar overloads ambiguos en PostgREST)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Columna incremental en public.group_events
-- ============================================================================

alter table public.group_events
  add column if not exists participant_member_ids uuid[] null;

-- ============================================================================
-- 2. RPC: create_group_event (con p_participant_member_ids opcional)
-- ============================================================================

drop function if exists public.create_group_event(uuid, text, date);
drop function if exists public.create_group_event(uuid, text, date, date);

create or replace function public.create_group_event(
  p_group_id uuid,
  p_title text,
  p_event_date date default null,
  p_end_date date default null,
  p_participant_member_ids uuid[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_title text;
  v_participants uuid[] := null;
  v_valid_count integer;
  v_created public.group_events%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para crear un evento.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para el evento.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 80 then
    raise exception 'El título del evento no puede superar los 80 caracteres.'
      using errcode = '22023';
  end if;

  if p_end_date is not null then
    if p_event_date is null then
      raise exception 'Indicá la fecha de inicio antes de elegir la fecha de fin.'
        using errcode = '22023';
    end if;
    if p_end_date < p_event_date then
      raise exception 'La fecha de fin no puede ser anterior al inicio.'
        using errcode = '22023';
    end if;
  end if;

  if p_participant_member_ids is not null then
    select array_agg(uid order by first_ord)
    into v_participants
    from (
      select uid, min(ord) as first_ord
      from unnest(p_participant_member_ids) with ordinality as u(uid, ord)
      where uid is not null
      group by uid
    ) dedup;

    if v_participants is null or coalesce(array_length(v_participants, 1), 0) = 0 then
      v_participants := null;
    else
      select count(*)
      into v_valid_count
      from public.group_members gm
      where gm.group_id = p_group_id
        and gm.id = any(v_participants);

      if v_valid_count <> array_length(v_participants, 1) then
        raise exception 'Hay asistentes que no pertenecen a este grupo.'
          using errcode = '22023';
      end if;
    end if;
  end if;

  insert into public.group_events (
    group_id,
    title,
    event_date,
    end_date,
    participant_member_ids,
    created_by_user_id
  )
  values (
    p_group_id,
    v_title,
    p_event_date,
    p_end_date,
    v_participants,
    v_uid
  )
  returning * into v_created;

  return to_jsonb(v_created);
end;
$$;

revoke all on function public.create_group_event(uuid, text, date, date, uuid[]) from public, anon;
grant execute on function public.create_group_event(uuid, text, date, date, uuid[]) to authenticated;

-- ============================================================================
-- 3. RPC: update_group_event (con p_participant_member_ids opcional)
-- ============================================================================

drop function if exists public.update_group_event(uuid, text, date);
drop function if exists public.update_group_event(uuid, text, date, date);

create or replace function public.update_group_event(
  p_event_id uuid,
  p_title text,
  p_event_date date default null,
  p_end_date date default null,
  p_participant_member_ids uuid[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_event public.group_events%rowtype;
  v_updated public.group_events%rowtype;
  v_title text;
  v_participants uuid[] := null;
  v_valid_count integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para editar un evento.'
      using errcode = '42501';
  end if;

  if p_event_id is null then
    raise exception 'Falta indicar el evento.'
      using errcode = '22023';
  end if;

  select *
  into v_event
  from public.group_events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'No se encontró el evento.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_event.group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para el evento.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 80 then
    raise exception 'El título del evento no puede superar los 80 caracteres.'
      using errcode = '22023';
  end if;

  if p_end_date is not null then
    if p_event_date is null then
      raise exception 'Indicá la fecha de inicio antes de elegir la fecha de fin.'
        using errcode = '22023';
    end if;
    if p_end_date < p_event_date then
      raise exception 'La fecha de fin no puede ser anterior al inicio.'
        using errcode = '22023';
    end if;
  end if;

  if p_participant_member_ids is not null then
    select array_agg(uid order by first_ord)
    into v_participants
    from (
      select uid, min(ord) as first_ord
      from unnest(p_participant_member_ids) with ordinality as u(uid, ord)
      where uid is not null
      group by uid
    ) dedup;

    if v_participants is null or coalesce(array_length(v_participants, 1), 0) = 0 then
      v_participants := null;
    else
      select count(*)
      into v_valid_count
      from public.group_members gm
      where gm.group_id = v_event.group_id
        and gm.id = any(v_participants);

      if v_valid_count <> array_length(v_participants, 1) then
        raise exception 'Hay asistentes que no pertenecen a este grupo.'
          using errcode = '22023';
      end if;
    end if;
  end if;

  update public.group_events
  set
    title = v_title,
    event_date = p_event_date,
    end_date = p_end_date,
    participant_member_ids = v_participants
  where id = v_event.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.update_group_event(uuid, text, date, date, uuid[]) from public, anon;
grant execute on function public.update_group_event(uuid, text, date, date, uuid[]) to authenticated;

commit;
