-- ============================================================================
-- SUM · Migración 018: Partidos por serie (games en Bo3/Bo5) + consolidación
--       idempotente de 017 (co-campeones y playoffs 2..16 en Mundial)
--       - Columna public.tournament_matches.games jsonb not null default '[]'
--       - report_tournament_match: agrega p_games jsonb default '[]'::jsonb
--         (drop firma de 6 params), permite guardar avance (status = 'pending'
--         con games no vacío) o deshacer todo (games vacío), sin exigir 2-1
--       - swap_pending_round1_slots: bloquea si algún cruce tiene games no vacío
--       - Incluye idempotentemente champion_entrant_ids y playoffs 2..16 de 017
--         para poder correrse tanto sobre 016 como sobre 017 sin errores.
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Columnas incrementales + constraints (idempotentes)
-- ============================================================================

alter table public.tournaments
  add column if not exists champion_entrant_ids text[] null;

update public.tournaments
set champion_entrant_ids = array[champion_entrant_id]
where champion_entrant_ids is null
  and champion_entrant_id is not null;

alter table public.tournament_matches
  add column if not exists games jsonb not null default '[]'::jsonb;

alter table public.tournament_matches
  drop constraint if exists tournament_matches_games_check;

alter table public.tournament_matches
  add constraint tournament_matches_games_check
  check (jsonb_typeof(games) = 'array' and jsonb_array_length(games) <= 7);

-- ============================================================================
-- 2. Helper interno para validar y normalizar p_games (max 7 partidos)
-- ============================================================================

