-- ============================================================================
-- SUM · Migración 003: Herramientas de admin (liberar asiento, eliminar/archivar
--       integrante y eliminar grupo completo)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. RPC: release_member_seat
--    Desvincula la cuenta (user_id = null) de un integrante activo para que su
--    lugar vuelva a quedar disponible, conservando todos sus gastos y saldos.
--    Bloquea si es el último admin activo con cuenta vinculada.
-- ============================================================================

create or replace function public.release_member_seat(
  p_member_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_member public.group_members%rowtype;
  v_updated public.group_members%rowtype;
  v_other_active_admins integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para realizar esta acción.'
      using errcode = '42501';
  end if;

  if p_member_id is null then
    raise exception 'Falta indicar el integrante.'
      using errcode = '22023';
  end if;

  select *
  into v_member
  from public.group_members
  where id = p_member_id
  for update;

  if not found then
    raise exception 'No se encontró el integrante.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_admin(v_member.group_id), false) then
    raise exception 'Solo un admin del grupo puede desvincular integrantes.'
      using errcode = '42501';
  end if;

  if v_member.status <> 'active' then
    raise exception 'Este integrante ya está archivado.'
      using errcode = '22023';
  end if;

  if v_member.role = 'admin' and v_member.user_id is not null then
    select count(*)
    into v_other_active_admins
    from public.group_members gm
    where gm.group_id = v_member.group_id
      and gm.role = 'admin'
      and gm.status = 'active'
      and gm.user_id is not null
      and gm.id <> v_member.id;

    if v_other_active_admins = 0 then
      raise exception 'No podés desvincular al último admin activo del grupo.'
        using errcode = '22023';
    end if;
  end if;

  update public.group_members
  set user_id = null
  where id = p_member_id
  returning * into v_updated;

  -- Columnas explícitas sin claim_token
  return jsonb_build_object(
    'id', v_updated.id,
    'group_id', v_updated.group_id,
    'user_id', v_updated.user_id,
    'display_name', v_updated.display_name,
    'payment_alias', v_updated.payment_alias,
    'role', v_updated.role,
    'status', v_updated.status,
    'created_at', v_updated.created_at
  );
end;
$$;

revoke all on function public.release_member_seat(uuid) from public, anon;
grant execute on function public.release_member_seat(uuid) to authenticated;

-- ============================================================================
-- 2. RPC: remove_group_member
--    Si no tiene movimientos -> DELETE físico.
--    Si tiene movimientos y saldo == 0 -> archiva (status = 'archived', user_id = null).
--    Si tiene movimientos y saldo != 0 -> lanza error claro.
--    Bloquea si es el último admin activo con cuenta vinculada.
-- ============================================================================

create or replace function public.remove_group_member(
  p_member_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_member public.group_members%rowtype;
  v_other_active_admins integer;
  v_has_refs boolean;
  v_paid_cents bigint;
  v_owed_cents bigint;
  v_sent_cents bigint;
  v_received_cents bigint;
  v_net_cents bigint;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para realizar esta acción.'
      using errcode = '42501';
  end if;

  if p_member_id is null then
    raise exception 'Falta indicar el integrante.'
      using errcode = '22023';
  end if;

  select *
  into v_member
  from public.group_members
  where id = p_member_id
  for update;

  if not found then
    raise exception 'No se encontró el integrante.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_admin(v_member.group_id), false) then
    raise exception 'Solo un admin del grupo puede eliminar integrantes.'
      using errcode = '42501';
  end if;

  if v_member.role = 'admin'
     and v_member.status = 'active'
     and v_member.user_id is not null then
    select count(*)
    into v_other_active_admins
    from public.group_members gm
    where gm.group_id = v_member.group_id
      and gm.role = 'admin'
      and gm.status = 'active'
      and gm.user_id is not null
      and gm.id <> v_member.id;

    if v_other_active_admins = 0 then
      raise exception 'No podés eliminar al último admin activo del grupo.'
        using errcode = '22023';
    end if;
  end if;

  v_has_refs := exists (
    select 1
    from public.expenses e
    where e.paid_by_member_id = p_member_id
  ) or exists (
    select 1
    from public.expense_splits es
    where es.member_id = p_member_id
  ) or exists (
    select 1
    from public.settlements s
    where s.from_member_id = p_member_id
       or s.to_member_id = p_member_id
  );

  if not v_has_refs then
    delete from public.group_members
    where id = p_member_id;

    return jsonb_build_object(
      'action', 'deleted',
      'member_id', p_member_id
    );
  end if;

  select coalesce(sum(e.amount_cents), 0)::bigint
  into v_paid_cents
  from public.expenses e
  where e.group_id = v_member.group_id
    and e.paid_by_member_id = p_member_id;

  select coalesce(sum(es.owed_cents), 0)::bigint
  into v_owed_cents
  from public.expense_splits es
  join public.expenses e on e.id = es.expense_id
  where e.group_id = v_member.group_id
    and es.member_id = p_member_id;

  select coalesce(sum(s.amount_cents), 0)::bigint
  into v_sent_cents
  from public.settlements s
  where s.group_id = v_member.group_id
    and s.from_member_id = p_member_id;

  select coalesce(sum(s.amount_cents), 0)::bigint
  into v_received_cents
  from public.settlements s
  where s.group_id = v_member.group_id
    and s.to_member_id = p_member_id;

  v_net_cents := (v_paid_cents - v_owed_cents) + (v_sent_cents - v_received_cents);

  if v_net_cents <> 0 then
    raise exception 'No se puede archivar a este integrante porque todavía tiene saldo pendiente. Primero dejá su saldo en $0 editando gastos o registrando el pago.'
      using errcode = '22023';
  end if;

  update public.group_members
  set
    status = 'archived',
    user_id = null
  where id = p_member_id;

  return jsonb_build_object(
    'action', 'archived',
    'member_id', p_member_id
  );
end;
$$;

revoke all on function public.remove_group_member(uuid) from public, anon;
grant execute on function public.remove_group_member(uuid) to authenticated;

-- ============================================================================
-- 3. RPC: delete_group
--    Elimina un grupo completo y todos sus datos en orden seguro dentro de la
--    transacción (sin depender de ON DELETE CASCADE).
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
