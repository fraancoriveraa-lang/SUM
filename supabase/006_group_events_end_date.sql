-- ============================================================================
-- SUM · Migración 006: Rango de fechas opcional en eventos (group_events.end_date
--       + actualización de create_group_event y update_group_event)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Columna opcional end_date + check constraint idempotente en group_events
-- ============================================================================

alter table public.group_events
  add column if not exists end_date date null;

alter table public.group_events
  drop constraint if exists group_events_end_date_valid;

alter table public.group_events
  add constraint group_events_end_date_valid
  check (
    end_date is null
    or (event_date is not null and end_date >= event_date)
  );

-- ============================================================================
-- 2. RPC: create_group_event (reemplaza firma de 3 parámetros por 4 parámetros)
-- ============================================================================

drop function if exists public.create_group_event(uuid, text, date);

create or replace function public.create_group_event(
  p_group_id uuid,
  p_title text,
  p_event_date date default null,
  p_end_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_title text;
  v_event public.group_events%rowtype;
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

  if p_end_date is not null and p_event_date is null then
    raise exception 'Para indicar una fecha de fin primero elegí la fecha de inicio.'
      using errcode = '22023';
  end if;

  if p_end_date is not null and p_end_date < p_event_date then
    raise exception 'La fecha de fin no puede ser anterior a la fecha de inicio.'
      using errcode = '22023';
  end if;

  insert into public.group_events (
    group_id,
    title,
    event_date,
    end_date,
    created_by_user_id
  )
  values (
    p_group_id,
    v_title,
    p_event_date,
    p_end_date,
    v_uid
  )
  returning * into v_event;

  return to_jsonb(v_event);
end;
$$;

revoke all on function public.create_group_event(uuid, text, date, date) from public, anon;
grant execute on function public.create_group_event(uuid, text, date, date) to authenticated;

-- ============================================================================
-- 3. RPC: update_group_event (reemplaza firma de 3 parámetros por 4 parámetros)
-- ============================================================================

drop function if exists public.update_group_event(uuid, text, date);

create or replace function public.update_group_event(
  p_event_id uuid,
  p_title text,
  p_event_date date default null,
  p_end_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.group_events%rowtype;
  v_updated public.group_events%rowtype;
  v_title text;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para editar un evento.'
      using errcode = '42501';
  end if;

  if p_event_id is null then
    raise exception 'Falta indicar el evento a editar.'
      using errcode = '22023';
  end if;

  select *
  into v_existing
  from public.group_events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'No se encontró el evento.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_existing.group_id), false) then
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

  if p_end_date is not null and p_event_date is null then
    raise exception 'Para indicar una fecha de fin primero elegí la fecha de inicio.'
      using errcode = '22023';
  end if;

  if p_end_date is not null and p_end_date < p_event_date then
    raise exception 'La fecha de fin no puede ser anterior a la fecha de inicio.'
      using errcode = '22023';
  end if;

  update public.group_events
  set
    title = v_title,
    event_date = p_event_date,
    end_date = p_end_date
  where id = p_event_id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.update_group_event(uuid, text, date, date) from public, anon;
grant execute on function public.update_group_event(uuid, text, date, date) to authenticated;

commit;
