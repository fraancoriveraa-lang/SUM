-- ============================================================================
-- SUM · Migración 004: Módulo de Sorteos (tabla public.draws + RPCs + actualización
--       de delete_group para limpiar sorteos al borrar un grupo)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Tabla public.draws (RLS activa, solo lectura directa para miembros)
-- ============================================================================

create table if not exists public.draws (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id),
  draw_type text not null default 'members' check (draw_type in ('members')),
  title text not null check (char_length(trim(title)) > 0 and char_length(title) <= 100),
  participants jsonb not null,
  winners jsonb not null,
  winner_count int not null check (winner_count >= 1),
  excluded_previous_draw_id uuid null,
  created_by_user_id uuid null,
  created_by_name text not null,
  created_at timestamptz not null default now()
);

create index if not exists draws_group_created_at_idx
  on public.draws (group_id, created_at desc);

alter table public.draws enable row level security;

revoke all on table public.draws from public, anon, authenticated;
grant select on table public.draws to authenticated;

drop policy if exists "Group members can view draws" on public.draws;
create policy "Group members can view draws"
  on public.draws
  for select
  to authenticated
  using (coalesce(public.is_group_member(group_id), false));

-- ============================================================================
-- 2. RPC: create_member_draw
--    Sortea ganadores aleatoriamente en Postgres entre integrantes activos del
--    grupo, guardando snapshots de participantes y ganadores (sin FK dura).
-- ============================================================================

create or replace function public.create_member_draw(
  p_group_id uuid,
  p_title text,
  p_participant_ids uuid[],
  p_winner_count int default 1,
  p_excluded_previous_draw_id uuid default null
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
  v_requested_count integer;
  v_valid_count integer;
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

  if p_participant_ids is null or array_length(p_participant_ids, 1) is null then
    raise exception 'Tenés que elegir al menos 2 participantes.'
      using errcode = '22023';
  end if;

  select array_agg(distinct pid)
  into v_unique_ids
  from unnest(p_participant_ids) as pid
  where pid is not null;

  v_requested_count := coalesce(array_length(v_unique_ids, 1), 0);
  if v_requested_count < 2 then
    raise exception 'Necesitás al menos 2 participantes para hacer un sorteo.'
      using errcode = '22023';
  end if;

  select count(*)
  into v_valid_count
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.status = 'active'
    and gm.id = any(v_unique_ids);

  if v_valid_count <> v_requested_count then
    raise exception 'Todos los participantes deben ser integrantes activos del grupo.'
      using errcode = '22023';
  end if;

  if p_winner_count is null
     or p_winner_count < 1
     or p_winner_count >= v_valid_count then
    raise exception 'La cantidad de ganadores debe ser entre 1 y %.',
      (v_valid_count - 1)
      using errcode = '22023';
  end if;

  v_excluded_draw_id := null;
  if p_excluded_previous_draw_id is not null then
    select d.id
    into v_excluded_draw_id
    from public.draws d
    where d.id = p_excluded_previous_draw_id
      and d.group_id = p_group_id;
  end if;

  select gm.display_name
  into v_creator_name
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  v_creator_name := coalesce(nullif(btrim(v_creator_name), ''), 'Integrante');

  -- Orden consistente por display_name e id para coincidir con la ruleta
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'member_id', gm.id,
        'display_name', gm.display_name
      )
      order by lower(gm.display_name), gm.display_name, gm.id
    ),
    '[]'::jsonb
  )
  into v_participants
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.status = 'active'
    and gm.id = any(v_unique_ids);

  -- Selección aleatoria real en Postgres
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'member_id', picked.id,
        'display_name', picked.display_name
      )
    ),
    '[]'::jsonb
  )
  into v_winners
  from (
    select gm.id, gm.display_name
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.status = 'active'
      and gm.id = any(v_unique_ids)
    order by random()
    limit p_winner_count
  ) as picked;

  insert into public.draws (
    group_id,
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

revoke all on function public.create_member_draw(uuid, text, uuid[], int, uuid) from public, anon;
grant execute on function public.create_member_draw(uuid, text, uuid[], int, uuid) to authenticated;

-- ============================================================================
-- 3. RPC: delete_draw
--    Elimina un sorteo (solo admin del grupo).
-- ============================================================================

create or replace function public.delete_draw(
  p_draw_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_draw public.draws%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para eliminar un sorteo.'
      using errcode = '42501';
  end if;

  if p_draw_id is null then
    raise exception 'Falta indicar el sorteo a eliminar.'
      using errcode = '22023';
  end if;

  select *
  into v_draw
  from public.draws
  where id = p_draw_id
  for update;

  if not found then
    raise exception 'No se encontró el sorteo.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_admin(v_draw.group_id), false) then
    raise exception 'Solo un admin del grupo puede eliminar sorteos.'
      using errcode = '42501';
  end if;

  delete from public.draws
  where id = p_draw_id;

  return true;
end;
$$;

revoke all on function public.delete_draw(uuid) from public, anon;
grant execute on function public.delete_draw(uuid) to authenticated;

-- ============================================================================
-- 4. Actualización de delete_group (misma firma) para borrar también draws
-- ============================================================================

create or replace function public.delete_group(
  p_group_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing_id uuid;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para eliminar un grupo.'
      using errcode = '42501';
  end if;

  if p_group_id is null then
    raise exception 'Falta indicar el grupo a eliminar.'
      using errcode = '22023';
  end if;

  select id
  into v_existing_id
  from public.groups
  where id = p_group_id
  for update;

  if not found then
    raise exception 'No se encontró el grupo.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_admin(p_group_id), false) then
    raise exception 'Solo un admin puede eliminar el grupo.'
      using errcode = '42501';
  end if;

  delete from public.expense_splits
  where expense_id in (
    select id
    from public.expenses
    where group_id = p_group_id
  );

  delete from public.expenses
  where group_id = p_group_id;

  delete from public.settlements
  where group_id = p_group_id;

  delete from public.draws
  where group_id = p_group_id;

  delete from public.group_members
  where group_id = p_group_id;

  delete from public.groups
  where id = p_group_id;

  return true;
end;
$$;

revoke all on function public.delete_group(uuid) from public, anon;
grant execute on function public.delete_group(uuid) to authenticated;

commit;
