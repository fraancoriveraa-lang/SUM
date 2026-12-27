-- ============================================================================
-- SUM · Migración 014: Nuevos formatos de torneo
--       - Liga (league): todos contra todos por fechas (1 o 2 vueltas, empates)
--       - Suizo (swiss): Estilo Worlds (K victorias / L derrotas) o Rondas fijas
--         + Playoffs opcionales (Top 2 / Top 4 / Top 8)
--       - Ranking único (ranking): clasificación directa con empates opcionales
--       - Nuevas RPCs: generate_next_swiss_round, delete_latest_swiss_round,
--         start_swiss_playoffs, undo_swiss_playoffs, save_ranking_standings,
--         complete_tournament_with_champion
--       - Actualización de create_tournament, report_tournament_match y
--         reopen_tournament (100% compatible con torneos existentes)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Cambios incrementales en public.tournaments
-- ============================================================================

do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'tournaments'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%mode%'
  loop
    execute format(
      'alter table public.tournaments drop constraint if exists %I',
      v_con.conname
    );
  end loop;
end;
$$;

alter table public.tournaments
  add constraint tournaments_mode_check
  check (mode in ('bracket', 'league', 'swiss', 'ranking', 'quick'));

alter table public.tournaments
  add column if not exists format_settings jsonb not null default '{}'::jsonb;

alter table public.tournaments
  add column if not exists current_stage text not null default 'main';

alter table public.tournaments
  drop constraint if exists tournaments_current_stage_check;

alter table public.tournaments
  add constraint tournaments_current_stage_check
  check (current_stage in ('main', 'swiss', 'playoffs'));

alter table public.tournaments
  add column if not exists standings jsonb null;

-- ============================================================================
-- 2. Cambios incrementales en public.tournament_matches
-- ============================================================================

alter table public.tournament_matches
  drop constraint if exists tournament_matches_bracket_side_check;

alter table public.tournament_matches
  add constraint tournament_matches_bracket_side_check
  check (
    bracket_side in (
      'winners',
      'losers',
      'grand_final',
      'grand_final_reset',
      'third_place',
      'league',
      'swiss'
    )
  );

do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'tournament_matches'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%round%'
  loop
    execute format(
      'alter table public.tournament_matches drop constraint if exists %I',
      v_con.conname
    );
  end loop;
end;
$$;

alter table public.tournament_matches
  add constraint tournament_matches_round_check
  check (round >= 1 and round <= 40);

alter table public.tournament_matches
  add column if not exists is_draw boolean not null default false;

-- ============================================================================
-- 3. RPC: create_tournament (reemplaza firma de 15 parámetros por 17)
-- ============================================================================

drop function if exists public.create_tournament(
  uuid,
  text,
  text,
  text,
  text,
  jsonb,
  date,
  text,
  jsonb,
  text,
  text,
  uuid,
  text,
  boolean,
  boolean
);

