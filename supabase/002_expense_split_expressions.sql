-- ============================================================================
-- SUM · Migración 002: Columna opcional expression en expense_splits
--       + actualización de create_expense_with_splits y update_expense_with_splits
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Columna opcional expression en public.expense_splits
--    owed_cents sigue siendo la única fuente de verdad contable.
-- ============================================================================

alter table public.expense_splits
  add column if not exists expression text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'expense_splits_expression_length_check'
      and conrelid = 'public.expense_splits'::regclass
  ) then
    alter table public.expense_splits
      add constraint expense_splits_expression_length_check
      check (expression is null or char_length(expression) <= 100);
  end if;
end $$;

-- ============================================================================
-- 2. RPC: create_expense_with_splits (misma firma, soporta expression opcional)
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

revoke all on function public.create_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) from public, anon;
grant execute on function public.create_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) to authenticated;

-- ============================================================================
-- 3. RPC: update_expense_with_splits (misma firma, soporta expression opcional)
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

revoke all on function public.update_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) from public, anon;
grant execute on function public.update_expense_with_splits(uuid, uuid, text, bigint, text, date, jsonb) to authenticated;

commit;
