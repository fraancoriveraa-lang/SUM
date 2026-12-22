-- ============================================================================
-- SUM · Migración 001: Blindaje de claim_token + RPCs de gastos y liquidaciones
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Seguridad a nivel de columna en public.group_members
--    Revocamos SELECT general y lo habilitamos solo para authenticated en las
--    columnas públicas (excluyendo claim_token).
-- ============================================================================

revoke select on table public.group_members from public, anon, authenticated;

grant select (
  id,
  group_id,
  user_id,
  display_name,
  payment_alias,
  role,
  status,
  created_at
) on table public.group_members to authenticated;

-- ============================================================================
-- 2. RPC: create_expense_with_splits
--    Crea un gasto y sus splits en una sola transacción atómica.
-- ============================================================================

create or replace function public.create_expense_with_splits(
  p_group_id uuid,
  p_paid_by_member_id uuid,
  p_title text,
  p_amount_cents bigint,
  p_split_type text,
  p_expense_date date,
  p_splits jsonb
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
    p_paid_by_member_id,
    v_uid,
    v_uid,
    v_title,
    p_amount_cents,
    p_split_type,
    v_expense_date
  )
  returning * into v_expense;

  insert into public.expense_splits (expense_id, member_id, owed_cents)
  select
    v_expense.id,
    (elem ->> 'member_id')::uuid,
    (elem ->> 'owed_cents')::bigint
  from jsonb_array_elements(p_splits) as elem;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'expense_id', es.expense_id,
        'member_id', es.member_id,
        'owed_cents', es.owed_cents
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

revoke all on function public.create_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) from public, anon;
grant execute on function public.create_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) to authenticated;

-- ============================================================================
-- 3. RPC: update_expense_with_splits
--    Edita un gasto existente y reemplaza sus splits de forma atómica.
--    No permite modificar group_id ni created_by_user_id.
--    Acepta integrantes archivados siempre que pertenezcan al grupo del gasto.
-- ============================================================================

create or replace function public.update_expense_with_splits(
  p_expense_id uuid,
  p_paid_by_member_id uuid,
  p_title text,
  p_amount_cents bigint,
  p_split_type text,
  p_expense_date date,
  p_splits jsonb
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

  insert into public.expense_splits (expense_id, member_id, owed_cents)
  select
    p_expense_id,
    (elem ->> 'member_id')::uuid,
    (elem ->> 'owed_cents')::bigint
  from jsonb_array_elements(p_splits) as elem;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'expense_id', es.expense_id,
        'member_id', es.member_id,
        'owed_cents', es.owed_cents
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

revoke all on function public.update_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) from public, anon;
grant execute on function public.update_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) to authenticated;

-- ============================================================================
-- 4. RPC: delete_expense
--    Elimina primero expense_splits y luego expenses (sin depender de CASCADE).
-- ============================================================================

create or replace function public.delete_expense(
  p_expense_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.expenses%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para eliminar un gasto.'
      using errcode = '42501';
  end if;

  if p_expense_id is null then
    raise exception 'Falta indicar el gasto a eliminar.'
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
    raise exception 'Solo quien cargó el gasto o un admin puede eliminarlo.'
      using errcode = '42501';
  end if;

  delete from public.expense_splits
  where expense_id = p_expense_id;

  delete from public.expenses
  where id = p_expense_id;

  return p_expense_id;
end;
$$;

revoke all on function public.delete_expense(uuid) from public, anon;
grant execute on function public.delete_expense(uuid) to authenticated;

-- ============================================================================
-- 5. RPC: record_settlement
--    Registra un pago/transferencia entre dos integrantes del grupo.
--    Acepta integrantes archivados si pertenecen al grupo (para saldar deudas).
-- ============================================================================

create or replace function public.record_settlement(
  p_group_id uuid,
  p_from_member_id uuid,
  p_to_member_id uuid,
  p_amount_cents bigint,
  p_settled_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_valid_members integer;
  v_settlement public.settlements%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para registrar un pago.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  if p_from_member_id is null or p_to_member_id is null then
    raise exception 'Tenés que indicar quién paga y quién recibe.'
      using errcode = '22023';
  end if;

  if p_from_member_id = p_to_member_id then
    raise exception 'Quien paga y quien recibe tienen que ser personas distintas.'
      using errcode = '22023';
  end if;

  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'El monto del pago debe ser mayor a cero.'
      using errcode = '22023';
  end if;

  select count(*)
  into v_valid_members
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.id in (p_from_member_id, p_to_member_id);

  if v_valid_members <> 2 then
    raise exception 'Tanto quien paga como quien recibe deben pertenecer al grupo.'
      using errcode = '22023';
  end if;

  insert into public.settlements (
    group_id,
    from_member_id,
    to_member_id,
    amount_cents,
    settled_at,
    created_by_user_id
  )
  values (
    p_group_id,
    p_from_member_id,
    p_to_member_id,
    p_amount_cents,
    coalesce(p_settled_at, now()),
    v_uid
  )
  returning * into v_settlement;

  return to_jsonb(v_settlement);
end;
$$;

revoke all on function public.record_settlement(uuid, uuid, uuid, bigint, timestamptz) from public, anon;
grant execute on function public.record_settlement(uuid, uuid, uuid, bigint, timestamptz) to authenticated;

-- ============================================================================
-- 6. RPC: delete_settlement
--    Elimina un pago registrado (solo autor o admin del grupo).
-- ============================================================================

create or replace function public.delete_settlement(
  p_settlement_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.settlements%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para eliminar un pago.'
      using errcode = '42501';
  end if;

  if p_settlement_id is null then
    raise exception 'Falta indicar el pago a eliminar.'
      using errcode = '22023';
  end if;

  select *
  into v_existing
  from public.settlements
  where id = p_settlement_id
  for update;

  if not found then
    raise exception 'No se encontró el pago registrado.'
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
    raise exception 'Solo quien registró el pago o un admin puede eliminarlo.'
      using errcode = '42501';
  end if;

  delete from public.settlements
  where id = p_settlement_id;

  return p_settlement_id;
end;
$$;

revoke all on function public.delete_settlement(uuid) from public, anon;
grant execute on function public.delete_settlement(uuid) to authenticated;

commit;
