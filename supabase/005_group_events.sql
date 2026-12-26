-- ============================================================================
-- SUM · Migración 005: Juntadas opcionales (tabla public.group_events +
--       expenses.event_id + RPCs de juntadas + actualización de RPCs de gastos
--       y delete_group)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Tabla public.group_events (RLS activa, solo lectura directa para miembros)
-- ============================================================================

create table if not exists public.group_events (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id),
  title text not null check (char_length(trim(title)) > 0 and char_length(title) <= 80),
  event_date date null,
  created_by_user_id uuid null,
  created_at timestamptz not null default now()
);

create index if not exists group_events_group_date_created_idx
  on public.group_events (group_id, event_date desc nulls last, created_at desc);

alter table public.group_events enable row level security;

revoke all on table public.group_events from public, anon, authenticated;
grant select on table public.group_events to authenticated;

drop policy if exists "Group members can view group events" on public.group_events;
create policy "Group members can view group events"
  on public.group_events
  for select
  to authenticated
  using (coalesce(public.is_group_member(group_id), false));

-- ============================================================================
-- 2. Columna opcional event_id en public.expenses + índice
-- ============================================================================

alter table public.expenses
  add column if not exists event_id uuid null references public.group_events(id) on delete set null;

create index if not exists expenses_group_event_idx
  on public.expenses (group_id, event_id);

-- ============================================================================
-- 3. RPC: create_group_event
-- ============================================================================