create or replace function public.create_tournament(
  p_group_id uuid,
  p_name text,
  p_game_name text,
  p_mode text,
  p_entry_type text,
  p_entrants jsonb,
  p_played_at date default current_date,
  p_seeding text default 'random',
  p_round1_pairs jsonb default null,
  p_champion_entrant_id text default null,
  p_note text default null,
  p_event_id uuid default null,
  p_bracket_style text default 'single',
  p_has_third_place boolean default false,
  p_grand_final_reset boolean default true,
  p_format_settings jsonb default '{}'::jsonb,
  p_standings jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_game_name text;
  v_game_key text;
  v_note text;
  v_played_at date;
  v_creator_member_id uuid;
  v_creator_name text;
  v_bracket_style text;
  v_has_third_place boolean;
  v_grand_final_reset boolean;
  v_settings jsonb := coalesce(p_format_settings, '{}'::jsonb);
  v_clean_settings jsonb := '{}'::jsonb;
  v_entrant_count integer;
  v_entrant_idx integer := 0;
  v_entrant jsonb;
  v_entrant_id text;
  v_entrant_label text;
  v_players_raw jsonb;
  v_players_count integer;
  v_players_clean jsonb;
  v_player jsonb;
  v_member_id_text text;
  v_member_id uuid;
  v_member_name text;
  v_guest_name text;
  v_guest_key text;
  v_seen_entrant_ids text[] := '{}'::text[];
  v_seen_member_ids uuid[] := '{}'::uuid[];
  v_seen_guest_keys text[] := '{}'::text[];
  v_team_member_ids uuid[];
  v_team_guest_keys text[];
  v_clean_entrants jsonb := '[]'::jsonb;
  v_champion_id text;
  v_bracket_size integer := null;
  v_total_rounds integer := null;
  v_losers_rounds integer := 0;
  v_r1_count integer;
  v_bye_count integer;
  v_shuffled_ids text[];
  v_bye_order integer[];
  v_bye_slots integer[];
  v_r1_a text[];
  v_r1_b text[];
  v_cursor integer;
  v_pair jsonb;
  v_pair_a text;
  v_pair_b text;
  v_pair_idx integer;
  v_assigned_ids text[] := '{}'::text[];
  v_round integer;
  v_matches_in_round integer;
  v_m_idx integer;
  -- Liga
  v_legs integer;
  v_allow_draws boolean;
  v_circle text[];
  v_circle_len integer;
  v_half integer;
  v_base_rounds integer;
  v_side_a text;
  v_side_b text;
  -- Suizo
  v_swiss_mode text;
  v_wins_adv integer;
  v_losses_elim integer;
  v_swiss_rounds integer;
  v_playoff_size integer;
  v_swiss_third boolean;
  v_single_null_count integer := 0;
  -- Ranking
  v_show_score_label boolean;
  v_score_label text;
  v_clean_standings jsonb := '[]'::jsonb;
  v_st_row jsonb;
  v_st_eid text;
  v_st_rank integer;
  v_st_score text;
  v_seen_st_ids text[] := '{}'::text[];
  v_tournament public.tournaments%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para crear un torneo.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_name := btrim(coalesce(p_name, ''));
  if char_length(v_name) = 0 then
    raise exception 'Escribí un nombre para el torneo.'
      using errcode = '22023';
  end if;
  if char_length(v_name) > 80 then
    raise exception 'El nombre del torneo no puede superar los 80 caracteres.'
      using errcode = '22023';
  end if;

  v_game_name := btrim(coalesce(p_game_name, ''));
  if char_length(v_game_name) = 0 then
    raise exception 'Escribí el nombre del juego.'
      using errcode = '22023';
  end if;
  if char_length(v_game_name) > 60 then
    raise exception 'El nombre del juego no puede superar los 60 caracteres.'
      using errcode = '22023';
  end if;

  v_game_key := translate(
    lower(regexp_replace(v_game_name, '\s+', ' ', 'g')),
    'áéíóúàèìòùäëïöüâêîôû',
    'aeiouaeiouaeiouaeiou'
  );

  if p_mode is null or p_mode not in ('bracket', 'league', 'swiss', 'ranking', 'quick') then
    raise exception 'Modo inválido.'
      using errcode = '22023';
  end if;

  if p_entry_type is null or p_entry_type not in ('solo', 'team') then
    raise exception 'Tipo inválido. Usá "solo" o "team".'
      using errcode = '22023';
  end if;

  if p_seeding is null or p_seeding not in ('random', 'manual') then
    raise exception 'Seeding inválido. Usá "random" o "manual".'
      using errcode = '22023';
  end if;

  v_bracket_style := coalesce(nullif(btrim(coalesce(p_bracket_style, '')), ''), 'single');
  if v_bracket_style not in ('single', 'double') then
    raise exception 'Formato de llave inválido. Usá "single" o "double".'
      using errcode = '22023';
  end if;

  v_note := nullif(btrim(coalesce(p_note, '')), '');
  if v_note is not null and char_length(v_note) > 200 then
    raise exception 'La nota no puede superar los 200 caracteres.'
      using errcode = '22023';
  end if;

  v_played_at := coalesce(p_played_at, current_date);

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = p_group_id
  ) then
    raise exception 'El evento seleccionado no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  if p_entrants is null or jsonb_typeof(p_entrants) <> 'array' then
    raise exception 'Faltan los participantes del torneo.'
      using errcode = '22023';
  end if;

  if jsonb_typeof(v_settings) <> 'object' then
    v_settings := '{}'::jsonb;
  end if;

  v_entrant_count := jsonb_array_length(p_entrants);

  -- Validar cantidad de participantes según modo
  if p_mode = 'quick' then
    if v_entrant_count < 1 or v_entrant_count > 32 then
      raise exception 'Un torneo rápido requiere entre 1 y 32 participantes.'
        using errcode = '22023';
    end if;
  elsif p_mode = 'ranking' then
    if v_entrant_count < 2 or v_entrant_count > 32 then
      raise exception 'Un ranking único requiere entre 2 y 32 participantes.'
        using errcode = '22023';
    end if;
  elsif p_mode = 'league' then
    if v_entrant_count < 3 or v_entrant_count > 16 then
      raise exception 'Una liga requiere entre 3 y 16 participantes.'
        using errcode = '22023';
    end if;
  elsif p_mode = 'swiss' then
    if v_entrant_count < 4 or v_entrant_count > 16 then
      raise exception 'Un torneo suizo requiere entre 4 y 16 participantes.'
        using errcode = '22023';
    end if;
  else
    -- bracket
    if v_bracket_style = 'double' then
      if v_entrant_count < 4 or v_entrant_count > 16 then
        raise exception 'Un torneo con doble eliminación requiere entre 4 y 16 participantes.'
          using errcode = '22023';
      end if;
    else
      if v_entrant_count < 2 or v_entrant_count > 16 then
        raise exception 'Un torneo con llave requiere entre 2 y 16 participantes.'
          using errcode = '22023';
      end if;
      if coalesce(p_has_third_place, false) and v_entrant_count < 4 then
        raise exception 'El partido por el 3° puesto requiere al menos 4 participantes.'
          using errcode = '22023';
      end if;
    end if;
  end if;

  -- Validar y reconstruir entrants en el servidor
  for v_entrant in
    select value from jsonb_array_elements(p_entrants)
  loop
    v_entrant_idx := v_entrant_idx + 1;
    v_team_member_ids := '{}'::uuid[];
    v_team_guest_keys := '{}'::text[];

    if jsonb_typeof(v_entrant) <> 'object' then
      raise exception 'Cada participante debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    v_entrant_id := nullif(btrim(coalesce(v_entrant ->> 'id', '')), '');
    if v_entrant_id is null or char_length(v_entrant_id) > 32 or v_entrant_id = any(v_seen_entrant_ids) then
      v_entrant_id := 'e' || v_entrant_idx;
      while v_entrant_id = any(v_seen_entrant_ids) loop
        v_entrant_id := v_entrant_id || '_x';
      end loop;
    end if;
    v_seen_entrant_ids := array_append(v_seen_entrant_ids, v_entrant_id);

    if (v_entrant ? 'label') and jsonb_typeof(v_entrant -> 'label') not in ('string', 'null') then
      raise exception 'El nombre del equipo debe ser texto o null.'
        using errcode = '22023';
    end if;
    v_entrant_label := nullif(btrim(coalesce(v_entrant ->> 'label', '')), '');
    if v_entrant_label is not null and char_length(v_entrant_label) > 40 then
      raise exception 'El nombre del equipo no puede superar los 40 caracteres.'
        using errcode = '22023';
    end if;

    v_players_raw := v_entrant -> 'players';
    if v_players_raw is null or jsonb_typeof(v_players_raw) <> 'array' then
      raise exception 'Cada participante o equipo debe tener al menos 1 jugador.'
        using errcode = '22023';
    end if;

    v_players_count := jsonb_array_length(v_players_raw);
    if v_players_count < 1 then
      raise exception 'Cada participante o equipo debe tener al menos 1 jugador.'
        using errcode = '22023';
    end if;

    if p_entry_type = 'solo' and v_players_count <> 1 then
      raise exception 'En modo individual cada participante debe tener 1 jugador.'
        using errcode = '22023';
    end if;

    v_players_clean := '[]'::jsonb;

    for v_player in
      select value from jsonb_array_elements(v_players_raw)
    loop
      if jsonb_typeof(v_player) <> 'object' then
        raise exception 'Cada jugador debe ser un objeto válido.'
          using errcode = '22023';
      end if;

      v_member_id_text := nullif(btrim(coalesce(v_player ->> 'member_id', '')), '');

      if v_member_id_text is not null then
        if v_member_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          raise exception 'member_id inválido en un jugador.'
            using errcode = '22023';
        end if;
        v_member_id := v_member_id_text::uuid;

        if p_entry_type = 'solo' then
          if v_member_id = any(v_seen_member_ids) then
            raise exception 'No podés repetir el mismo integrante en el mismo torneo.'
              using errcode = '22023';
          end if;
        else
          if v_member_id = any(v_team_member_ids) then
            raise exception 'No podés repetir el mismo integrante dentro del mismo equipo.'
              using errcode = '22023';
          end if;
        end if;

        select gm.display_name
        into v_member_name
        from public.group_members gm
        where gm.id = v_member_id
          and gm.group_id = p_group_id;

        if v_member_name is null then
          raise exception 'Todos los integrantes seleccionados deben pertenecer al grupo.'
            using errcode = '22023';
        end if;

        v_seen_member_ids := array_append(v_seen_member_ids, v_member_id);
        v_team_member_ids := array_append(v_team_member_ids, v_member_id);
        v_players_clean := v_players_clean || jsonb_build_array(
          jsonb_build_object(
            'member_id', v_member_id,
            'display_name', v_member_name
          )
        );
      else
        v_guest_name := btrim(coalesce(v_player ->> 'display_name', ''));
        if char_length(v_guest_name) = 0 then
          raise exception 'Cada invitado debe tener un nombre.'
            using errcode = '22023';
        end if;
        if char_length(v_guest_name) > 50 then
          raise exception 'El nombre de un invitado no puede superar los 50 caracteres.'
            using errcode = '22023';
        end if;

        v_guest_key := translate(
          lower(regexp_replace(v_guest_name, '\s+', ' ', 'g')),
          'áéíóúàèìòùäëïöüâêîôû',
          'aeiouaeiouaeiouaeiou'
        );

        if p_entry_type = 'solo' then
          if v_guest_key = any(v_seen_guest_keys) then
            raise exception 'No podés repetir el mismo invitado en el mismo torneo.'
              using errcode = '22023';
          end if;
        else
          if v_guest_key = any(v_team_guest_keys) then
            raise exception 'No podés repetir el mismo invitado dentro del mismo equipo.'
              using errcode = '22023';
          end if;
        end if;

        v_seen_guest_keys := array_append(v_seen_guest_keys, v_guest_key);
        v_team_guest_keys := array_append(v_team_guest_keys, v_guest_key);
        v_players_clean := v_players_clean || jsonb_build_array(
          jsonb_build_object(
            'member_id', null::uuid,
            'display_name', v_guest_name
          )
        );
      end if;
    end loop;

    v_clean_entrants := v_clean_entrants || jsonb_build_array(
      jsonb_build_object(
        'id', v_entrant_id,
        'label', case when p_entry_type = 'team' then v_entrant_label else null end,
        'players', v_players_clean
      )
    );
  end loop;

  select gm.id, gm.display_name
  into v_creator_member_id, v_creator_name
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  v_creator_name := coalesce(nullif(btrim(v_creator_name), ''), 'Integrante');

  -- ==========================================================================
  -- Caso A: modo 'quick' (Solo campeón histórico)
  -- ==========================================================================
  if p_mode = 'quick' then
    v_champion_id := nullif(btrim(coalesce(p_champion_entrant_id, '')), '');
    if v_champion_id is null or not (v_champion_id = any(v_seen_entrant_ids)) then
      raise exception 'Elegí quién salió campeón.'
        using errcode = '22023';
    end if;

    insert into public.tournaments (
      group_id, event_id, name, game_name, game_key,
      mode, entry_type, status, seeding,
      bracket_style, has_third_place, grand_final_reset,
      format_settings, current_stage, standings,
      bracket_size, total_rounds, entrants, champion_entrant_id,
      played_at, note, created_by_member_id, created_by_user_id, created_by_name
    )
    values (
      p_group_id, p_event_id, v_name, v_game_name, v_game_key,
      'quick', p_entry_type, 'completed', 'manual',
      'single', false, false,
      '{}'::jsonb, 'main', null,
      null, null, v_clean_entrants, v_champion_id,
      v_played_at, v_note, v_creator_member_id, v_uid, v_creator_name
    )
    returning * into v_tournament;

    return to_jsonb(v_tournament);
  end if;

  -- ==========================================================================
  -- Caso B: modo 'ranking' (One for all / Ranking único)
  -- ==========================================================================
  if p_mode = 'ranking' then
    v_show_score_label := coalesce((v_settings ->> 'show_score_label')::boolean, false);
    v_score_label := nullif(btrim(coalesce(v_settings ->> 'score_label', '')), '');
    if v_score_label is not null and char_length(v_score_label) > 24 then
      raise exception 'El título de la columna no puede superar los 24 caracteres.'
        using errcode = '22023';
    end if;

    v_clean_settings := jsonb_build_object(
      'show_score_label', v_show_score_label,
      'score_label', case when v_show_score_label then v_score_label else null end
    );

    if p_standings is null then
      for v_pair_idx in 1..v_entrant_count loop
        v_clean_standings := v_clean_standings || jsonb_build_array(
          jsonb_build_object(
            'entrant_id', v_seen_entrant_ids[v_pair_idx],
            'rank', v_pair_idx,
            'score_text', null
          )
        );
      end loop;
    else
      if jsonb_typeof(p_standings) <> 'array' or jsonb_array_length(p_standings) <> v_entrant_count then
        raise exception 'La clasificación inicial debe incluir a todos los participantes.'
          using errcode = '22023';
      end if;

      for v_st_row in
        select value from jsonb_array_elements(p_standings)
      loop
        if jsonb_typeof(v_st_row) <> 'object' then
          raise exception 'Cada fila de clasificación debe ser un objeto válido.'
            using errcode = '22023';
        end if;
        v_st_eid := nullif(btrim(coalesce(v_st_row ->> 'entrant_id', '')), '');
        if v_st_eid is null or not (v_st_eid = any(v_seen_entrant_ids)) or v_st_eid = any(v_seen_st_ids) then
          raise exception 'Cada participante debe aparecer una sola vez en la clasificación.'
            using errcode = '22023';
        end if;
        v_seen_st_ids := array_append(v_seen_st_ids, v_st_eid);

        v_st_rank := coalesce((v_st_row ->> 'rank')::integer, 0);
        if v_st_rank < 1 then
          raise exception 'Los puestos deben ser números mayores o iguales a 1.'
            using errcode = '22023';
        end if;

        v_st_score := nullif(btrim(coalesce(v_st_row ->> 'score_text', '')), '');
        if v_st_score is not null and char_length(v_st_score) > 24 then
          raise exception 'El puntaje/nota no puede superar los 24 caracteres.'
            using errcode = '22023';
        end if;

        v_clean_standings := v_clean_standings || jsonb_build_array(
          jsonb_build_object(
            'entrant_id', v_st_eid,
            'rank', v_st_rank,
            'score_text', v_st_score
          )
        );
      end loop;
    end if;

    insert into public.tournaments (
      group_id, event_id, name, game_name, game_key,
      mode, entry_type, status, seeding,
      bracket_style, has_third_place, grand_final_reset,
      format_settings, current_stage, standings,
      bracket_size, total_rounds, entrants, champion_entrant_id,
      played_at, note, created_by_member_id, created_by_user_id, created_by_name
    )
    values (
      p_group_id, p_event_id, v_name, v_game_name, v_game_key,
      'ranking', p_entry_type, 'active', 'manual',
      'single', false, false,
      v_clean_settings, 'main', v_clean_standings,
      null, null, v_clean_entrants, null,
      v_played_at, v_note, v_creator_member_id, v_uid, v_creator_name
    )
    returning * into v_tournament;

    return to_jsonb(v_tournament);
  end if;

  -- ==========================================================================
  -- Caso C: modo 'league' (Todos contra todos · método círculo Berger)
  -- ==========================================================================
  if p_mode = 'league' then
    v_legs := coalesce((v_settings ->> 'legs')::integer, 1);
    if v_legs not in (1, 2) then
      raise exception 'Cantidad de vueltas inválida. Usá 1 o 2.'
        using errcode = '22023';
    end if;
    v_allow_draws := coalesce((v_settings ->> 'allow_draws')::boolean, true);

    v_clean_settings := jsonb_build_object(
      'legs', v_legs,
      'allow_draws', v_allow_draws
    );

    if p_seeding = 'random' then
      select array_agg(eid order by random())
      into v_circle
      from unnest(v_seen_entrant_ids) as eid;
    else
      v_circle := v_seen_entrant_ids;
    end if;

    if (v_entrant_count % 2) = 1 then
      v_circle := array_append(v_circle, null::text);
    end if;

    v_circle_len := array_length(v_circle, 1);
    v_half := v_circle_len / 2;
    v_base_rounds := v_circle_len - 1;

    insert into public.tournaments (
      group_id, event_id, name, game_name, game_key,
      mode, entry_type, status, seeding,
      bracket_style, has_third_place, grand_final_reset,
      format_settings, current_stage, standings,
      bracket_size, total_rounds, entrants, champion_entrant_id,
      played_at, note, created_by_member_id, created_by_user_id, created_by_name
    )
    values (
      p_group_id, p_event_id, v_name, v_game_name, v_game_key,
      'league', p_entry_type, 'active', p_seeding,
      'single', false, false,
      v_clean_settings, 'main', null,
      null, null, v_clean_entrants, null,
      v_played_at, v_note, v_creator_member_id, v_uid, v_creator_name
    )
    returning * into v_tournament;

    for v_round in 1..v_base_rounds loop
      for v_m_idx in 0..(v_half - 1) loop
        if (v_round % 2) = 0 and v_m_idx = 0 then
          v_side_a := v_circle[v_circle_len];
          v_side_b := v_circle[1];
        else
          v_side_a := v_circle[v_m_idx + 1];
          v_side_b := v_circle[v_circle_len - v_m_idx];
        end if;

        insert into public.tournament_matches (
          tournament_id, group_id, bracket_side, round, match_index,
          entrant_a_id, entrant_b_id,
          slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, p_group_id, 'league', v_round, v_m_idx,
          v_side_a, v_side_b,
          (v_side_a is null), (v_side_b is null),
          null, (v_side_a is null or v_side_b is null), false,
          case when v_side_a is null or v_side_b is null then 'bye' else 'pending' end
        );

        if v_legs = 2 then
          insert into public.tournament_matches (
            tournament_id, group_id, bracket_side, round, match_index,
            entrant_a_id, entrant_b_id,
            slot_a_is_bye, slot_b_is_bye,
            winner_entrant_id, is_bye, is_draw, status
          )
          values (
            v_tournament.id, p_group_id, 'league', v_base_rounds + v_round, v_m_idx,
            v_side_b, v_side_a,
            (v_side_b is null), (v_side_a is null),
            null, (v_side_a is null or v_side_b is null), false,
            case when v_side_a is null or v_side_b is null then 'bye' else 'pending' end
          );
        end if;
      end loop;

      -- Rotar posiciones 2..v_circle_len manteniendo v_circle[1] fijo
      v_circle := array[v_circle[1], v_circle[v_circle_len]] || v_circle[2:(v_circle_len - 1)];
    end loop;

    return to_jsonb(v_tournament);
  end if;

  -- ==========================================================================
  -- Caso D: modo 'swiss' (Estilo Worlds o Rondas fijas; crea solo Ronda 1)
  -- ==========================================================================
  if p_mode = 'swiss' then
    v_swiss_mode := coalesce(nullif(btrim(coalesce(v_settings ->> 'swiss_mode', '')), ''), 'worlds');
    if v_swiss_mode not in ('worlds', 'fixed') then
      raise exception 'Modalidad suiza inválida. Usá "worlds" o "fixed".'
        using errcode = '22023';
    end if;

    v_playoff_size := coalesce((v_settings ->> 'playoff_size')::integer, 0);
    if v_playoff_size not in (0, 2, 4, 8) then
      raise exception 'Tamaño de playoffs inválido.'
        using errcode = '22023';
    end if;
    if v_playoff_size > v_entrant_count then
      raise exception 'El tamaño de playoffs no puede superar la cantidad de participantes.'
        using errcode = '22023';
    end if;

    v_swiss_third := coalesce((v_settings ->> 'has_third_place')::boolean, false) and v_playoff_size >= 4;

    if v_swiss_mode = 'worlds' then
      v_wins_adv := coalesce(
        (v_settings ->> 'wins_to_advance')::integer,
        case when v_entrant_count >= 12 then 3 else 2 end
      );
      v_losses_elim := coalesce(
        (v_settings ->> 'losses_to_eliminate')::integer,
        case when v_entrant_count >= 12 then 3 else 2 end
      );
      if v_wins_adv < 2 or v_wins_adv > 4 then
        raise exception 'Las victorias para clasificar deben estar entre 2 y 4.'
          using errcode = '22023';
      end if;
      if v_losses_elim < 2 or v_losses_elim > 4 then
        raise exception 'Las derrotas para eliminar deben estar entre 2 y 4.'
          using errcode = '22023';
      end if;
      v_allow_draws := coalesce((v_settings ->> 'allow_draws')::boolean, false);

      v_clean_settings := jsonb_build_object(
        'swiss_mode', 'worlds',
        'wins_to_advance', v_wins_adv,
        'losses_to_eliminate', v_losses_elim,
        'allow_draws', v_allow_draws,
        'playoff_size', v_playoff_size,
        'has_third_place', v_swiss_third
      );
    else
      v_swiss_rounds := coalesce(
        (v_settings ->> 'total_rounds')::integer,
        greatest(2, ceil(log(2, v_entrant_count))::integer)
      );
      if v_swiss_rounds < 2 or v_swiss_rounds > 10 or v_swiss_rounds > (v_entrant_count - 1) then
        raise exception 'La cantidad de rondas debe estar entre 2 y %.', least(10, v_entrant_count - 1)
          using errcode = '22023';
      end if;
      v_allow_draws := coalesce((v_settings ->> 'allow_draws')::boolean, true);

      v_clean_settings := jsonb_build_object(
        'swiss_mode', 'fixed',
        'total_rounds', v_swiss_rounds,
        'allow_draws', v_allow_draws,
        'playoff_size', v_playoff_size,
        'has_third_place', v_swiss_third
      );
    end if;

    v_r1_count := ceil(v_entrant_count / 2.0)::integer;
    v_r1_a := array_fill(null::text, array[v_r1_count]);
    v_r1_b := array_fill(null::text, array[v_r1_count]);

    if p_seeding = 'manual' then
      if p_round1_pairs is null
         or jsonb_typeof(p_round1_pairs) <> 'array'
         or jsonb_array_length(p_round1_pairs) <> v_r1_count then
        raise exception 'Faltan definir los % cruces de Ronda 1.', v_r1_count
          using errcode = '22023';
      end if;

      v_pair_idx := 0;
      v_single_null_count := 0;
      for v_pair in
        select value from jsonb_array_elements(p_round1_pairs)
      loop
        v_pair_idx := v_pair_idx + 1;
        if jsonb_typeof(v_pair) <> 'object' then
          raise exception 'Cada cruce de Ronda 1 debe ser un objeto válido.'
            using errcode = '22023';
        end if;

        v_pair_a := nullif(btrim(coalesce(v_pair ->> 'a', '')), '');
        v_pair_b := nullif(btrim(coalesce(v_pair ->> 'b', '')), '');

        if v_pair_a is null and v_pair_b is null then
          raise exception 'Un cruce no puede quedar sin participantes de los dos lados.'
            using errcode = '22023';
        end if;

        if v_pair_a is null or v_pair_b is null then
          v_single_null_count := v_single_null_count + 1;
        end if;

        if v_pair_a is not null then
          if not (v_pair_a = any(v_seen_entrant_ids)) then
            raise exception 'Hay un participante inválido en los cruces de Ronda 1.'
              using errcode = '22023';
          end if;
          if v_pair_a = any(v_assigned_ids) then
            raise exception 'No podés ubicar dos veces al mismo participante en Ronda 1.'
              using errcode = '22023';
          end if;
          v_assigned_ids := array_append(v_assigned_ids, v_pair_a);
        end if;

        if v_pair_b is not null then
          if not (v_pair_b = any(v_seen_entrant_ids)) then
            raise exception 'Hay un participante inválido en los cruces de Ronda 1.'
              using errcode = '22023';
          end if;
          if v_pair_b = any(v_assigned_ids) then
            raise exception 'No podés ubicar dos veces al mismo participante en Ronda 1.'
              using errcode = '22023';
          end if;
          v_assigned_ids := array_append(v_assigned_ids, v_pair_b);
        end if;

        v_r1_a[v_pair_idx] := v_pair_a;
        v_r1_b[v_pair_idx] := v_pair_b;
      end loop;

      if coalesce(array_length(v_assigned_ids, 1), 0) <> v_entrant_count then
        raise exception 'Todos los participantes deben estar ubicados una vez en Ronda 1.'
          using errcode = '22023';
      end if;

      if ((v_entrant_count % 2) = 0 and v_single_null_count > 0)
         or ((v_entrant_count % 2) = 1 and v_single_null_count <> 1) then
        raise exception 'Revisá los cruces de Ronda 1.'
          using errcode = '22023';
      end if;
    else
      select array_agg(eid order by random())
      into v_shuffled_ids
      from unnest(v_seen_entrant_ids) as eid;

      v_cursor := 1;
      for v_pair_idx in 1..v_r1_count loop
        v_r1_a[v_pair_idx] := v_shuffled_ids[v_cursor];
        if v_cursor + 1 <= v_entrant_count then
          v_r1_b[v_pair_idx] := v_shuffled_ids[v_cursor + 1];
        else
          v_r1_b[v_pair_idx] := null;
        end if;
        v_cursor := v_cursor + 2;
      end loop;
    end if;

    insert into public.tournaments (
      group_id, event_id, name, game_name, game_key,
      mode, entry_type, status, seeding,
      bracket_style, has_third_place, grand_final_reset,
      format_settings, current_stage, standings,
      bracket_size, total_rounds, entrants, champion_entrant_id,
      played_at, note, created_by_member_id, created_by_user_id, created_by_name
    )
    values (
      p_group_id, p_event_id, v_name, v_game_name, v_game_key,
      'swiss', p_entry_type, 'active', p_seeding,
      'single', false, false,
      v_clean_settings, 'swiss', null,
      null, null, v_clean_entrants, null,
      v_played_at, v_note, v_creator_member_id, v_uid, v_creator_name
    )
    returning * into v_tournament;

    for v_m_idx in 0..(v_r1_count - 1) loop
      v_pair_a := v_r1_a[v_m_idx + 1];
      v_pair_b := v_r1_b[v_m_idx + 1];

      if v_pair_a is null or v_pair_b is null then
        insert into public.tournament_matches (
          tournament_id, group_id, bracket_side, round, match_index,
          entrant_a_id, entrant_b_id,
          slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, p_group_id, 'swiss', 1, v_m_idx,
          v_pair_a, v_pair_b,
          (v_pair_a is null), (v_pair_b is null),
          coalesce(v_pair_a, v_pair_b), true, false, 'bye'
        );
      else
        insert into public.tournament_matches (
          tournament_id, group_id, bracket_side, round, match_index,
          entrant_a_id, entrant_b_id,
          slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, p_group_id, 'swiss', 1, v_m_idx,
          v_pair_a, v_pair_b,
          false, false,
          null, false, false, 'pending'
        );
      end if;
    end loop;

    return to_jsonb(v_tournament);
  end if;

  -- ==========================================================================
  -- Caso E: modo 'bracket' (Eliminación simple o doble)
  -- ==========================================================================
  if v_bracket_style = 'double' then
    v_has_third_place := false;
    v_grand_final_reset := coalesce(p_grand_final_reset, true);
  else
    v_has_third_place := coalesce(p_has_third_place, false);
    v_grand_final_reset := false;
  end if;

  if v_entrant_count <= 2 then
    v_bracket_size := 2;
    v_total_rounds := 1;
  elsif v_entrant_count <= 4 then
    v_bracket_size := 4;
    v_total_rounds := 2;
  elsif v_entrant_count <= 8 then
    v_bracket_size := 8;
    v_total_rounds := 3;
  else
    v_bracket_size := 16;
    v_total_rounds := 4;
  end if;

  v_r1_count := v_bracket_size / 2;
  v_r1_a := array_fill(null::text, array[v_r1_count]);
  v_r1_b := array_fill(null::text, array[v_r1_count]);

  if p_seeding = 'manual' then
    if p_round1_pairs is null
       or jsonb_typeof(p_round1_pairs) <> 'array'
       or jsonb_array_length(p_round1_pairs) <> v_r1_count then
      raise exception 'Faltan definir los % cruces de Ronda 1.', v_r1_count
        using errcode = '22023';
    end if;

    v_pair_idx := 0;
    for v_pair in
      select value from jsonb_array_elements(p_round1_pairs)
    loop
      v_pair_idx := v_pair_idx + 1;
      if jsonb_typeof(v_pair) <> 'object' then
        raise exception 'Cada cruce de Ronda 1 debe ser un objeto válido.'
          using errcode = '22023';
      end if;

      v_pair_a := nullif(btrim(coalesce(v_pair ->> 'a', '')), '');
      v_pair_b := nullif(btrim(coalesce(v_pair ->> 'b', '')), '');

      if v_pair_a is null and v_pair_b is null then
        raise exception 'Un cruce no puede quedar sin participantes de los dos lados.'
          using errcode = '22023';
      end if;

      if v_pair_a is not null then
        if not (v_pair_a = any(v_seen_entrant_ids)) then
          raise exception 'Hay un participante inválido en los cruces de Ronda 1.'
            using errcode = '22023';
        end if;
        if v_pair_a = any(v_assigned_ids) then
          raise exception 'No podés ubicar dos veces al mismo participante en Ronda 1.'
            using errcode = '22023';
        end if;
        v_assigned_ids := array_append(v_assigned_ids, v_pair_a);
      end if;

      if v_pair_b is not null then
        if not (v_pair_b = any(v_seen_entrant_ids)) then
          raise exception 'Hay un participante inválido en los cruces de Ronda 1.'
            using errcode = '22023';
        end if;
        if v_pair_b = any(v_assigned_ids) then
          raise exception 'No podés ubicar dos veces al mismo participante en Ronda 1.'
            using errcode = '22023';
        end if;
        v_assigned_ids := array_append(v_assigned_ids, v_pair_b);
      end if;

      v_r1_a[v_pair_idx] := v_pair_a;
      v_r1_b[v_pair_idx] := v_pair_b;
    end loop;

    if coalesce(array_length(v_assigned_ids, 1), 0) <> v_entrant_count then
      raise exception 'Todos los participantes deben estar ubicados una vez en Ronda 1.'
        using errcode = '22023';
    end if;
  else
    select array_agg(eid order by random())
    into v_shuffled_ids
    from unnest(v_seen_entrant_ids) as eid;

    v_bye_count := v_bracket_size - v_entrant_count;

    if v_r1_count = 1 then
      v_bye_order := array[1];
    elsif v_r1_count = 2 then
      v_bye_order := array[1, 2];
    elsif v_r1_count = 4 then
      v_bye_order := array[1, 4, 3, 2];
    else
      v_bye_order := array[1, 8, 5, 4, 3, 6, 7, 2];
    end if;

    if v_bye_count > 0 then
      v_bye_slots := v_bye_order[1:v_bye_count];
    else
      v_bye_slots := '{}'::integer[];
    end if;

    v_cursor := 1;
    for v_pair_idx in 1..v_r1_count loop
      if v_pair_idx = any(v_bye_slots) then
        v_r1_a[v_pair_idx] := v_shuffled_ids[v_cursor];
        v_r1_b[v_pair_idx] := null;
        v_cursor := v_cursor + 1;
      else
        v_r1_a[v_pair_idx] := v_shuffled_ids[v_cursor];
        v_r1_b[v_pair_idx] := v_shuffled_ids[v_cursor + 1];
        v_cursor := v_cursor + 2;
      end if;
    end loop;
  end if;

  insert into public.tournaments (
    group_id, event_id, name, game_name, game_key,
    mode, entry_type, status, seeding,
    bracket_style, has_third_place, grand_final_reset,
    format_settings, current_stage, standings,
    bracket_size, total_rounds, entrants, champion_entrant_id,
    played_at, note, created_by_member_id, created_by_user_id, created_by_name
  )
  values (
    p_group_id, p_event_id, v_name, v_game_name, v_game_key,
    'bracket', p_entry_type, 'active', p_seeding,
    v_bracket_style, v_has_third_place, v_grand_final_reset,
    '{}'::jsonb, 'main', null,
    v_bracket_size, v_total_rounds, v_clean_entrants, null,
    v_played_at, v_note, v_creator_member_id, v_uid, v_creator_name
  )
  returning * into v_tournament;

  for v_m_idx in 0..(v_r1_count - 1) loop
    v_pair_a := v_r1_a[v_m_idx + 1];
    v_pair_b := v_r1_b[v_m_idx + 1];

    insert into public.tournament_matches (
      tournament_id, group_id, bracket_side, round, match_index,
      entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
      is_bye, is_draw, status
    )
    values (
      v_tournament.id, p_group_id, 'winners', 1, v_m_idx,
      v_pair_a, v_pair_b, (v_pair_a is null), (v_pair_b is null),
      false, false, 'pending'
    );
  end loop;

  for v_round in 2..v_total_rounds loop
    v_matches_in_round := v_bracket_size / (2 ^ v_round)::integer;
    for v_m_idx in 0..(v_matches_in_round - 1) loop
      insert into public.tournament_matches (
        tournament_id, group_id, bracket_side, round, match_index, status
      )
      values (
        v_tournament.id, p_group_id, 'winners', v_round, v_m_idx, 'pending'
      );
    end loop;
  end loop;

  if v_bracket_style = 'single' and v_has_third_place and v_bracket_size >= 4 then
    insert into public.tournament_matches (
      tournament_id, group_id, bracket_side, round, match_index, status
    )
    values (
      v_tournament.id, p_group_id, 'third_place', 1, 0, 'pending'
    );
  end if;

  if v_bracket_style = 'double' then
    v_losers_rounds := 2 * (v_total_rounds - 1);

    for v_round in 1..v_losers_rounds loop
      if (v_round % 2) = 1 then
        v_matches_in_round := v_bracket_size / (2 ^ (1 + (v_round + 1) / 2))::integer;
      else
        v_matches_in_round := v_bracket_size / (2 ^ (1 + v_round / 2))::integer;
      end if;

      for v_m_idx in 0..(v_matches_in_round - 1) loop
        insert into public.tournament_matches (
          tournament_id, group_id, bracket_side, round, match_index, status
        )
        values (
          v_tournament.id, p_group_id, 'losers', v_round, v_m_idx, 'pending'
        );
      end loop;
    end loop;

    insert into public.tournament_matches (
      tournament_id, group_id, bracket_side, round, match_index, status
    )
    values (
      v_tournament.id, p_group_id, 'grand_final', 1, 0, 'pending'
    );
  end if;

  perform public._tm_propagate_initial_byes(
    v_tournament.id,
    v_bracket_style,
    v_has_third_place,
    v_bracket_size,
    v_total_rounds
  );

  return to_jsonb(v_tournament);
