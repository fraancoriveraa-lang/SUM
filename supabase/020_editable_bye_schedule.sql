-- ============================================================================
-- SUM · Migración 020: Edición de "Fecha libre" (is_bye = true) en Liga y
--       fase de grupos del Mundial (current_stage = 'groups')
--       - move_tournament_match_round: permite mover también filas is_bye = true
--         (status = 'bye') en league / group (bloqueado si current_stage <> 'groups')
--       - swap_pending_match_slots: en league / group permite intercambiar el
--         slot no-null de filas is_bye = true (status = 'bye', games = '[]') sin
--         modificar is_bye, status ni winner_entrant_id; mantiene intacto el
--         bloqueo de is_bye en winners / losers / swiss y report_tournament_match.
--       - Nota: swap_tournament_rounds (019) ya intercambia todas las filas de
--         la fecha, incluyendo is_bye = true.
-- Ejecutar manualmente en el SQL Editor de Supabase (después de 019).
-- ============================================================================

begin;

-- ============================================================================
-- 1. RPC: move_tournament_match_round (habilita filas is_bye en league/group)
-- ============================================================================

create or replace function public.move_tournament_match_round(
  p_tournament_id uuid,
  p_match_id uuid,
  p_target_round integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tournament public.tournaments%rowtype;
  v_match public.tournament_matches%rowtype;
  v_updated public.tournament_matches%rowtype;
  v_next_idx integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para mover un partido.'
      using errcode = '42501';
  end if;

  if p_tournament_id is null or p_match_id is null then
    raise exception 'Falta indicar el torneo o el partido.'
      using errcode = '22023';
  end if;

  if p_target_round is null or p_target_round < 1 or p_target_round > 40 then
    raise exception 'La fecha destino debe estar entre 1 y 40.'
      using errcode = '22023';
  end if;

  select *
  into v_tournament
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'No se encontró el torneo.'
      using errcode = 'P0002';
  end if;

  if not public._is_tournament_creator(
    v_tournament.group_id,
    v_tournament.created_by_member_id,
    v_tournament.created_by_user_id
  ) then
    raise exception 'Solo quien creó el torneo puede mover partidos.'
      using errcode = '42501';
  end if;

  if v_tournament.status <> 'active' then
    raise exception 'El torneo está finalizado. Reabrilo para editar las fechas.'
      using errcode = '22023';
  end if;

  select *
  into v_match
  from public.tournament_matches
  where id = p_match_id
    and tournament_id = v_tournament.id
  for update;

  if not found then
    raise exception 'No se encontró el partido.'
      using errcode = 'P0002';
  end if;

  if v_match.bracket_side not in ('league', 'group') then
    raise exception 'Solo se pueden mover partidos de Liga o fase de grupos.'
      using errcode = '22023';
  end if;

  if v_match.bracket_side = 'league' and v_tournament.mode <> 'league' then
    raise exception 'Este torneo no es una Liga.'
      using errcode = '22023';
  end if;

  if v_match.bracket_side = 'group' then
    if v_tournament.mode <> 'groups_knockout' then
      raise exception 'Este torneo no tiene fase de grupos.'
        using errcode = '22023';
    end if;
    if v_tournament.current_stage <> 'groups' then
      raise exception 'Primero cancelá los playoffs para editar la fase de grupos.'
        using errcode = '22023';
    end if;
  end if;

  if v_match.round = p_target_round then
    return to_jsonb(v_match);
  end if;

  select coalesce(max(match_index), -1) + 1
  into v_next_idx
  from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side = v_match.bracket_side
    and coalesce(group_index, -1) = coalesce(v_match.group_index, -1)
    and round = p_target_round;

  update public.tournament_matches
  set
    round = p_target_round,
    match_index = v_next_idx,
    updated_at = now()
  where id = v_match.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.move_tournament_match_round(uuid, uuid, integer) from public, anon;
grant execute on function public.move_tournament_match_round(uuid, uuid, integer) to authenticated;

-- ============================================================================
-- 2. RPC: swap_pending_match_slots (habilita slot no-null de Fecha libre en
--    league / group sin alterar is_bye, status ni winner_entrant_id)
-- ============================================================================

create or replace function public.swap_pending_match_slots(
  p_tournament_id uuid,
  p_match_1_id uuid,
  p_slot_1 text,
  p_match_2_id uuid,
  p_slot_2 text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tournament public.tournaments%rowtype;
  v_m1 public.tournament_matches%rowtype;
  v_m2 public.tournament_matches%rowtype;
  v_val_1 text;
  v_val_2 text;
  v_new_m1_a text;
  v_new_m1_b text;
  v_new_m2_a text;
  v_new_m2_b text;
  v_total_rounds integer;
  v_bracket_size integer;
  v_w_feeders_1 uuid[] := '{}'::uuid[];
  v_w_feeders_2 uuid[] := '{}'::uuid[];
  v_l_feeders_1 uuid[] := '{}'::uuid[];
  v_l_feeders_2 uuid[] := '{}'::uuid[];
  v_feeder record;
  v_w_dest record;
  v_l_dest record;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para intercambiar cruces.'
      using errcode = '42501';
  end if;

  if p_slot_1 not in ('a', 'b') or p_slot_2 not in ('a', 'b') then
    raise exception 'Slot inválido.'
      using errcode = '22023';
  end if;

  if p_tournament_id is null or p_match_1_id is null or p_match_2_id is null
     or (p_match_1_id = p_match_2_id and p_slot_1 = p_slot_2) then
    raise exception 'Elegí dos lugares distintos para intercambiar.'
      using errcode = '22023';
  end if;

  select *
  into v_tournament
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'No se encontró el torneo.'
      using errcode = 'P0002';
  end if;

  if not public._is_tournament_creator(
    v_tournament.group_id,
    v_tournament.created_by_member_id,
    v_tournament.created_by_user_id
  ) then
    raise exception 'Solo quien creó el torneo puede intercambiar cruces.'
      using errcode = '42501';
  end if;

  if v_tournament.status <> 'active' then
    raise exception 'El torneo está finalizado. Reabrilo para editar cruces.'
      using errcode = '22023';
  end if;

  -- Lock determinista por id para evitar deadlocks
  if p_match_1_id = p_match_2_id then
    select *
    into v_m1
    from public.tournament_matches
    where id = p_match_1_id
      and tournament_id = v_tournament.id
    for update;

    if not found then
      raise exception 'No se encontró el cruce.'
        using errcode = 'P0002';
    end if;
    v_m2 := v_m1;
  elsif p_match_1_id < p_match_2_id then
    select *
    into v_m1
    from public.tournament_matches
    where id = p_match_1_id
      and tournament_id = v_tournament.id
    for update;

    if not found then
      raise exception 'No se encontró el primer cruce.'
        using errcode = 'P0002';
    end if;

    select *
    into v_m2
    from public.tournament_matches
    where id = p_match_2_id
      and tournament_id = v_tournament.id
    for update;

    if not found then
      raise exception 'No se encontró el segundo cruce.'
        using errcode = 'P0002';
    end if;
  else
    select *
    into v_m2
    from public.tournament_matches
    where id = p_match_2_id
      and tournament_id = v_tournament.id
    for update;

    if not found then
      raise exception 'No se encontró el segundo cruce.'
        using errcode = 'P0002';
    end if;

    select *
    into v_m1
    from public.tournament_matches
    where id = p_match_1_id
      and tournament_id = v_tournament.id
    for update;

    if not found then
      raise exception 'No se encontró el primer cruce.'
        using errcode = 'P0002';
    end if;
  end if;

  if v_m1.bracket_side <> v_m2.bracket_side
     or coalesce(v_m1.group_index, -1) <> coalesce(v_m2.group_index, -1) then
    raise exception 'Los dos cruces deben pertenecer a la misma instancia y grupo.'
      using errcode = '22023';
  end if;

  if jsonb_array_length(coalesce(v_m1.games, '[]'::jsonb)) > 0
     or jsonb_array_length(coalesce(v_m2.games, '[]'::jsonb)) > 0 then
    raise exception 'No podés intercambiar un cruce que ya tiene partidos parciales cargados.'
      using errcode = '22023';
  end if;

  -- Validar reglas por bracket_side y etapa del torneo
  if v_m1.bracket_side = 'league' then
    if v_tournament.mode <> 'league' then
      raise exception 'Este torneo no es una Liga.'
        using errcode = '22023';
    end if;
    if not ((v_m1.status = 'pending' and not v_m1.is_bye) or (v_m1.is_bye and v_m1.status = 'bye'))
       or not ((v_m2.status = 'pending' and not v_m2.is_bye) or (v_m2.is_bye and v_m2.status = 'bye')) then
      raise exception 'Solo se pueden intercambiar cruces pendientes o fechas libres.'
        using errcode = '22023';
    end if;
  elsif v_m1.bracket_side = 'group' then
    if v_tournament.mode <> 'groups_knockout' then
      raise exception 'Este torneo no tiene fase de grupos.'
        using errcode = '22023';
    end if;
    if v_tournament.current_stage <> 'groups' then
      raise exception 'Primero cancelá los playoffs para editar la fase de grupos.'
        using errcode = '22023';
    end if;
    if not ((v_m1.status = 'pending' and not v_m1.is_bye) or (v_m1.is_bye and v_m1.status = 'bye'))
       or not ((v_m2.status = 'pending' and not v_m2.is_bye) or (v_m2.is_bye and v_m2.status = 'bye')) then
      raise exception 'Solo se pueden intercambiar cruces pendientes o fechas libres.'
        using errcode = '22023';
    end if;
  elsif v_m1.bracket_side = 'swiss' then
    if v_tournament.mode <> 'swiss' or v_tournament.current_stage <> 'swiss' then
      raise exception 'No se pueden intercambiar cruces del suizo en esta etapa.'
        using errcode = '22023';
    end if;
    if v_m1.status <> 'pending' or v_m1.is_bye or v_m2.status <> 'pending' or v_m2.is_bye then
      raise exception 'Solo se pueden intercambiar cruces pendientes que todavía no se jugaron.'
        using errcode = '22023';
    end if;
    if v_m1.round <> v_m2.round then
      raise exception 'En suizo solo se pueden intercambiar cruces de la misma ronda.'
        using errcode = '22023';
    end if;
    if exists (
      select 1
      from public.tournament_matches tm
      where tm.tournament_id = v_tournament.id
        and tm.bracket_side = 'swiss'
        and tm.round > v_m1.round
    ) then
      raise exception 'Primero deshacé la ronda siguiente del suizo.'
        using errcode = '22023';
    end if;
  elsif v_m1.bracket_side in ('winners', 'losers') then
    if not (
      v_tournament.mode = 'bracket'
      or (v_tournament.mode in ('swiss', 'groups_knockout') and v_tournament.current_stage = 'playoffs')
    ) then
      raise exception 'Este torneo no admite intercambio en esta instancia.'
        using errcode = '22023';
    end if;
    if v_m1.status <> 'pending' or v_m1.is_bye or v_m2.status <> 'pending' or v_m2.is_bye then
      raise exception 'Solo se pueden intercambiar cruces pendientes que todavía no se jugaron.'
        using errcode = '22023';
    end if;
    if v_m1.round <> v_m2.round then
      raise exception 'En llave solo se pueden intercambiar cruces de la misma ronda.'
        using errcode = '22023';
    end if;
  else
    raise exception 'No se pueden intercambiar lugares en esta instancia.'
      using errcode = '22023';
  end if;

  v_val_1 := case when p_slot_1 = 'a' then v_m1.entrant_a_id else v_m1.entrant_b_id end;
  v_val_2 := case when p_slot_2 = 'a' then v_m2.entrant_a_id else v_m2.entrant_b_id end;

  if v_val_1 is null or v_val_2 is null then
    raise exception 'Solo se pueden intercambiar lugares ocupados por participantes reales.'
      using errcode = '22023';
  end if;

  -- Evitar enfrentamientos de un participante contra sí mismo
  if p_match_1_id <> p_match_2_id then
    v_new_m1_a := case when p_slot_1 = 'a' then v_val_2 else v_m1.entrant_a_id end;
    v_new_m1_b := case when p_slot_1 = 'b' then v_val_2 else v_m1.entrant_b_id end;
    v_new_m2_a := case when p_slot_2 = 'a' then v_val_1 else v_m2.entrant_a_id end;
    v_new_m2_b := case when p_slot_2 = 'b' then v_val_1 else v_m2.entrant_b_id end;

    if (v_new_m1_a is not null and v_new_m1_b is not null and v_new_m1_a = v_new_m1_b)
       or (v_new_m2_a is not null and v_new_m2_b is not null and v_new_m2_a = v_new_m2_b) then
      raise exception 'Un participante no puede enfrentarse contra sí mismo.'
        using errcode = '22023';
    end if;
  end if;

  -- Si es winners (round >= 2) o losers (round >= 1), intercambiar también los punteros
  -- de los partidos feeder previos para no romper Deshacer ni re-reportes.
  if (v_m1.bracket_side = 'winners' and v_m1.round >= 2)
     or (v_m1.bracket_side = 'losers' and v_m1.round >= 1) then
    v_total_rounds := coalesce(v_tournament.total_rounds, 1);
    v_bracket_size := coalesce(v_tournament.bracket_size, 2);

    for v_feeder in
      select *
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and bracket_side in ('winners', 'losers')
        and id <> v_m1.id
        and id <> v_m2.id
      for update
    loop
      select *
      into v_w_dest
      from public._tm_resolve_winner_dest(
        v_tournament.id,
        v_tournament.bracket_style,
        v_total_rounds,
        v_feeder.bracket_side,
        v_feeder.round,
        v_feeder.match_index,
        v_feeder.next_match_id,
        v_feeder.next_match_slot
      );

      if v_w_dest.o_side = v_m1.bracket_side
         and v_w_dest.o_round = v_m1.round
         and v_w_dest.o_match_index = v_m1.match_index
         and v_w_dest.o_slot = p_slot_1 then
        v_w_feeders_1 := array_append(v_w_feeders_1, v_feeder.id);
      elsif v_w_dest.o_side = v_m2.bracket_side
         and v_w_dest.o_round = v_m2.round
         and v_w_dest.o_match_index = v_m2.match_index
         and v_w_dest.o_slot = p_slot_2 then
        v_w_feeders_2 := array_append(v_w_feeders_2, v_feeder.id);
      end if;

      select *
      into v_l_dest
      from public._tm_resolve_loser_dest(
        v_tournament.id,
        v_tournament.bracket_style,
        v_tournament.has_third_place,
        v_bracket_size,
        v_total_rounds,
        v_feeder.bracket_side,
        v_feeder.round,
        v_feeder.match_index,
        v_feeder.loser_next_match_id,
        v_feeder.loser_next_match_slot
      );

      if v_l_dest.o_side = v_m1.bracket_side
         and v_l_dest.o_round = v_m1.round
         and v_l_dest.o_match_index = v_m1.match_index
         and v_l_dest.o_slot = p_slot_1 then
        v_l_feeders_1 := array_append(v_l_feeders_1, v_feeder.id);
      elsif v_l_dest.o_side = v_m2.bracket_side
         and v_l_dest.o_round = v_m2.round
         and v_l_dest.o_match_index = v_m2.match_index
         and v_l_dest.o_slot = p_slot_2 then
        v_l_feeders_2 := array_append(v_l_feeders_2, v_feeder.id);
      end if;
    end loop;

    if coalesce(array_length(v_w_feeders_1, 1), 0) > 0 then
      update public.tournament_matches
      set
        next_match_id = v_m2.id,
        next_match_slot = p_slot_2,
        updated_at = now()
      where id = any(v_w_feeders_1);
    end if;

    if coalesce(array_length(v_w_feeders_2, 1), 0) > 0 then
      update public.tournament_matches
      set
        next_match_id = v_m1.id,
        next_match_slot = p_slot_1,
        updated_at = now()
      where id = any(v_w_feeders_2);
    end if;

    if coalesce(array_length(v_l_feeders_1, 1), 0) > 0 then
      update public.tournament_matches
      set
        loser_next_match_id = v_m2.id,
        loser_next_match_slot = p_slot_2,
        updated_at = now()
      where id = any(v_l_feeders_1);
    end if;

    if coalesce(array_length(v_l_feeders_2, 1), 0) > 0 then
      update public.tournament_matches
      set
        loser_next_match_id = v_m1.id,
        loser_next_match_slot = p_slot_1,
        updated_at = now()
      where id = any(v_l_feeders_2);
    end if;
  end if;

  -- Solo intercambiar entrant_a_id / entrant_b_id (sin tocar is_bye, status ni winner_entrant_id)
  if p_match_1_id = p_match_2_id then
    update public.tournament_matches
    set
      entrant_a_id = v_m1.entrant_b_id,
      entrant_b_id = v_m1.entrant_a_id,
      updated_at = now()
    where id = v_m1.id
    returning * into v_m1;
    v_m2 := v_m1;
  else
    if p_slot_1 = 'a' then
      update public.tournament_matches
      set entrant_a_id = v_val_2, updated_at = now()
      where id = v_m1.id
      returning * into v_m1;
    else
      update public.tournament_matches
      set entrant_b_id = v_val_2, updated_at = now()
      where id = v_m1.id
      returning * into v_m1;
    end if;

    if p_slot_2 = 'a' then
      update public.tournament_matches
      set entrant_a_id = v_val_1, updated_at = now()
      where id = v_m2.id
      returning * into v_m2;
    else
      update public.tournament_matches
      set entrant_b_id = v_val_1, updated_at = now()
      where id = v_m2.id
      returning * into v_m2;
    end if;
  end if;

  return jsonb_build_array(to_jsonb(v_m1), to_jsonb(v_m2));
end;
$$;

revoke all on function public.swap_pending_match_slots(uuid, uuid, text, uuid, text) from public, anon;
grant execute on function public.swap_pending_match_slots(uuid, uuid, text, uuid, text) to authenticated;

commit;
