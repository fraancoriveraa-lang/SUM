-- ============================================================================
-- SUM · Migración 019: Edición de fechas (Liga / Mundial) + Intercambio de
--       slots en cualquier ronda pendiente (estilo Champions League)
--       - Columnas opcionales de ruteo override en public.tournament_matches:
--         next_match_id, next_match_slot, loser_next_match_id, loser_next_match_slot
--       - Helpers _tm_resolve_winner_dest / _tm_resolve_loser_dest conectados en
--         _tm_clear_slot, _tm_place_entrant y report_tournament_match
--       - Nuevas RPCs (solo creador, status = 'active'):
--         1. swap_tournament_rounds(p_tournament_id, p_bracket_side, p_group_index, p_round_a, p_round_b)
--         2. move_tournament_match_round(p_tournament_id, p_match_id, p_target_round)
--         3. swap_pending_match_slots(p_tournament_id, p_match_1_id, p_slot_1, p_match_2_id, p_slot_2)
--            (y alias swap_pending_round1_slots delegando a ella)
-- Ejecutar manualmente en el SQL Editor de Supabase (después de 018).
-- ============================================================================

begin;

-- ============================================================================
-- 1. Columnas opcionales de ruteo en public.tournament_matches (idempotentes)
-- ============================================================================

alter table public.tournament_matches
  add column if not exists next_match_id uuid null references public.tournament_matches(id) on delete set null;

alter table public.tournament_matches
  add column if not exists next_match_slot text null;

alter table public.tournament_matches
  drop constraint if exists tournament_matches_next_match_slot_check;

alter table public.tournament_matches
  add constraint tournament_matches_next_match_slot_check
  check (next_match_slot is null or next_match_slot in ('a', 'b'));

alter table public.tournament_matches
  add column if not exists loser_next_match_id uuid null references public.tournament_matches(id) on delete set null;

alter table public.tournament_matches
  add column if not exists loser_next_match_slot text null;

alter table public.tournament_matches
  drop constraint if exists tournament_matches_loser_next_match_slot_check;

alter table public.tournament_matches
  add constraint tournament_matches_loser_next_match_slot_check
  check (loser_next_match_slot is null or loser_next_match_slot in ('a', 'b'));

-- ============================================================================
-- 2. Helpers internos de resolución de destino (override explícito o fórmula)
-- ============================================================================

create or replace function public._tm_resolve_winner_dest(
  p_tournament_id uuid,
  p_bracket_style text,
  p_total_rounds integer,
  p_bracket_side text,
  p_round integer,
  p_match_index integer,
  p_next_match_id uuid,
  p_next_match_slot text,
  out o_side text,
  out o_round integer,
  out o_match_index integer,
  out o_slot text
)
language plpgsql
stable
set search_path = public
as $$
begin
  o_side := null;
  o_round := null;
  o_match_index := null;
  o_slot := null;

  if p_next_match_id is not null and p_next_match_slot in ('a', 'b') then
    select tm.bracket_side, tm.round, tm.match_index
    into o_side, o_round, o_match_index
    from public.tournament_matches tm
    where tm.id = p_next_match_id
      and tm.tournament_id = p_tournament_id;

    if found then
      o_slot := p_next_match_slot;
      return;
    end if;
  end if;

  select d.o_side, d.o_round, d.o_match_index, d.o_slot
  into o_side, o_round, o_match_index, o_slot
  from public._tm_get_winner_dest(
    p_bracket_style,
    p_total_rounds,
    p_bracket_side,
    p_round,
    p_match_index
  ) d;
end;
$$;

revoke all on function public._tm_resolve_winner_dest(uuid, text, integer, text, integer, integer, uuid, text) from public, anon, authenticated;

create or replace function public._tm_resolve_loser_dest(
  p_tournament_id uuid,
  p_bracket_style text,
  p_has_third_place boolean,
  p_bracket_size integer,
  p_total_rounds integer,
  p_bracket_side text,
  p_round integer,
  p_match_index integer,
  p_loser_next_match_id uuid,
  p_loser_next_match_slot text,
  out o_side text,
  out o_round integer,
  out o_match_index integer,
  out o_slot text
)
language plpgsql
stable
set search_path = public
as $$
begin
  o_side := null;
  o_round := null;
  o_match_index := null;
  o_slot := null;

  if p_loser_next_match_id is not null and p_loser_next_match_slot in ('a', 'b') then
    select tm.bracket_side, tm.round, tm.match_index
    into o_side, o_round, o_match_index
    from public.tournament_matches tm
    where tm.id = p_loser_next_match_id
      and tm.tournament_id = p_tournament_id;

    if found then
      o_slot := p_loser_next_match_slot;
      return;
    end if;
  end if;

  select d.o_side, d.o_round, d.o_match_index, d.o_slot
  into o_side, o_round, o_match_index, o_slot
  from public._tm_get_loser_dest(
    p_bracket_style,
    p_has_third_place,
    p_bracket_size,
    p_total_rounds,
    p_bracket_side,
    p_round,
    p_match_index
  ) d;