create or replace function public.create_group_event(
  p_group_id uuid,
  p_title text,
  p_event_date date default null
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
    raise exception 'Tenés que iniciar sesión para crear una juntada.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para la juntada.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 80 then
    raise exception 'El título de la juntada no puede superar los 80 caracteres.'
      using errcode = '22023';
  end if;

  insert into public.group_events (
    group_id,
    title,
    event_date,
    created_by_user_id
  )
  values (
    p_group_id,
    v_title,
    p_event_date,
    v_uid
  )
  returning * into v_event;

  return to_jsonb(v_event);
end;
$$;

revoke all on function public.create_group_event(uuid, text, date) from public, anon;
grant execute on function public.create_group_event(uuid, text, date) to authenticated;

-- ============================================================================
-- 4. RPC: update_group_event
-- ============================================================================

create or replace function public.update_group_event(
  p_event_id uuid,
  p_title text,
  p_event_date date default null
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
    raise exception 'Tenés que iniciar sesión para editar una juntada.'
      using errcode = '42501';
  end if;

  if p_event_id is null then
    raise exception 'Falta indicar la juntada a editar.'
      using errcode = '22023';
  end if;

  select *
  into v_existing
  from public.group_events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'No se encontró la juntada.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_existing.group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para la juntada.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 80 then
    raise exception 'El título de la juntada no puede superar los 80 caracteres.'
      using errcode = '22023';
  end if;

  update public.group_events
  set
    title = v_title,
    event_date = p_event_date
  where id = p_event_id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.update_group_event(uuid, text, date) from public, anon;
grant execute on function public.update_group_event(uuid, text, date) to authenticated;

-- ============================================================================
-- 5. RPC: delete_group_event
--    Mismo criterio de permisos que delete_expense: miembro activo que la creó
--    o admin del grupo. Los gastos quedan sin juntada (ON DELETE SET NULL).
-- ============================================================================

create or replace function public.delete_group_event(
  p_event_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.group_events%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para eliminar una juntada.'
      using errcode = '42501';
  end if;

  if p_event_id is null then
    raise exception 'Falta indicar la juntada a eliminar.'
      using errcode = '22023';
  end if;

  select *
  into v_existing
  from public.group_events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'No se encontró la juntada.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_existing.group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  if not (
    coalesce(v_existing.created_by_user_id = v_uid, false)
    or coalesce(public.is_group_admin(v_existing.group_id), false)
  ) then
    raise exception 'Solo quien creó la juntada o un admin puede eliminarla.'
      using errcode = '42501';
  end if;

  delete from public.group_events
  where id = p_event_id;

  return true;
end;
$$;

revoke all on function public.delete_group_event(uuid) from public, anon;
grant execute on function public.delete_group_event(uuid) to authenticated;

-- ============================================================================
-- 6. RPC: create_expense_with_splits (agrega p_event_id uuid default null)
--    Reemplazamos la firma anterior para evitar ambigüedad de sobrecarga.
-- ============================================================================

drop function if exists public.create_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb);

create or replace function public.create_expense_with_splits(
  p_group_id uuid,
  p_paid_by_member_id uuid,
  p_title text,
  p_amount_cents bigint,
  p_split_type text,
  p_expense_date date,
  p_splits jsonb,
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
  v_expense_date date;
  v_item jsonb;
  v_expr text;
  v_split_count integer;
  v_distinct_members integer;
  v_valid_members integer;
  v_total_owed bigint;
  v_min_owed bigint;
  v_max_owed bigint;
  v_expense public.expenses%rowtype;
  v_splits_json jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para cargar un gasto.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para el gasto.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 120 then
    raise exception 'El título del gasto no puede superar los 120 caracteres.'
      using errcode = '22023';
  end if;

  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'El monto del gasto debe ser mayor a cero.'
      using errcode = '22023';
  end if;

  if p_split_type is null or p_split_type not in ('equal', 'exact') then
    raise exception 'El tipo de división debe ser "equal" o "exact".'
      using errcode = '22023';
  end if;

  v_expense_date := coalesce(p_expense_date, current_date);

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = p_group_id
  ) then
    raise exception 'La juntada seleccionada no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  if p_paid_by_member_id is null or not exists (
    select 1
    from public.group_members gm
    where gm.id = p_paid_by_member_id
      and gm.group_id = p_group_id
      and gm.status = 'active'
  ) then
    raise exception 'Quien pagó debe ser un integrante activo del grupo.'
      using errcode = '22023';
  end if;

  if p_splits is null
     or jsonb_typeof(p_splits) <> 'array'
     or jsonb_array_length(p_splits) = 0 then
    raise exception 'Tenés que incluir al menos un participante en la división.'
      using errcode = '22023';
  end if;

  for v_item in
    select value from jsonb_array_elements(p_splits)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Cada ítem de la división debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    if not (v_item ? 'member_id')
       or jsonb_typeof(v_item -> 'member_id') <> 'string'
       or (v_item ->> 'member_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Cada participante debe tener un member_id UUID válido.'
        using errcode = '22023';
    end if;

    if not (v_item ? 'owed_cents')
       or jsonb_typeof(v_item -> 'owed_cents') <> 'number'
       or (v_item ->> 'owed_cents') !~ '^[0-9]+$' then
      raise exception 'Cada monto en la división debe ser un entero en centavos (>= 0).'
        using errcode = '22023';
    end if;

    if (v_item ? 'expression')
       and jsonb_typeof(v_item -> 'expression') not in ('string', 'null') then
      raise exception 'La expresión de la división debe ser texto o null.'
        using errcode = '22023';
    end if;

    v_expr := nullif(btrim(coalesce(v_item ->> 'expression', '')), '');
    if v_expr is not null and char_length(v_expr) > 100 then
      raise exception 'La expresión de la división no puede superar los 100 caracteres.'
        using errcode = '22023';
    end if;
  end loop;

  select
    count(*),
    count(distinct (elem ->> 'member_id')::uuid),
    coalesce(sum((elem ->> 'owed_cents')::bigint), 0),
    min((elem ->> 'owed_cents')::bigint),
    max((elem ->> 'owed_cents')::bigint)
  into
    v_split_count,
    v_distinct_members,
    v_total_owed,
    v_min_owed,
    v_max_owed
  from jsonb_array_elements(p_splits) as elem;

  if v_split_count <> v_distinct_members then
    raise exception 'No puede haber integrantes repetidos en la división.'
      using errcode = '22023';
  end if;

  if v_total_owed <> p_amount_cents then
    raise exception 'La suma de la división (% centavos) debe coincidir exactamente con el total del gasto (% centavos).',
      v_total_owed, p_amount_cents
      using errcode = '22023';
  end if;

  if p_split_type = 'equal' and (v_max_owed - v_min_owed) > 1 then
    raise exception 'En una división en partes iguales, la diferencia entre integrantes no puede superar 1 centavo.'
      using errcode = '22023';
  end if;

  select count(*)
  into v_valid_members
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.status = 'active'
    and gm.id in (
      select distinct (elem ->> 'member_id')::uuid
      from jsonb_array_elements(p_splits) as elem
    );

  if v_valid_members <> v_distinct_members then
    raise exception 'Todos los participantes deben ser integrantes activos del grupo.'
      using errcode = '22023';
  end if;

  insert into public.expenses (
    group_id,
    event_id,
    paid_by_member_id,
    created_by_user_id,
    updated_by_user_id,
    title,
    amount_cents,
    split_type,
    expense_date
  )
  values (
    p_group_id,
    p_event_id,
    p_paid_by_member_id,
    v_uid,
    v_uid,
    v_title,
    p_amount_cents,
    p_split_type,
    v_expense_date
  )
  returning * into v_expense;

  insert into public.expense_splits (expense_id, member_id, owed_cents, expression)
  select
    v_expense.id,
    (elem ->> 'member_id')::uuid,
    (elem ->> 'owed_cents')::bigint,
    nullif(btrim(coalesce(elem ->> 'expression', '')), '')
  from jsonb_array_elements(p_splits) as elem;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'expense_id', es.expense_id,
        'member_id', es.member_id,
        'owed_cents', es.owed_cents,
        'expression', es.expression
      )
      order by es.member_id
    ),
    '[]'::jsonb
  )
  into v_splits_json
  from public.expense_splits es
  where es.expense_id = v_expense.id;

  return jsonb_build_object(
    'expense', to_jsonb(v_expense),
    'splits', v_splits_json
  );