create or replace function public._tm_clean_series_games(
  p_games jsonb
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_raw jsonb := coalesce(p_games, '[]'::jsonb);
  v_clean jsonb := '[]'::jsonb;
  v_item jsonb;
  v_idx integer := 0;
  v_score_a text;
  v_score_b text;
  v_winner text;
begin
  if jsonb_typeof(v_raw) <> 'array' then
    raise exception 'El detalle de partidos debe ser una lista válida.'
      using errcode = '22023';
  end if;

  if jsonb_array_length(v_raw) > 7 then
    raise exception 'Una serie no puede tener más de 7 partidos.'
      using errcode = '22023';
  end if;

  for v_item in
    select value from jsonb_array_elements(v_raw)
  loop
    v_idx := v_idx + 1;
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Cada partido de la serie debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    v_score_a := coalesce(nullif(btrim(coalesce(v_item ->> 'score_a', '')), ''), '0');
    v_score_b := coalesce(nullif(btrim(coalesce(v_item ->> 'score_b', '')), ''), '0');

    if char_length(v_score_a) > 16 or char_length(v_score_b) > 16 then
      raise exception 'El marcador de cada partido no puede superar los 16 caracteres.'
        using errcode = '22023';
    end if;

    v_winner := nullif(btrim(coalesce(v_item ->> 'winner', '')), '');
    if v_winner is not null and v_winner not in ('a', 'b', 'draw') then
      raise exception 'Ganador de partido inválido. Usá "a", "b", "draw" o null.'
        using errcode = '22023';
    end if;

    v_clean := v_clean || jsonb_build_array(
      jsonb_build_object(
        'game', v_idx,
        'score_a', v_score_a,
        'score_b', v_score_b,
        'winner', v_winner
      )
    );
  end loop;

  return v_clean;
end;
$$;

revoke all on function public._tm_clean_series_games(jsonb) from public, anon, authenticated;

-- ============================================================================
-- 3. RPC: report_tournament_match (reemplaza firma de 6 params por 7 con p_games)
-- ============================================================================

drop function if exists public.report_tournament_match(uuid, text, text, text, boolean, integer);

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

  -- Caso 4: Winners y Losers
  select *
  into v_w_dest
  from public._tm_get_winner_dest(
    v_tournament.bracket_style,
    v_total_rounds,
    v_match.bracket_side,
    v_match.round,
    v_match.match_index
  );

  select *
  into v_l_dest
  from public._tm_get_loser_dest(
    v_tournament.bracket_style,
    v_tournament.has_third_place,
    v_bracket_size,
    v_total_rounds,
    v_match.bracket_side,
    v_match.round,
    v_match.match_index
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
-- 4. RPC: swap_pending_round1_slots (bloquea si algún cruce tiene games)
-- ============================================================================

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
declare
  v_uid uuid := auth.uid();
  v_tournament public.tournaments%rowtype;
  v_m1 public.tournament_matches%rowtype;
  v_m2 public.tournament_matches%rowtype;
  v_expected_side text;
  v_val_1 text;
  v_val_2 text;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para intercambiar cruces.'
      using errcode = '42501';
  end if;

  if p_slot_1 not in ('a', 'b') or p_slot_2 not in ('a', 'b') then
    raise exception 'Slot inválido.'
      using errcode = '22023';
  end if;

  if p_match_1_id is null or p_match_2_id is null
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
    raise exception 'El torneo está finalizado. Reabrilo para editar la llave.'
      using errcode = '22023';
  end if;

  if v_tournament.mode = 'bracket'
     or (v_tournament.mode in ('swiss', 'groups_knockout') and v_tournament.current_stage = 'playoffs') then
    v_expected_side := 'winners';
  elsif v_tournament.mode = 'swiss' and v_tournament.current_stage = 'swiss' then
    if exists (
      select 1
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and bracket_side = 'swiss'
        and round = 2
    ) then
      raise exception 'Ya existe Ronda 2. Deshacela primero para modificar Ronda 1.'
        using errcode = '22023';
    end if;
    v_expected_side := 'swiss';
  else
    raise exception 'Este torneo no admite intercambio en Ronda 1.'
      using errcode = '22023';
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

  if p_match_1_id = p_match_2_id then
    v_m2 := v_m1;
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
  end if;

  if v_m1.bracket_side <> v_expected_side or v_m2.bracket_side <> v_expected_side
     or v_m1.round <> 1 or v_m2.round <> 1 then
    raise exception 'Solo se pueden intercambiar cruces de Ronda 1.'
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

  v_val_1 := case when p_slot_1 = 'a' then v_m1.entrant_a_id else v_m1.entrant_b_id end;
  v_val_2 := case when p_slot_2 = 'a' then v_m2.entrant_a_id else v_m2.entrant_b_id end;

  if v_val_1 is null or v_val_2 is null then
    raise exception 'Solo se pueden intercambiar participantes reales (sin pases directos).'
      using errcode = '22023';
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

revoke all on function public.swap_pending_round1_slots(uuid, uuid, text, uuid, text) from public, anon;
grant execute on function public.swap_pending_round1_slots(uuid, uuid, text, uuid, text) to authenticated;

-- ============================================================================
-- 5. RPC: reopen_tournament (limpia también games del cruce decisivo)
-- ============================================================================

create or replace function public.reopen_tournament(
  p_tournament_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tournament public.tournaments%rowtype;
  v_updated public.tournaments%rowtype;
  v_deciding_match_id uuid;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para reabrir un torneo.'
      using errcode = '42501';
  end if;

  if p_tournament_id is null then
    raise exception 'Falta indicar el torneo a reabrir.'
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
    raise exception 'Solo quien creó el torneo puede reabrirlo.'
      using errcode = '42501';
  end if;

  if v_tournament.mode = 'quick' then
    raise exception 'Los torneos de carga rápida no se pueden reabrir.'
      using errcode = '22023';
  end if;

  if v_tournament.status <> 'completed' then
    raise exception 'El torneo ya está en curso.'
      using errcode = '22023';
  end if;

  if v_tournament.mode = 'bracket'
     or (v_tournament.mode in ('swiss', 'groups_knockout') and v_tournament.current_stage = 'playoffs') then
    select id
    into v_deciding_match_id
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'grand_final_reset'
      and round = 1
      and match_index = 0
    for update;

    if v_deciding_match_id is null then
      if v_tournament.bracket_style = 'double' then
        select id
        into v_deciding_match_id
        from public.tournament_matches
        where tournament_id = v_tournament.id
          and bracket_side = 'grand_final'
          and round = 1
          and match_index = 0
        for update;
      else
        select id
        into v_deciding_match_id
        from public.tournament_matches
        where tournament_id = v_tournament.id
          and bracket_side = 'winners'
          and round = coalesce(v_tournament.total_rounds, 1)
          and match_index = 0
        for update;
      end if;
    end if;

    if v_deciding_match_id is not null then
      update public.tournament_matches
      set
        status = 'pending',
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
        games = '[]'::jsonb,
        updated_at = now()
      where id = v_deciding_match_id;
    end if;
  end if;

  update public.tournaments
  set
    status = 'active',
    champion_entrant_id = null,
    champion_entrant_ids = null,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.reopen_tournament(uuid) from public, anon;
grant execute on function public.reopen_tournament(uuid) to authenticated;

commit;