end;
$$;

revoke all on function public.create_tournament(
  uuid, text, text, text, text, jsonb, date, text, jsonb, text, text, uuid, text, boolean, boolean, jsonb, jsonb
) from public, anon;

grant execute on function public.create_tournament(
  uuid, text, text, text, text, jsonb, date, text, jsonb, text, text, uuid, text, boolean, boolean, jsonb, jsonb
) to authenticated;

-- ============================================================================
-- 4. RPC: report_tournament_match (agrega p_is_draw + soporte league / swiss)
-- ============================================================================

drop function if exists public.report_tournament_match(uuid, text, text, text);

create or replace function public.report_tournament_match(
  p_match_id uuid,
  p_winner_entrant_id text default null,
  p_score_a text default null,
  p_score_b text default null,
  p_is_draw boolean default false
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

  v_score_a := nullif(btrim(coalesce(p_score_a, '')), '');
  v_score_b := nullif(btrim(coalesce(p_score_b, '')), '');
  if v_score_a is not null and char_length(v_score_a) > 16 then
    raise exception 'El marcador no puede superar los 16 caracteres.'
      using errcode = '22023';
  end if;
  if v_score_b is not null and char_length(v_score_b) > 16 then
    raise exception 'El marcador no puede superar los 16 caracteres.'
      using errcode = '22023';
  end if;

  v_winner_id := nullif(btrim(coalesce(p_winner_entrant_id, '')), '');

  -- Candado de torneo finalizado
  if v_tournament.status = 'completed' then
    if not (
      v_match.bracket_side = 'third_place'
      and v_match.status = 'pending'
      and v_winner_id is not null
      and not v_is_draw
    ) then
      raise exception 'El torneo está finalizado. Reabrilo para editar resultados.'
        using errcode = '22023';
    end if;
  end if;

  -- ==========================================================================
  -- Caso 0: Cruces de Liga y Suizo
  -- ==========================================================================
  if v_match.bracket_side in ('league', 'swiss') then
    if v_match.bracket_side = 'swiss' then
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

    -- Deshacer resultado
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

    -- Empate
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
        status = 'completed',
        updated_at = now()
      where id = v_match.id
      returning * into v_updated;

      return to_jsonb(v_updated);
    end if;

    -- Victoria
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

  -- ==========================================================================
  -- Caso 1: Partido por el 3° puesto
  -- ==========================================================================
  if v_match.bracket_side = 'third_place' then
    if v_winner_id is null then
      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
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
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- ==========================================================================
  -- Caso 2: Gran Final (reset)
  -- ==========================================================================
  if v_match.bracket_side = 'grand_final_reset' then
    if v_winner_id is null then
      update public.tournaments
      set
        status = 'active',
        champion_entrant_id = null,
        updated_at = now()
      where id = v_tournament.id;

      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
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
      updated_at = now()
    where id = v_tournament.id;

    update public.tournament_matches
    set
      winner_entrant_id = v_winner_id,
      is_draw = false,
      score_a = v_score_a,
      score_b = v_score_b,
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- ==========================================================================
  -- Caso 3: Gran Final (doble eliminación)
  -- ==========================================================================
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
        updated_at = now()
      where id = v_tournament.id;

      update public.tournament_matches
      set
        winner_entrant_id = null,
        is_draw = false,
        score_a = null,
        score_b = null,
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
          updated_at = now()
        where id = v_tournament.id;
      else
        update public.tournaments
        set
          status = 'completed',
          champion_entrant_id = v_winner_id,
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
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- ==========================================================================
  -- Caso 4: Cruces de Winners y Losers (eliminación simple, doble o playoffs)
  -- ==========================================================================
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
    status = 'completed',
    updated_at = now()
  where id = v_match.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.report_tournament_match(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.report_tournament_match(uuid, text, text, text, boolean) to authenticated;

-- ============================================================================
-- 5. RPC: generate_next_swiss_round (solo creador)
-- ============================================================================

create or replace function public.generate_next_swiss_round(
  p_tournament_id uuid,
  p_pairs jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tournament public.tournaments%rowtype;
  v_last_round integer;
  v_next_round integer;
  v_swiss_mode text;
  v_wins_adv integer;
  v_losses_elim integer;
  v_total_swiss_rounds integer;
  v_ent jsonb;
  v_eid text;
  v_wins integer;
  v_losses integer;
  v_eligible_ids text[] := '{}'::text[];
  v_eligible_count integer;
  v_expected_pairs integer;
  v_pair jsonb;
  v_pair_a text;
  v_pair_b text;
  v_pair_idx integer := 0;
  v_single_null_count integer := 0;
  v_assigned_ids text[] := '{}'::text[];
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para generar una ronda.'
      using errcode = '42501';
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
    raise exception 'Solo quien creó el torneo puede generar rondas.'
      using errcode = '42501';
  end if;

  if v_tournament.mode <> 'swiss' or v_tournament.current_stage <> 'swiss' or v_tournament.status <> 'active' then
    raise exception 'Este torneo no está en fase suiza activa.'
      using errcode = '22023';
  end if;

  select coalesce(max(round), 0)
  into v_last_round
  from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side = 'swiss';

  if exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'swiss'
      and round = v_last_round
      and status = 'pending'
  ) then
    raise exception 'Completá todos los cruces de la ronda % antes de avanzar.', v_last_round
      using errcode = '22023';
  end if;

  v_swiss_mode := coalesce(v_tournament.format_settings ->> 'swiss_mode', 'worlds');
  v_wins_adv := coalesce((v_tournament.format_settings ->> 'wins_to_advance')::integer, 2);
  v_losses_elim := coalesce((v_tournament.format_settings ->> 'losses_to_eliminate')::integer, 2);
  v_total_swiss_rounds := coalesce((v_tournament.format_settings ->> 'total_rounds')::integer, 3);

  if v_swiss_mode = 'fixed' and v_last_round >= v_total_swiss_rounds then
    raise exception 'Ya se jugaron todas las rondas configuradas.'
      using errcode = '22023';
  end if;

  -- Determinar elegibles según récord real en DB
  for v_ent in
    select value from jsonb_array_elements(v_tournament.entrants)
  loop
    v_eid := v_ent ->> 'id';
    if v_swiss_mode = 'fixed' then
      v_eligible_ids := array_append(v_eligible_ids, v_eid);
    else
      select
        count(*) filter (
          where (status = 'completed' and not is_draw and winner_entrant_id = v_eid)
             or (status = 'bye' and winner_entrant_id = v_eid)
        ),
        count(*) filter (
          where status = 'completed'
            and not is_draw
            and winner_entrant_id is not null
            and winner_entrant_id <> v_eid
            and (entrant_a_id = v_eid or entrant_b_id = v_eid)
        )
      into v_wins, v_losses
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and bracket_side = 'swiss'
        and round <= v_last_round;

      if v_wins < v_wins_adv and v_losses < v_losses_elim then
        v_eligible_ids := array_append(v_eligible_ids, v_eid);
      end if;
    end if;
  end loop;

  v_eligible_count := coalesce(array_length(v_eligible_ids, 1), 0);
  if v_eligible_count < 2 then
    raise exception 'No quedan suficientes participantes activos para una nueva ronda.'
      using errcode = '22023';
  end if;

  v_expected_pairs := ceil(v_eligible_count / 2.0)::integer;
  if p_pairs is null
     or jsonb_typeof(p_pairs) <> 'array'
     or jsonb_array_length(p_pairs) <> v_expected_pairs then
    raise exception 'Faltan definir los % cruces de la siguiente ronda.', v_expected_pairs
      using errcode = '22023';
  end if;

  for v_pair in
    select value from jsonb_array_elements(p_pairs)
  loop
    if jsonb_typeof(v_pair) <> 'object' then
      raise exception 'Cada cruce debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    v_pair_a := nullif(btrim(coalesce(v_pair ->> 'a', '')), '');
    v_pair_b := nullif(btrim(coalesce(v_pair ->> 'b', '')), '');

    if v_pair_a is null and v_pair_b is null then
      raise exception 'Un cruce no puede quedar sin participantes de los dos lados.'
        using errcode = '22023';
    end if;

    if v_pair_a is null or v_pair_b is null then
      v_single_null_count := v_single_null_count + 1;
    end if;

    if v_pair_a is not null then
      if not (v_pair_a = any(v_eligible_ids)) then
        raise exception 'Hay un participante que ya no está en juego en los cruces.'
          using errcode = '22023';
      end if;
      if v_pair_a = any(v_assigned_ids) then
        raise exception 'No podés repetir un participante en la misma ronda.'
          using errcode = '22023';
      end if;
      v_assigned_ids := array_append(v_assigned_ids, v_pair_a);
    end if;

    if v_pair_b is not null then
      if not (v_pair_b = any(v_eligible_ids)) then
        raise exception 'Hay un participante que ya no está en juego en los cruces.'
          using errcode = '22023';
      end if;
      if v_pair_b = any(v_assigned_ids) then
        raise exception 'No podés repetir un participante en la misma ronda.'
          using errcode = '22023';
      end if;
      v_assigned_ids := array_append(v_assigned_ids, v_pair_b);
    end if;
  end loop;

  if coalesce(array_length(v_assigned_ids, 1), 0) <> v_eligible_count then
    raise exception 'Todos los participantes activos deben aparecer una sola vez en la ronda.'
      using errcode = '22023';
  end if;

  if ((v_eligible_count % 2) = 0 and v_single_null_count > 0)
     or ((v_eligible_count % 2) = 1 and v_single_null_count <> 1) then
    raise exception 'Solo puede haber un pase libre cuando la cantidad de activos es impar.'
      using errcode = '22023';
  end if;

  v_next_round := v_last_round + 1;
  v_pair_idx := 0;

  for v_pair in
    select value from jsonb_array_elements(p_pairs)
  loop
    v_pair_a := nullif(btrim(coalesce(v_pair ->> 'a', '')), '');
    v_pair_b := nullif(btrim(coalesce(v_pair ->> 'b', '')), '');

    if v_pair_a is null or v_pair_b is null then
      insert into public.tournament_matches (
        tournament_id, group_id, bracket_side, round, match_index,
        entrant_a_id, entrant_b_id,
        slot_a_is_bye, slot_b_is_bye,
        winner_entrant_id, is_bye, is_draw, status
      )
      values (
        v_tournament.id, v_tournament.group_id, 'swiss', v_next_round, v_pair_idx,
        v_pair_a, v_pair_b,
        (v_pair_a is null), (v_pair_b is null),
        coalesce(v_pair_a, v_pair_b), true, false, 'bye'
      );
    else
      insert into public.tournament_matches (
        tournament_id, group_id, bracket_side, round, match_index,
        entrant_a_id, entrant_b_id,
        slot_a_is_bye, slot_b_is_bye,
        winner_entrant_id, is_bye, is_draw, status
      )
      values (
        v_tournament.id, v_tournament.group_id, 'swiss', v_next_round, v_pair_idx,
        v_pair_a, v_pair_b,
        false, false,
        null, false, false, 'pending'
      );
    end if;

    v_pair_idx := v_pair_idx + 1;
  end loop;

  update public.tournaments
  set updated_at = now()
  where id = v_tournament.id;

  return jsonb_build_object(
    'round', v_next_round,
    'matches_created', v_pair_idx
  );
end;
$$;

revoke all on function public.generate_next_swiss_round(uuid, jsonb) from public, anon;
grant execute on function public.generate_next_swiss_round(uuid, jsonb) to authenticated;

-- ============================================================================
-- 6. RPC: delete_latest_swiss_round (solo creador)
-- ============================================================================

create or replace function public.delete_latest_swiss_round(
  p_tournament_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tournament public.tournaments%rowtype;
  v_last_round integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para deshacer una ronda.'
      using errcode = '42501';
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
    raise exception 'Solo quien creó el torneo puede deshacer rondas.'
      using errcode = '42501';
  end if;

  if v_tournament.mode <> 'swiss' or v_tournament.current_stage <> 'swiss' or v_tournament.status <> 'active' then
    raise exception 'Este torneo no está en fase suiza activa.'
      using errcode = '22023';
  end if;

  select coalesce(max(round), 0)
  into v_last_round
  from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side = 'swiss';

  if v_last_round < 2 then
    raise exception 'No se puede deshacer la Ronda 1.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'swiss'
      and round = v_last_round
      and not is_bye
      and status = 'completed'
  ) then
    raise exception 'Primero deshacé los resultados cargados en la ronda %.', v_last_round
      using errcode = '22023';
  end if;

  delete from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side = 'swiss'
    and round = v_last_round;

  update public.tournaments
  set updated_at = now()
  where id = v_tournament.id;

  return true;
end;
$$;

revoke all on function public.delete_latest_swiss_round(uuid) from public, anon;
grant execute on function public.delete_latest_swiss_round(uuid) to authenticated;

-- ============================================================================
-- 7. RPC: start_swiss_playoffs (solo creador)
-- ============================================================================

create or replace function public.start_swiss_playoffs(
  p_tournament_id uuid,
  p_playoff_size integer,
  p_round1_pairs jsonb,
  p_has_third_place boolean default false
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
  v_valid_ids text[] := '{}'::text[];
  v_ent jsonb;
  v_expected_pairs integer;
  v_total_rounds integer;
  v_pair jsonb;
  v_pair_a text;
  v_pair_b text;
  v_assigned_ids text[] := '{}'::text[];
  v_has_third boolean;
  v_m_idx integer := 0;
  v_round integer;
  v_matches_in_round integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para iniciar playoffs.'
      using errcode = '42501';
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
    raise exception 'Solo quien creó el torneo puede armar playoffs.'
      using errcode = '42501';
  end if;

  if v_tournament.mode <> 'swiss' or v_tournament.current_stage <> 'swiss' or v_tournament.status <> 'active' then
    raise exception 'Este torneo no está listo para iniciar playoffs.'
      using errcode = '22023';
  end if;

  if p_playoff_size is null or p_playoff_size not in (2, 4, 8) then
    raise exception 'El tamaño de playoffs debe ser 2, 4 u 8.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'swiss'
      and status = 'pending'
  ) then
    raise exception 'Completá todos los cruces pendientes de la fase suiza.'
      using errcode = '22023';
  end if;

  for v_ent in
    select value from jsonb_array_elements(v_tournament.entrants)
  loop
    v_valid_ids := array_append(v_valid_ids, v_ent ->> 'id');
  end loop;

  v_expected_pairs := p_playoff_size / 2;
  if p_round1_pairs is null
     or jsonb_typeof(p_round1_pairs) <> 'array'
     or jsonb_array_length(p_round1_pairs) <> v_expected_pairs then
    raise exception 'Faltan definir los % cruces de playoffs.', v_expected_pairs
      using errcode = '22023';
  end if;

  for v_pair in
    select value from jsonb_array_elements(p_round1_pairs)
  loop
    if jsonb_typeof(v_pair) <> 'object' then
      raise exception 'Cada cruce de playoffs debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    v_pair_a := nullif(btrim(coalesce(v_pair ->> 'a', '')), '');
    v_pair_b := nullif(btrim(coalesce(v_pair ->> 'b', '')), '');

    if v_pair_a is null or v_pair_b is null then
      raise exception 'Todos los lugares de playoffs deben tener participante.'
        using errcode = '22023';
    end if;

    if not (v_pair_a = any(v_valid_ids)) or not (v_pair_b = any(v_valid_ids)) then
      raise exception 'Hay un participante inválido en los cruces de playoffs.'
        using errcode = '22023';
    end if;

    if v_pair_a = v_pair_b or v_pair_a = any(v_assigned_ids) or v_pair_b = any(v_assigned_ids) then
      raise exception 'No podés repetir participantes en playoffs.'
        using errcode = '22023';
    end if;

    v_assigned_ids := array_append(v_assigned_ids, v_pair_a);
    v_assigned_ids := array_append(v_assigned_ids, v_pair_b);
  end loop;

  v_total_rounds := case p_playoff_size when 2 then 1 when 4 then 2 else 3 end;
  v_has_third := coalesce(p_has_third_place, false) and p_playoff_size >= 4;

  update public.tournaments
  set
    current_stage = 'playoffs',
    bracket_size = p_playoff_size,
    total_rounds = v_total_rounds,
    bracket_style = 'single',
    has_third_place = v_has_third,
    grand_final_reset = false,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  v_m_idx := 0;
  for v_pair in
    select value from jsonb_array_elements(p_round1_pairs)
  loop
    insert into public.tournament_matches (
      tournament_id, group_id, bracket_side, round, match_index,
      entrant_a_id, entrant_b_id, status
    )
    values (
      v_tournament.id, v_tournament.group_id, 'winners', 1, v_m_idx,
      nullif(btrim(v_pair ->> 'a'), ''),
      nullif(btrim(v_pair ->> 'b'), ''),
      'pending'
    );
    v_m_idx := v_m_idx + 1;
  end loop;

  for v_round in 2..v_total_rounds loop
    v_matches_in_round := p_playoff_size / (2 ^ v_round)::integer;
    for v_m_idx in 0..(v_matches_in_round - 1) loop
      insert into public.tournament_matches (
        tournament_id, group_id, bracket_side, round, match_index, status
      )
      values (
        v_tournament.id, v_tournament.group_id, 'winners', v_round, v_m_idx, 'pending'
      );
    end loop;
  end loop;

  if v_has_third then
    insert into public.tournament_matches (
      tournament_id, group_id, bracket_side, round, match_index, status
    )
    values (
      v_tournament.id, v_tournament.group_id, 'third_place', 1, 0, 'pending'
    );
  end if;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.start_swiss_playoffs(uuid, integer, jsonb, boolean) from public, anon;
grant execute on function public.start_swiss_playoffs(uuid, integer, jsonb, boolean) to authenticated;

-- ============================================================================
-- 8. RPC: undo_swiss_playoffs (solo creador)
-- ============================================================================

create or replace function public.undo_swiss_playoffs(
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
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para cancelar playoffs.'
      using errcode = '42501';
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
    raise exception 'Solo quien creó el torneo puede cancelar los playoffs.'
      using errcode = '42501';
  end if;

  if v_tournament.mode <> 'swiss' or v_tournament.current_stage <> 'playoffs' or v_tournament.status <> 'active' then
    raise exception 'Este torneo no tiene playoffs activos para cancelar.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side in ('winners', 'third_place')
      and status = 'completed'
  ) then
    raise exception 'Primero deshacé los resultados cargados en playoffs.'
      using errcode = '22023';
  end if;

  delete from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side in ('winners', 'third_place');

  update public.tournaments
  set
    current_stage = 'swiss',
    bracket_size = null,
    total_rounds = null,
    has_third_place = false,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.undo_swiss_playoffs(uuid) from public, anon;
grant execute on function public.undo_swiss_playoffs(uuid) to authenticated;

-- ============================================================================
-- 9. RPC: save_ranking_standings (solo creador)
-- ============================================================================

create or replace function public.save_ranking_standings(
  p_tournament_id uuid,
  p_standings jsonb,
  p_finalize boolean default false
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
  v_valid_ids text[] := '{}'::text[];
  v_seen_ids text[] := '{}'::text[];
  v_ent jsonb;
  v_row jsonb;
  v_eid text;
  v_rank integer;
  v_score text;
  v_clean jsonb := '[]'::jsonb;
  v_first_count integer := 0;
  v_champ_id text := null;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para guardar el ranking.'
      using errcode = '42501';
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
    raise exception 'Solo quien creó el torneo puede editar la clasificación.'
      using errcode = '42501';
  end if;

  if v_tournament.mode <> 'ranking' or v_tournament.status <> 'active' then
    raise exception 'Este torneo no admite edición de clasificación en su estado actual.'
      using errcode = '22023';
  end if;

  for v_ent in
    select value from jsonb_array_elements(v_tournament.entrants)
  loop
    v_valid_ids := array_append(v_valid_ids, v_ent ->> 'id');
  end loop;

  if p_standings is null
     or jsonb_typeof(p_standings) <> 'array'
     or jsonb_array_length(p_standings) <> coalesce(array_length(v_valid_ids, 1), 0) then
    raise exception 'La clasificación debe incluir a todos los participantes.'
      using errcode = '22023';
  end if;

  for v_row in
    select value from jsonb_array_elements(p_standings)
  loop
    if jsonb_typeof(v_row) <> 'object' then
      raise exception 'Cada fila debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    v_eid := nullif(btrim(coalesce(v_row ->> 'entrant_id', '')), '');
    if v_eid is null or not (v_eid = any(v_valid_ids)) or v_eid = any(v_seen_ids) then
      raise exception 'Cada participante debe aparecer una sola vez.'
        using errcode = '22023';
    end if;
    v_seen_ids := array_append(v_seen_ids, v_eid);

    v_rank := coalesce((v_row ->> 'rank')::integer, 0);
    if v_rank < 1 then
      raise exception 'Cada puesto debe ser mayor o igual a 1.'
        using errcode = '22023';
    end if;

    if v_rank = 1 then
      v_first_count := v_first_count + 1;
      v_champ_id := v_eid;
    end if;

    v_score := nullif(btrim(coalesce(v_row ->> 'score_text', '')), '');
    if v_score is not null and char_length(v_score) > 24 then
      raise exception 'El puntaje/nota no puede superar los 24 caracteres.'
        using errcode = '22023';
    end if;

    v_clean := v_clean || jsonb_build_array(
      jsonb_build_object(
        'entrant_id', v_eid,
        'rank', v_rank,
        'score_text', v_score
      )
    );
  end loop;

  if coalesce(p_finalize, false) then
    if v_first_count <> 1 or v_champ_id is null then
      raise exception 'Definí un único 1° puesto (sin empate) antes de finalizar.'
        using errcode = '22023';
    end if;

    update public.tournaments
    set
      standings = v_clean,
      status = 'completed',
      champion_entrant_id = v_champ_id,
      updated_at = now()
    where id = v_tournament.id
    returning * into v_updated;
  else
    update public.tournaments
    set
      standings = v_clean,
      updated_at = now()
    where id = v_tournament.id
    returning * into v_updated;
  end if;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.save_ranking_standings(uuid, jsonb, boolean) from public, anon;
grant execute on function public.save_ranking_standings(uuid, jsonb, boolean) to authenticated;

-- ============================================================================
-- 10. RPC: complete_tournament_with_champion (Liga / Suizo sin playoffs)
-- ============================================================================

create or replace function public.complete_tournament_with_champion(
  p_tournament_id uuid,
  p_champion_entrant_id text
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
  v_champ_id text;
  v_ent jsonb;
  v_found_entrant boolean := false;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para finalizar el torneo.'
      using errcode = '42501';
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
    raise exception 'Solo quien creó el torneo puede finalizarlo.'
      using errcode = '42501';
  end if;

  if v_tournament.status <> 'active'
     or v_tournament.mode not in ('league', 'swiss')
     or v_tournament.current_stage not in ('main', 'swiss') then
    raise exception 'Este torneo no se puede finalizar desde este estado.'
      using errcode = '22023';
  end if;

  v_champ_id := nullif(btrim(coalesce(p_champion_entrant_id, '')), '');
  for v_ent in
    select value from jsonb_array_elements(v_tournament.entrants)
  loop
    if (v_ent ->> 'id') = v_champ_id then
      v_found_entrant := true;
    end if;
  end loop;

  if not v_found_entrant then
    raise exception 'Elegí un campeón válido del torneo.'
      using errcode = '22023';
  end if;

  if v_tournament.mode = 'league' then
    if exists (
      select 1
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and bracket_side = 'league'
        and not is_bye
        and status = 'pending'
    ) then
      raise exception 'Todavía quedan partidos pendientes en la liga.'
        using errcode = '22023';
    end if;
  else
    if exists (
      select 1
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and bracket_side = 'swiss'
        and status = 'pending'
    ) then
      raise exception 'Todavía quedan cruces pendientes en la fase suiza.'
        using errcode = '22023';
    end if;
  end if;

  update public.tournaments
  set
    status = 'completed',
    champion_entrant_id = v_champ_id,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.complete_tournament_with_champion(uuid, text) from public, anon;
grant execute on function public.complete_tournament_with_champion(uuid, text) to authenticated;

-- ============================================================================
-- 11. RPC: reopen_tournament (soporta bracket, playoffs suizos, league, swiss, ranking)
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
     or (v_tournament.mode = 'swiss' and v_tournament.current_stage = 'playoffs') then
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
        updated_at = now()
      where id = v_deciding_match_id;
    end if;
  end if;

  update public.tournaments
  set
    status = 'active',
    champion_entrant_id = null,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.reopen_tournament(uuid) from public, anon;
grant execute on function public.reopen_tournament(uuid) to authenticated;

commit;