end;
$$;

revoke all on function public.create_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb, uuid) from public, anon;
grant execute on function public.create_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb, uuid) to authenticated;

-- ============================================================================
-- 7. RPC: update_expense_with_splits (agrega p_event_id uuid default null)
--    Reemplazamos la firma anterior para evitar ambigüedad de sobrecarga.
-- ============================================================================

drop function if exists public.update_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb);

create or replace function public.update_expense_with_splits(
  p_expense_id uuid,
  p_paid_by_member_id uuid,
  p_title text,
  p_amount_cents bigint,
  p_split_type text,
  p_expense_date date,
  p_splits jsonb,
  p_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.expenses%rowtype;
  v_updated public.expenses%rowtype;
  v_title text;
  v_expense_date date;
  v_item jsonb;
  v_expr text;
  v_split_count integer;
  v_distinct_members integer;
  v_valid_members integer;
  v_total_owed bigint;
  v_min_owed bigint;
  v_max_owed bigint;
  v_splits_json jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para editar un gasto.'
      using errcode = '42501';
  end if;

  if p_expense_id is null then
    raise exception 'Falta indicar el gasto a editar.'
      using errcode = '22023';
  end if;

  select *
  into v_existing
  from public.expenses
  where id = p_expense_id
  for update;

  if not found then
    raise exception 'No se encontró el gasto.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_existing.group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  if not (
    coalesce(v_existing.created_by_user_id = v_uid, false)
    or coalesce(public.is_group_admin(v_existing.group_id), false)
  ) then
    raise exception 'Solo quien cargó el gasto o un admin puede editarlo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para el gasto.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 120 then
    raise exception 'El título del gasto no puede superar los 120 caracteres.'
      using errcode = '22023';
  end if;

  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'El monto del gasto debe ser mayor a cero.'
      using errcode = '22023';
  end if;

  if p_split_type is null or p_split_type not in ('equal', 'exact') then
    raise exception 'El tipo de división debe ser "equal" o "exact".'
      using errcode = '22023';
  end if;

  v_expense_date := coalesce(p_expense_date, v_existing.expense_date);

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = v_existing.group_id
  ) then
    raise exception 'La juntada seleccionada no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  if p_paid_by_member_id is null or not exists (
    select 1
    from public.group_members gm
    where gm.id = p_paid_by_member_id
      and gm.group_id = v_existing.group_id
  ) then
    raise exception 'Quien pagó debe pertenecer al grupo.'
      using errcode = '22023';
  end if;

  if p_splits is null
     or jsonb_typeof(p_splits) <> 'array'
     or jsonb_array_length(p_splits) = 0 then
    raise exception 'Tenés que incluir al menos un participante en la división.'
      using errcode = '22023';
  end if;

  for v_item in
    select value from jsonb_array_elements(p_splits)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Cada ítem de la división debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    if not (v_item ? 'member_id')
       or jsonb_typeof(v_item -> 'member_id') <> 'string'
       or (v_item ->> 'member_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Cada participante debe tener un member_id UUID válido.'
        using errcode = '22023';
    end if;

    if not (v_item ? 'owed_cents')
       or jsonb_typeof(v_item -> 'owed_cents') <> 'number'
       or (v_item ->> 'owed_cents') !~ '^[0-9]+$' then
      raise exception 'Cada monto en la división debe ser un entero en centavos (>= 0).'
        using errcode = '22023';
    end if;

    if (v_item ? 'expression')
       and jsonb_typeof(v_item -> 'expression') not in ('string', 'null') then
      raise exception 'La expresión de la división debe ser texto o null.'
        using errcode = '22023';
    end if;

    v_expr := nullif(btrim(coalesce(v_item ->> 'expression', '')), '');
    if v_expr is not null and char_length(v_expr) > 100 then
      raise exception 'La expresión de la división no puede superar los 100 caracteres.'
        using errcode = '22023';
    end if;
  end loop;

  select
    count(*),
    count(distinct (elem ->> 'member_id')::uuid),
    coalesce(sum((elem ->> 'owed_cents')::bigint), 0),
    min((elem ->> 'owed_cents')::bigint),
    max((elem ->> 'owed_cents')::bigint)
  into
    v_split_count,
    v_distinct_members,
    v_total_owed,
    v_min_owed,
    v_max_owed
  from jsonb_array_elements(p_splits) as elem;

  if v_split_count <> v_distinct_members then
    raise exception 'No puede haber integrantes repetidos en la división.'
      using errcode = '22023';
  end if;

  if v_total_owed <> p_amount_cents then
    raise exception 'La suma de la división (% centavos) debe coincidir exactamente con el total del gasto (% centavos).',
      v_total_owed, p_amount_cents
      using errcode = '22023';
  end if;

  if p_split_type = 'equal' and (v_max_owed - v_min_owed) > 1 then
    raise exception 'En una división en partes iguales, la diferencia entre integrantes no puede superar 1 centavo.'
      using errcode = '22023';
  end if;

  select count(*)
  into v_valid_members
  from public.group_members gm
  where gm.group_id = v_existing.group_id
    and gm.id in (
      select distinct (elem ->> 'member_id')::uuid
      from jsonb_array_elements(p_splits) as elem
    );

  if v_valid_members <> v_distinct_members then
    raise exception 'Todos los participantes deben pertenecer al grupo.'
      using errcode = '22023';
  end if;

  update public.expenses
  set
    event_id = p_event_id,
    paid_by_member_id = p_paid_by_member_id,
    updated_by_user_id = v_uid,
    title = v_title,
    amount_cents = p_amount_cents,
    split_type = p_split_type,
    expense_date = v_expense_date,
    updated_at = now()
  where id = p_expense_id
  returning * into v_updated;

  delete from public.expense_splits
  where expense_id = p_expense_id;

  insert into public.expense_splits (expense_id, member_id, owed_cents, expression)
  select
    p_expense_id,
    (elem ->> 'member_id')::uuid,
    (elem ->> 'owed_cents')::bigint,
    nullif(btrim(coalesce(elem ->> 'expression', '')), '')
  from jsonb_array_elements(p_splits) as elem;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'expense_id', es.expense_id,
        'member_id', es.member_id,
        'owed_cents', es.owed_cents,
        'expression', es.expression
      )
      order by es.member_id
    ),
    '[]'::jsonb
  )
  into v_splits_json
  from public.expense_splits es
  where es.expense_id = v_updated.id;

  return jsonb_build_object(
    'expense', to_jsonb(v_updated),
    'splits', v_splits_json
  );
end;
$$;

revoke all on function public.update_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb, uuid) from public, anon;
grant execute on function public.update_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb, uuid) to authenticated;

-- ============================================================================
-- 8. Actualización de delete_group (misma firma) para borrar group_events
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

  delete from public.group_events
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