end;
$$;

revoke all on function public._tm_resolve_loser_dest(uuid, text, boolean, integer, integer, text, integer, integer, uuid, text) from public, anon, authenticated;

-- ============================================================================
-- 3. Actualizar _tm_clear_slot y _tm_place_entrant para respetar overrides
-- ============================================================================

create or replace function public._tm_clear_slot(
  p_tournament_id uuid,
  p_bracket_style text,
  p_total_rounds integer,
  p_bracket_side text,
  p_round integer,
  p_match_index integer,
  p_slot text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_m public.tournament_matches%rowtype;
  v_dest record;
begin
  if p_bracket_side is null or p_round is null or p_match_index is null or p_slot is null then
    return;
  end if;

  select *
  into v_m
  from public.tournament_matches
  where tournament_id = p_tournament_id
    and bracket_side = p_bracket_side
    and round = p_round
    and match_index = p_match_index
  for update;

  if not found then
    return;
  end if;

  if v_m.status = 'completed' then
    raise exception 'Primero deshacé el resultado del cruce siguiente.'
      using errcode = '22023';
  end if;

  if v_m.status = 'bye' and v_m.winner_entrant_id is not null then
    select *
    into v_dest
    from public._tm_resolve_winner_dest(
      p_tournament_id,
      p_bracket_style,
      p_total_rounds,
      v_m.bracket_side,
      v_m.round,
      v_m.match_index,
      v_m.next_match_id,
      v_m.next_match_slot
    );

    if v_dest.o_side is not null then
      perform public._tm_clear_slot(
        p_tournament_id,
        p_bracket_style,
        p_total_rounds,
        v_dest.o_side,
        v_dest.o_round,
        v_dest.o_match_index,
        v_dest.o_slot
      );
    end if;

    if p_slot = 'a' then
      update public.tournament_matches
      set
        entrant_a_id = null,
        winner_entrant_id = null,
        is_bye = false,
        status = 'pending',
        updated_at = now()
      where id = v_m.id;
    else
      update public.tournament_matches
      set
        entrant_b_id = null,
        winner_entrant_id = null,
        is_bye = false,
        status = 'pending',
        updated_at = now()
      where id = v_m.id;
    end if;
    return;
  end if;

  if p_slot = 'a' then
    update public.tournament_matches
    set entrant_a_id = null, updated_at = now()
    where id = v_m.id;
  else
    update public.tournament_matches
    set entrant_b_id = null, updated_at = now()
    where id = v_m.id;
  end if;
end;
$$;

revoke all on function public._tm_clear_slot(uuid, text, integer, text, integer, integer, text) from public, anon, authenticated;

create or replace function public._tm_place_entrant(
  p_tournament_id uuid,
  p_bracket_style text,
  p_total_rounds integer,
  p_bracket_side text,
  p_round integer,
  p_match_index integer,
  p_slot text,
  p_entrant_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_m public.tournament_matches%rowtype;
  v_dest record;
  v_opposite_is_bye boolean;
begin
  if p_bracket_side is null or p_round is null or p_match_index is null or p_slot is null or p_entrant_id is null then
    return;
  end if;

  select *
  into v_m
  from public.tournament_matches
  where tournament_id = p_tournament_id
    and bracket_side = p_bracket_side
    and round = p_round
    and match_index = p_match_index
  for update;

  if not found then
    return;
  end if;

  if v_m.status = 'completed' then
    raise exception 'Primero deshacé el resultado del cruce siguiente.'
      using errcode = '22023';
  end if;

  if v_m.status = 'bye' and v_m.winner_entrant_id is not null and v_m.winner_entrant_id <> p_entrant_id then
    perform public._tm_clear_slot(
      p_tournament_id,
      p_bracket_style,
      p_total_rounds,
      p_bracket_side,
      p_round,
      p_match_index,
      p_slot
    );

    select *
    into v_m
    from public.tournament_matches
    where id = v_m.id
    for update;
  end if;

  if p_slot = 'a' then
    update public.tournament_matches
    set entrant_a_id = p_entrant_id, updated_at = now()
    where id = v_m.id
    returning * into v_m;
    v_opposite_is_bye := v_m.slot_b_is_bye;
  else
    update public.tournament_matches
    set entrant_b_id = p_entrant_id, updated_at = now()
    where id = v_m.id
    returning * into v_m;
    v_opposite_is_bye := v_m.slot_a_is_bye;
  end if;

  if v_opposite_is_bye then
    update public.tournament_matches
    set
      is_bye = true,
      status = 'bye',
      winner_entrant_id = p_entrant_id,
      updated_at = now()
    where id = v_m.id;

    select *
    into v_dest
    from public._tm_resolve_winner_dest(
      p_tournament_id,
      p_bracket_style,
      p_total_rounds,
      v_m.bracket_side,
      v_m.round,
      v_m.match_index,
      v_m.next_match_id,
      v_m.next_match_slot
    );

    if v_dest.o_side is not null then
      perform public._tm_place_entrant(
        p_tournament_id,
        p_bracket_style,
        p_total_rounds,
        v_dest.o_side,
        v_dest.o_round,
        v_dest.o_match_index,
        v_dest.o_slot,
        p_entrant_id
      );
    end if;
  end if;
end;
$$;

revoke all on function public._tm_place_entrant(uuid, text, integer, text, integer, integer, text, text) from public, anon, authenticated;

-- ============================================================================
-- 4. Actualizar report_tournament_match (misma firma de 7 params de 018)
--    usando _tm_resolve_winner_dest y _tm_resolve_loser_dest
-- ============================================================================

create or replace function public.report_tournament_match(
  p_match_id uuid,
  p_winner_entrant_id text default null,
  p_score_a text default null,
  p_score_b text default null,
  p_is_draw boolean default false,
  p_best_of integer default null,
  p_games jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_match public.tournament_matches%rowtype;
  v_tournament public.tournaments%rowtype;
  v_updated public.tournament_matches%rowtype;
  v_reset_match public.tournament_matches%rowtype;
  v_winner_id text;
  v_loser_id text;
  v_is_draw boolean := coalesce(p_is_draw, false);
  v_score_a text;
  v_score_b text;
  v_next_best_of integer;
  v_clean_games jsonb;
  v_has_games boolean;
  v_total_rounds integer;
  v_bracket_size integer;
  v_has_next_swiss_round boolean;
  v_allow_draws boolean;
  v_w_dest record;
  v_l_dest record;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para actualizar un cruce.'
      using errcode = '42501';
  end if;

  if p_match_id is null then
    raise exception 'Falta indicar el cruce.'
      using errcode = '22023';
  end if;

  if p_best_of is not null and p_best_of not in (1, 3, 5, 7) then
    raise exception 'Formato de serie inválido. Usá 1, 3, 5 o 7.'
      using errcode = '22023';
  end if;

  v_clean_games := public._tm_clean_series_games(p_games);
  v_has_games := jsonb_array_length(v_clean_games) > 0;

  select *
  into v_match
  from public.tournament_matches
  where id = p_match_id
  for update;

  if not found then
    raise exception 'No se encontró el cruce.'
      using errcode = 'P0002';
  end if;

  select *
  into v_tournament
  from public.tournaments
  where id = v_match.tournament_id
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
    raise exception 'Solo quien creó el torneo puede cargar resultados.'
      using errcode = '42501';
  end if;

  if v_match.status = 'bye' or v_match.is_bye then
    raise exception 'No se puede modificar un pase directo.'
      using errcode = '22023';
  end if;

  v_winner_id := nullif(btrim(coalesce(p_winner_entrant_id, '')), '');

  if v_winner_id is not null or v_is_draw or v_has_games then
    v_score_a := coalesce(nullif(btrim(coalesce(p_score_a, '')), ''), '0');
    v_score_b := coalesce(nullif(btrim(coalesce(p_score_b, '')), ''), '0');
    if char_length(v_score_a) > 16 or char_length(v_score_b) > 16 then
      raise exception 'El marcador no puede superar los 16 caracteres.'
        using errcode = '22023';
    end if;
    v_next_best_of := case
      when p_best_of is null then v_match.best_of
      when p_best_of = 1 then null
      else p_best_of
    end;
  else
    v_score_a := null;
    v_score_b := null;
    v_next_best_of := v_match.best_of;
  end if;

  -- Candado de torneo finalizado
  if v_tournament.status = 'completed' then
    if not (
      v_match.bracket_side = 'third_place'
      and v_match.status = 'pending'
      and (v_winner_id is not null or v_has_games)
      and not v_is_draw
    ) then
      raise exception 'El torneo está finalizado. Reabrilo para editar resultados.'
        using errcode = '22023';
    end if;
  end if;

  -- Guardar avance parcial (pending) cuando winner=null, is_draw=false y games no vacío
  if v_winner_id is null and not v_is_draw and v_has_games then
    if v_match.bracket_side in ('swiss', 'group') and v_tournament.current_stage = 'playoffs' then
      raise exception 'Primero cancelá los playoffs.'
        using errcode = '22023';
    end if;

    if v_match.status = 'completed' then
      raise exception 'Primero deshacé el resultado para guardar un avance pendiente.'
        using errcode = '22023';
    end if;

    if v_match.entrant_a_id is null or v_match.entrant_b_id is null then
      raise exception 'Todavía faltan definir ambos lados de este cruce.'
        using errcode = '22023';
    end if;

    update public.tournament_matches
    set
      winner_entrant_id = null,
      is_draw = false,
      score_a = v_score_a,
      score_b = v_score_b,
      best_of = v_next_best_of,
      games = v_clean_games,
      status = 'pending',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- Caso 0: Cruces de Liga, Suizo y Grupos (Mundial)
  if v_match.bracket_side in ('league', 'swiss', 'group') then
    if v_match.bracket_side = 'group' then
      if v_tournament.current_stage = 'playoffs' then
        raise exception 'Primero cancelá los playoffs.'
          using errcode = '22023';
      end if;
      v_has_next_swiss_round := false;
    elsif v_match.bracket_side = 'swiss' then
      if v_tournament.current_stage = 'playoffs' then
        raise exception 'Primero cancelá los playoffs.'
          using errcode = '22023';
      end if;

      select exists (
        select 1
        from public.tournament_matches tm
        where tm.tournament_id = v_tournament.id
          and tm.bracket_side = 'swiss'
          and tm.round = v_match.round + 1
      )
      into v_has_next_swiss_round;
    else
      v_has_next_swiss_round := false;
    end if;

    if v_winner_id is null and not v_is_draw then
      if v_has_next_swiss_round then
        raise exception 'Primero deshacé la ronda siguiente.'
          using errcode = '22023';
      end if;

      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
        games = '[]'::jsonb,
        status = 'pending',
        updated_at = now()
      where id = v_match.id
      returning * into v_updated;

      return to_jsonb(v_updated);
    end if;

    if v_match.entrant_a_id is null or v_match.entrant_b_id is null then
      raise exception 'Todavía faltan definir ambos lados de este cruce.'
        using errcode = '22023';
    end if;

    if v_is_draw then
      v_allow_draws := coalesce((v_tournament.format_settings ->> 'allow_draws')::boolean, false);
      if not v_allow_draws then
        raise exception 'Este torneo no permite empates.'
          using errcode = '22023';
      end if;

      if v_has_next_swiss_round and not (v_match.status = 'completed' and v_match.is_draw) then
        raise exception 'Primero deshacé la ronda siguiente.'
          using errcode = '22023';
      end if;

      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = true,
        score_a = v_score_a,
        score_b = v_score_b,
        best_of = v_next_best_of,
        games = v_clean_games,
        status = 'completed',
        updated_at = now()
      where id = v_match.id
      returning * into v_updated;

      return to_jsonb(v_updated);
    end if;

    if v_winner_id <> v_match.entrant_a_id and v_winner_id <> v_match.entrant_b_id then
      raise exception 'El ganador elegido no corresponde a este cruce.'
        using errcode = '22023';
    end if;

    if v_has_next_swiss_round
       and not (v_match.status = 'completed' and not v_match.is_draw and v_match.winner_entrant_id = v_winner_id) then
      raise exception 'Primero deshacé la ronda siguiente.'
        using errcode = '22023';
    end if;

    update public.tournament_matches
    set
      winner_entrant_id = v_winner_id,
      is_draw = false,
      score_a = v_score_a,
      score_b = v_score_b,
      best_of = v_next_best_of,
      games = v_clean_games,
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  if v_is_draw then
    raise exception 'Los cruces de eliminación no permiten empate.'
      using errcode = '22023';
  end if;

  v_total_rounds := coalesce(v_tournament.total_rounds, 1);
  v_bracket_size := coalesce(v_tournament.bracket_size, 2);

  -- Caso 1: 3° puesto
  if v_match.bracket_side = 'third_place' then
    if v_winner_id is null then
      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
        games = '[]'::jsonb,
        status = 'pending',
        updated_at = now()
      where id = v_match.id
      returning * into v_updated;

      return to_jsonb(v_updated);
    end if;

    if v_match.entrant_a_id is null or v_match.entrant_b_id is null then
      raise exception 'Todavía faltan definir ambos lados de este cruce.'
        using errcode = '22023';
    end if;

    if v_winner_id <> v_match.entrant_a_id and v_winner_id <> v_match.entrant_b_id then
      raise exception 'El ganador elegido no corresponde a este cruce.'
        using errcode = '22023';
    end if;

    update public.tournament_matches
    set
      winner_entrant_id = v_winner_id,
      is_draw = false,
      score_a = v_score_a,
      score_b = v_score_b,
      best_of = v_next_best_of,
      games = v_clean_games,
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- Caso 2: Gran Final (reset)
  if v_match.bracket_side = 'grand_final_reset' then
    if v_winner_id is null then
      update public.tournaments
      set
        status = 'active',
        champion_entrant_id = null,
        champion_entrant_ids = null,
        updated_at = now()
      where id = v_tournament.id;

      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
        games = '[]'::jsonb,
        status = 'pending',
        updated_at = now()
      where id = v_match.id
      returning * into v_updated;

      return to_jsonb(v_updated);
    end if;

    if v_match.entrant_a_id is null or v_match.entrant_b_id is null then
      raise exception 'Todavía faltan definir ambos lados de este cruce.'
        using errcode = '22023';
    end if;

    if v_winner_id <> v_match.entrant_a_id and v_winner_id <> v_match.entrant_b_id then
      raise exception 'El ganador elegido no corresponde a este cruce.'
        using errcode = '22023';
    end if;

    update public.tournaments
    set
      status = 'completed',
      champion_entrant_id = v_winner_id,
      champion_entrant_ids = array[v_winner_id],
      updated_at = now()
    where id = v_tournament.id;

    update public.tournament_matches
    set
      winner_entrant_id = v_winner_id,
      is_draw = false,
      score_a = v_score_a,
      score_b = v_score_b,
      best_of = v_next_best_of,
      games = v_clean_games,
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- Caso 3: Gran Final (doble eliminación)
  if v_match.bracket_side = 'grand_final' then
    select *
    into v_reset_match
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'grand_final_reset'
      and round = 1
      and match_index = 0
    for update;

    if v_winner_id is null then
      if v_reset_match.id is not null then
        if v_reset_match.status = 'completed' then
          raise exception 'Primero deshacé el resultado de la Gran Final (reset).'
            using errcode = '22023';
        end if;
        delete from public.tournament_matches where id = v_reset_match.id;
      end if;

      update public.tournaments
      set
        status = 'active',
        champion_entrant_id = null,
        champion_entrant_ids = null,
        updated_at = now()
      where id = v_tournament.id;

      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
        games = '[]'::jsonb,
        status = 'pending',
        updated_at = now()
      where id = v_match.id
      returning * into v_updated;

      return to_jsonb(v_updated);
    end if;

    if v_match.entrant_a_id is null or v_match.entrant_b_id is null then
      raise exception 'Todavía faltan definir ambos lados de este cruce.'
        using errcode = '22023';
    end if;

    if v_winner_id <> v_match.entrant_a_id and v_winner_id <> v_match.entrant_b_id then
      raise exception 'El ganador elegido no corresponde a este cruce.'
        using errcode = '22023';
    end if;

    if v_match.status = 'completed' and v_match.winner_entrant_id = v_winner_id then
      update public.tournament_matches
      set
        score_a = v_score_a,
        score_b = v_score_b,
        best_of = v_next_best_of,
        games = v_clean_games,
        updated_at = now()
      where id = v_match.id
      returning * into v_updated;

      return to_jsonb(v_updated);
    end if;

    if v_winner_id = v_match.entrant_a_id then
      if v_reset_match.id is not null then
        if v_reset_match.status = 'completed' then
          raise exception 'Primero deshacé el resultado de la Gran Final (reset).'
            using errcode = '22023';
        end if;
        delete from public.tournament_matches where id = v_reset_match.id;
      end if;

      update public.tournaments
      set
        status = 'completed',
        champion_entrant_id = v_winner_id,
        champion_entrant_ids = array[v_winner_id],
        updated_at = now()
      where id = v_tournament.id;
    else
      if v_tournament.grand_final_reset then
        if v_reset_match.id is null then
          insert into public.tournament_matches (
            tournament_id, group_id, bracket_side, round, match_index,
            entrant_a_id, entrant_b_id, status
          )
          values (
            v_tournament.id, v_tournament.group_id, 'grand_final_reset', 1, 0,
            v_match.entrant_a_id, v_match.entrant_b_id, 'pending'
          );
        elsif v_reset_match.status = 'completed' then
          raise exception 'Primero deshacé el resultado de la Gran Final (reset).'
            using errcode = '22023';
        else
          update public.tournament_matches
          set
            entrant_a_id = v_match.entrant_a_id,
            entrant_b_id = v_match.entrant_b_id,
            updated_at = now()
          where id = v_reset_match.id;
        end if;

        update public.tournaments
        set
          status = 'active',
          champion_entrant_id = null,
          champion_entrant_ids = null,
          updated_at = now()
        where id = v_tournament.id;
      else
        update public.tournaments
        set
          status = 'completed',
          champion_entrant_id = v_winner_id,
          champion_entrant_ids = array[v_winner_id],
          updated_at = now()
        where id = v_tournament.id;
      end if;
    end if;

    update public.tournament_matches
    set
      winner_entrant_id = v_winner_id,
      is_draw = false,
      score_a = v_score_a,
      score_b = v_score_b,
      best_of = v_next_best_of,
      games = v_clean_games,
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- Caso 4: Winners y Losers (respetando overrides next_match_id / loser_next_match_id)
  select *
  into v_w_dest
  from public._tm_resolve_winner_dest(
    v_tournament.id,
    v_tournament.bracket_style,
    v_total_rounds,
    v_match.bracket_side,
    v_match.round,
    v_match.match_index,
    v_match.next_match_id,
    v_match.next_match_slot
  );

  select *
  into v_l_dest
  from public._tm_resolve_loser_dest(
    v_tournament.id,
    v_tournament.bracket_style,
    v_tournament.has_third_place,
    v_bracket_size,
    v_total_rounds,
    v_match.bracket_side,
    v_match.round,
    v_match.match_index,
    v_match.loser_next_match_id,
    v_match.loser_next_match_slot
  );

  if v_winner_id is null then
    if v_w_dest.o_side is not null then
      perform public._tm_clear_slot(
        v_tournament.id,
        v_tournament.bracket_style,
        v_total_rounds,
        v_w_dest.o_side,
        v_w_dest.o_round,
        v_w_dest.o_match_index,
        v_w_dest.o_slot
      );
    else
      update public.tournaments
      set
        status = 'active',
        champion_entrant_id = null,
        champion_entrant_ids = null,
        updated_at = now()
      where id = v_tournament.id;
    end if;

    if v_l_dest.o_side is not null then
      perform public._tm_clear_slot(
        v_tournament.id,
        v_tournament.bracket_style,
        v_total_rounds,
        v_l_dest.o_side,
        v_l_dest.o_round,
        v_l_dest.o_match_index,
        v_l_dest.o_slot
      );
    end if;

    update public.tournament_matches
    set
      winner_entrant_id = null,
      is_draw = false,
      score_a = null,
      score_b = null,
      games = '[]'::jsonb,
      status = 'pending',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  if v_match.entrant_a_id is null or v_match.entrant_b_id is null then
    raise exception 'Todavía faltan definir ambos lados de este cruce.'
      using errcode = '22023';
  end if;

  if v_winner_id <> v_match.entrant_a_id and v_winner_id <> v_match.entrant_b_id then
    raise exception 'El ganador elegido no corresponde a este cruce.'
      using errcode = '22023';
  end if;

  if v_match.status = 'completed' and v_match.winner_entrant_id = v_winner_id then
    update public.tournament_matches
    set
      score_a = v_score_a,
      score_b = v_score_b,
      best_of = v_next_best_of,
      games = v_clean_games,
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  v_loser_id := case
    when v_winner_id = v_match.entrant_a_id then v_match.entrant_b_id
    else v_match.entrant_a_id
  end;

  if v_match.status = 'completed' then
    if v_w_dest.o_side is not null then
      perform public._tm_clear_slot(
        v_tournament.id,
        v_tournament.bracket_style,
        v_total_rounds,
        v_w_dest.o_side,
        v_w_dest.o_round,
        v_w_dest.o_match_index,
        v_w_dest.o_slot
      );
    end if;

    if v_l_dest.o_side is not null then
      perform public._tm_clear_slot(
        v_tournament.id,
        v_tournament.bracket_style,
        v_total_rounds,
        v_l_dest.o_side,
        v_l_dest.o_round,
        v_l_dest.o_match_index,
        v_l_dest.o_slot
      );
    end if;
  end if;

  if v_w_dest.o_side is not null then
    perform public._tm_place_entrant(
      v_tournament.id,
      v_tournament.bracket_style,
      v_total_rounds,
      v_w_dest.o_side,
      v_w_dest.o_round,
      v_w_dest.o_match_index,
      v_w_dest.o_slot,
      v_winner_id
    );
  else
    update public.tournaments
    set
      status = 'completed',
      champion_entrant_id = v_winner_id,
      champion_entrant_ids = array[v_winner_id],
      updated_at = now()
    where id = v_tournament.id;
  end if;

  if v_l_dest.o_side is not null then
    perform public._tm_place_entrant(
      v_tournament.id,
      v_tournament.bracket_style,
      v_total_rounds,
      v_l_dest.o_side,
      v_l_dest.o_round,
      v_l_dest.o_match_index,
      v_l_dest.o_slot,
      v_loser_id
    );
  end if;

  update public.tournament_matches
  set
    winner_entrant_id = v_winner_id,
    is_draw = false,
    score_a = v_score_a,
    score_b = v_score_b,
    best_of = v_next_best_of,
    games = v_clean_games,
    status = 'completed',
    updated_at = now()
  where id = v_match.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.report_tournament_match(uuid, text, text, text, boolean, integer, jsonb) from public, anon;
grant execute on function public.report_tournament_match(uuid, text, text, text, boolean, integer, jsonb) to authenticated;

-- ============================================================================
-- 5. RPC: swap_tournament_rounds (Liga / Mundial fase de grupos)
-- ============================================================================

create or replace function public.swap_tournament_rounds(
  p_tournament_id uuid,
  p_bracket_side text,
  p_group_index integer,
  p_round_a integer,
  p_round_b integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tournament public.tournaments%rowtype;
  v_group_index integer;
  v_group_count integer;
  v_has_a boolean;
  v_has_b boolean;
  v_offset integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para intercambiar fechas.'
      using errcode = '42501';
  end if;

  if p_tournament_id is null then
    raise exception 'Falta indicar el torneo.'
      using errcode = '22023';
  end if;

  if p_bracket_side is null or p_bracket_side not in ('league', 'group') then
    raise exception 'Solo se pueden intercambiar fechas en Liga o fase de grupos.'
      using errcode = '22023';
  end if;

  if p_round_a is null or p_round_b is null
     or p_round_a < 1 or p_round_a > 40
     or p_round_b < 1 or p_round_b > 40 then
    raise exception 'Número de fecha inválido (1 a 40).'
      using errcode = '22023';
  end if;

  if p_round_a = p_round_b then
    raise exception 'Elegí dos fechas distintas para intercambiar.'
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
    raise exception 'Solo quien creó el torneo puede editar las fechas.'
      using errcode = '42501';
  end if;

  if v_tournament.status <> 'active' then
    raise exception 'El torneo está finalizado. Reabrilo para editar las fechas.'
      using errcode = '22023';
  end if;

  if p_bracket_side = 'league' then
    if v_tournament.mode <> 'league' then
      raise exception 'Este torneo no es una Liga.'
        using errcode = '22023';
    end if;
    v_group_index := null;
  else
    if v_tournament.mode <> 'groups_knockout' then
      raise exception 'Este torneo no tiene fase de grupos.'
        using errcode = '22023';
    end if;
    if v_tournament.current_stage = 'playoffs' then
      raise exception 'Primero cancelá los playoffs para editar la fase de grupos.'
        using errcode = '22023';
    end if;
    v_group_count := coalesce((v_tournament.format_settings ->> 'group_count')::integer, 2);
    if p_group_index is null or p_group_index < 0 or p_group_index >= v_group_count then
      raise exception 'Grupo inválido.'
        using errcode = '22023';
    end if;
    v_group_index := p_group_index;
  end if;

  -- Bloquear filas de ambas fechas
  perform 1
  from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side = p_bracket_side
    and coalesce(group_index, -1) = coalesce(v_group_index, -1)
    and round in (p_round_a, p_round_b)
  for update;

  select exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = p_bracket_side
      and coalesce(group_index, -1) = coalesce(v_group_index, -1)
      and round = p_round_a
  )
  into v_has_a;

  select exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = p_bracket_side
      and coalesce(group_index, -1) = coalesce(v_group_index, -1)
      and round = p_round_b
  )
  into v_has_b;

  if not v_has_a or not v_has_b then
    raise exception 'Ambas fechas deben tener partidos para poder intercambiarse.'
      using errcode = '22023';
  end if;

  -- Desplazamiento temporal de match_index (>= 0) para no violar tournament_matches_unique_slot ni el CHECK de round
  select coalesce(max(match_index), 0) + 1000
  into v_offset
  from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side = p_bracket_side
    and coalesce(group_index, -1) = coalesce(v_group_index, -1)
    and round in (p_round_a, p_round_b);

  update public.tournament_matches
  set match_index = match_index + v_offset, updated_at = now()
  where tournament_id = v_tournament.id
    and bracket_side = p_bracket_side
    and coalesce(group_index, -1) = coalesce(v_group_index, -1)
    and round = p_round_a;

  update public.tournament_matches
  set round = p_round_b, updated_at = now()
  where tournament_id = v_tournament.id
    and bracket_side = p_bracket_side
    and coalesce(group_index, -1) = coalesce(v_group_index, -1)
    and round = p_round_a
    and match_index >= v_offset;

  update public.tournament_matches
  set round = p_round_a, updated_at = now()
  where tournament_id = v_tournament.id
    and bracket_side = p_bracket_side
    and coalesce(group_index, -1) = coalesce(v_group_index, -1)
    and round = p_round_b
    and match_index < v_offset;

  update public.tournament_matches
  set match_index = match_index - v_offset, updated_at = now()
  where tournament_id = v_tournament.id
    and bracket_side = p_bracket_side
    and coalesce(group_index, -1) = coalesce(v_group_index, -1)
    and round = p_round_b
    and match_index >= v_offset;

  return jsonb_build_object(
    'swapped', true,
    'round_a', p_round_a,
    'round_b', p_round_b
  );
end;
$$;

revoke all on function public.swap_tournament_rounds(uuid, text, integer, integer, integer) from public, anon;
grant execute on function public.swap_tournament_rounds(uuid, text, integer, integer, integer) to authenticated;

-- ============================================================================
-- 6. RPC: move_tournament_match_round (mover partido suelto en Liga / Grupos)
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
    if v_tournament.current_stage = 'playoffs' then
      raise exception 'Primero cancelá los playoffs para editar la fase de grupos.'
        using errcode = '22023';
    end if;
  end if;

  if v_match.is_bye or v_match.status = 'bye' then
    raise exception 'No se puede mover una fecha libre.'
      using errcode = '22023';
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
-- 7. RPC: swap_pending_match_slots (generaliza swap_pending_round1_slots)
--    - Liga / Grupos: cualquier par de fechas pendientes (mismo group_index)
--    - Suizo: misma última ronda pendiente
--    - Winners / Losers: cualquier misma ronda pendiente (R1, Octavos, Cuartos, Semis...)
--      actualizando también (next_match_id, next_match_slot) y
--      (loser_next_match_id, loser_next_match_slot) de los feeders previos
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

  if v_m1.status <> 'pending' or v_m1.is_bye or v_m2.status <> 'pending' or v_m2.is_bye then
    raise exception 'Solo se pueden intercambiar cruces pendientes que todavía no se jugaron.'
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
  elsif v_m1.bracket_side = 'group' then
    if v_tournament.mode <> 'groups_knockout' then
      raise exception 'Este torneo no tiene fase de grupos.'
        using errcode = '22023';
    end if;
    if v_tournament.current_stage = 'playoffs' then
      raise exception 'Primero cancelá los playoffs para editar la fase de grupos.'
        using errcode = '22023';
    end if;
  elsif v_m1.bracket_side = 'swiss' then
    if v_tournament.mode <> 'swiss' or v_tournament.current_stage <> 'swiss' then
      raise exception 'No se pueden intercambiar cruces del suizo en esta etapa.'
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
    raise exception 'Solo se pueden intercambiar participantes reales (sin pases directos ni lugares vacíos).'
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

-- Alias retrocompatible que delega a swap_pending_match_slots
create or replace function public.swap_pending_round1_slots(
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
begin
  return public.swap_pending_match_slots(
    p_tournament_id,
    p_match_1_id,
    p_slot_1,
    p_match_2_id,
    p_slot_2
  );
end;
$$;

revoke all on function public.swap_pending_round1_slots(uuid, uuid, text, uuid, text) from public, anon;
grant execute on function public.swap_pending_round1_slots(uuid, uuid, text, uuid, text) to authenticated;

commit;
