-- ============================================================================
-- SUM · Migración 016: Mundial (Grupos + Playoffs) y Auto-ranking
--       - Nuevo modo 'groups_knockout' (4..32 participantes, 1/2/4/8 grupos +
--         Playoffs Simple o Doble eliminación)
--       - Columna public.tournament_matches.group_index (0..7)
--       - Índice único tournament_matches_unique_slot con coalesce(group_index, -1)
--       - Auto-ranking en 'ranking': format_settings.ranking_sort ('desc' | 'asc')
--       - Nuevas RPCs: start_group_playoffs, undo_group_playoffs,
--         update_group_assignments
--       - Actualización de create_tournament, report_tournament_match,
--         reopen_tournament, save_ranking_standings, update_tournament_bracket y
--         swap_pending_round1_slots
--       - Sin tablas nuevas; 100% compatible con torneos existentes.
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
  check (mode in ('bracket', 'league', 'swiss', 'groups_knockout', 'ranking', 'quick'));

alter table public.tournaments
  add column if not exists format_settings jsonb not null default '{}'::jsonb;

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
      and pg_get_constraintdef(c.oid) ilike '%current_stage%'
  loop
    execute format(
      'alter table public.tournaments drop constraint if exists %I',
      v_con.conname
    );
  end loop;
end;
$$;

alter table public.tournaments
  add constraint tournaments_current_stage_check
  check (current_stage in ('main', 'groups', 'swiss', 'playoffs'));

-- ============================================================================
-- 2. Cambios incrementales en public.tournament_matches
-- ============================================================================

alter table public.tournament_matches
  add column if not exists group_index integer null;

alter table public.tournament_matches
  drop constraint if exists tournament_matches_group_index_check;

alter table public.tournament_matches
  add constraint tournament_matches_group_index_check
  check (group_index is null or (group_index >= 0 and group_index <= 7));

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
      'swiss',
      'group'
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

-- Reemplazar unique anterior (tournament_id, bracket_side, round, match_index)
-- por índice único expresivo incluyendo coalesce(group_index, -1)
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
      and c.contype = 'u'
  loop
    execute format(
      'alter table public.tournament_matches drop constraint if exists %I',
      v_con.conname
    );
  end loop;
end;
$$;

drop index if exists public.tournament_matches_unique_slot;

create unique index if not exists tournament_matches_unique_slot
  on public.tournament_matches (
    tournament_id,
    bracket_side,
    coalesce(group_index, -1),
    round,
    match_index
  );

-- ============================================================================
-- 3. Helpers internos para fase de grupos (sin permiso directo para clientes)
-- ============================================================================

create or replace function public._tm_validate_group_assignments(
  p_valid_entrant_ids text[],
  p_group_count integer,
  p_qualifiers_per_group integer,
  p_legs integer,
  p_group_assignments jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_elem jsonb;
  v_ids_json jsonb;
  v_eid_text text;
  v_assigned text[] := '{}'::text[];
  v_group_ids text[];
  v_group_len integer;
  v_min_group_size integer := greatest(2, p_qualifiers_per_group);
  v_base_rounds integer;
  v_clean_groups jsonb := '[]'::jsonb;
  v_g_idx integer := 0;
begin
  if p_group_assignments is null
     or jsonb_typeof(p_group_assignments) <> 'array'
     or jsonb_array_length(p_group_assignments) <> p_group_count then
    raise exception 'Faltan asignar los % grupos.', p_group_count
      using errcode = '22023';
  end if;

  for v_group_elem in
    select value from jsonb_array_elements(p_group_assignments)
  loop
    if jsonb_typeof(v_group_elem) = 'array' then
      v_ids_json := v_group_elem;
    elsif jsonb_typeof(v_group_elem) = 'object'
          and jsonb_typeof(v_group_elem -> 'entrant_ids') = 'array' then
      v_ids_json := v_group_elem -> 'entrant_ids';
    else
      raise exception 'Formato inválido en la asignación de grupos.'
        using errcode = '22023';
    end if;

    v_group_ids := '{}'::text[];

    for v_eid_text in
      select value #>> '{}' from jsonb_array_elements(v_ids_json)
    loop
      v_eid_text := nullif(btrim(coalesce(v_eid_text, '')), '');
      if v_eid_text is null or not (v_eid_text = any(p_valid_entrant_ids)) then
        raise exception 'Hay un participante inválido en la asignación de grupos.'
          using errcode = '22023';
      end if;
      if v_eid_text = any(v_assigned) then
        raise exception 'No podés asignar dos veces al mismo participante.'
          using errcode = '22023';
      end if;
      v_assigned := array_append(v_assigned, v_eid_text);
      v_group_ids := array_append(v_group_ids, v_eid_text);
    end loop;

    v_group_len := coalesce(array_length(v_group_ids, 1), 0);
    if v_group_len < v_min_group_size then
      raise exception 'Cada grupo debe tener al menos % participantes.', v_min_group_size
        using errcode = '22023';
    end if;

    v_base_rounds := case when (v_group_len % 2) = 1 then v_group_len else v_group_len - 1 end;
    if v_base_rounds * p_legs > 40 then
      raise exception 'Un grupo supera el máximo de 40 fechas. Usá solo ida o más grupos.'
        using errcode = '22023';
    end if;

    v_clean_groups := v_clean_groups || jsonb_build_array(to_jsonb(v_group_ids));
    v_g_idx := v_g_idx + 1;
  end loop;

  if coalesce(array_length(v_assigned, 1), 0) <> coalesce(array_length(p_valid_entrant_ids, 1), 0) then
    raise exception 'Todos los participantes deben estar ubicados en algún grupo.'
      using errcode = '22023';
  end if;

  return v_clean_groups;
end;
$$;

revoke all on function public._tm_validate_group_assignments(text[], integer, integer, integer, jsonb) from public, anon, authenticated;

create or replace function public._tm_generate_group_matches(
  p_tournament_id uuid,
  p_group_id uuid,
  p_groups jsonb,
  p_legs integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_count integer := jsonb_array_length(p_groups);
  v_g_idx integer;
  v_circle text[];
  v_circle_len integer;
  v_half integer;
  v_base_rounds integer;
  v_round integer;
  v_m_idx integer;
  v_side_a text;
  v_side_b text;
begin
  for v_g_idx in 0..(v_group_count - 1) loop
    select coalesce(array_agg(elem #>> '{}'), '{}'::text[])
    into v_circle
    from jsonb_array_elements(p_groups -> v_g_idx) as elem;

    if (coalesce(array_length(v_circle, 1), 0) % 2) = 1 then
      v_circle := array_append(v_circle, null::text);
    end if;

    v_circle_len := coalesce(array_length(v_circle, 1), 0);
    if v_circle_len < 2 then
      continue;
    end if;

    v_half := v_circle_len / 2;
    v_base_rounds := v_circle_len - 1;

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
          tournament_id, group_id, bracket_side, group_index, round, match_index,
          entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          p_tournament_id, p_group_id, 'group', v_g_idx, v_round, v_m_idx,
          v_side_a, v_side_b, (v_side_a is null), (v_side_b is null),
          null, (v_side_a is null or v_side_b is null), false,
          case when v_side_a is null or v_side_b is null then 'bye' else 'pending' end
        );

        if p_legs = 2 then
          insert into public.tournament_matches (
            tournament_id, group_id, bracket_side, group_index, round, match_index,
            entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
            winner_entrant_id, is_bye, is_draw, status
          )
          values (
            p_tournament_id, p_group_id, 'group', v_g_idx, v_base_rounds + v_round, v_m_idx,
            v_side_b, v_side_a, (v_side_b is null), (v_side_a is null),
            null, (v_side_a is null or v_side_b is null), false,
            case when v_side_a is null or v_side_b is null then 'bye' else 'pending' end
          );
        end if;
      end loop;

      v_circle := array[v_circle[1], v_circle[v_circle_len]] || v_circle[2:(v_circle_len - 1)];
    end loop;
  end loop;
end;
$$;

revoke all on function public._tm_generate_group_matches(uuid, uuid, jsonb, integer) from public, anon, authenticated;

-- ============================================================================
-- 4. RPC: create_tournament (reemplaza firma de 17 params por 18 sumando
--    p_group_assignments; soporta ranking_sort y mode = 'groups_knockout')
-- ============================================================================

drop function if exists public.create_tournament(
  uuid, text, text, text, text, jsonb, date, text, jsonb, text, text, uuid, text, boolean, boolean, jsonb, jsonb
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
  p_standings jsonb default null,
  p_group_assignments jsonb default null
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
  v_default_best_of integer;
  v_entrant_count integer;
  v_clean_entrants jsonb;
  v_seen_entrant_ids text[] := '{}'::text[];
  v_ent jsonb;
  v_champion_id text;
  v_bracket_size integer := null;
  v_total_rounds integer := null;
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
  -- Mundial (groups_knockout)
  v_group_count integer;
  v_qualifiers_per_group integer;
  v_gk_playoff_style text;
  v_gk_third boolean;
  v_gk_reset boolean;
  v_groups_jsonb jsonb;
  v_bucket_ids text[];
  v_g_idx integer;
  v_i integer;
  -- Ranking
  v_show_score_label boolean;
  v_score_label text;
  v_ranking_sort text;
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

  if p_mode is null or p_mode not in ('bracket', 'league', 'swiss', 'groups_knockout', 'ranking', 'quick') then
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

  if jsonb_typeof(v_settings) <> 'object' then
    v_settings := '{}'::jsonb;
  end if;

  v_default_best_of := coalesce((v_settings ->> 'default_best_of')::integer, 1);
  if v_default_best_of not in (1, 3, 5) then
    raise exception 'Serie por defecto inválida. Usá 1, 3 o 5.'
      using errcode = '22023';
  end if;

  if p_entrants is null or jsonb_typeof(p_entrants) <> 'array' then
    raise exception 'Faltan los participantes del torneo.'
      using errcode = '22023';
  end if;

  v_entrant_count := jsonb_array_length(p_entrants);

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
  elsif p_mode = 'groups_knockout' then
    if v_entrant_count < 4 or v_entrant_count > 32 then
      raise exception 'Un Mundial requiere entre 4 y 32 participantes.'
        using errcode = '22023';
    end if;
  else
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

  v_clean_entrants := public._tm_validate_and_clean_entrants(
    p_group_id,
    p_entry_type,
    p_entrants,
    false
  );

  for v_ent in
    select value from jsonb_array_elements(v_clean_entrants)
  loop
    v_seen_entrant_ids := array_append(v_seen_entrant_ids, v_ent ->> 'id');
  end loop;

  select gm.id, gm.display_name
  into v_creator_member_id, v_creator_name
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  v_creator_name := coalesce(nullif(btrim(v_creator_name), ''), 'Integrante');

  -- Caso A: quick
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

  -- Caso B: ranking
  if p_mode = 'ranking' then
    v_show_score_label := coalesce((v_settings ->> 'show_score_label')::boolean, true);
    v_score_label := nullif(btrim(coalesce(v_settings ->> 'score_label', '')), '');
    if v_score_label is not null and char_length(v_score_label) > 24 then
      raise exception 'El título de la columna no puede superar los 24 caracteres.'
        using errcode = '22023';
    end if;

    v_ranking_sort := coalesce(nullif(btrim(coalesce(v_settings ->> 'ranking_sort', '')), ''), 'desc');
    if v_ranking_sort not in ('desc', 'asc') then
      raise exception 'Orden de ranking inválido. Usá "desc" o "asc".'
        using errcode = '22023';
    end if;

    v_clean_settings := jsonb_build_object(
      'show_score_label', v_show_score_label,
      'score_label', case when v_show_score_label then v_score_label else null end,
      'ranking_sort', v_ranking_sort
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

  -- Caso C: league
  if p_mode = 'league' then
    v_legs := coalesce((v_settings ->> 'legs')::integer, 1);
    if v_legs not in (1, 2) then
      raise exception 'Cantidad de vueltas inválida. Usá 1 o 2.'
        using errcode = '22023';
    end if;
    v_allow_draws := coalesce((v_settings ->> 'allow_draws')::boolean, true);

    v_clean_settings := jsonb_build_object(
      'legs', v_legs,
      'allow_draws', v_allow_draws,
      'default_best_of', v_default_best_of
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
          entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, p_group_id, 'league', v_round, v_m_idx,
          v_side_a, v_side_b, (v_side_a is null), (v_side_b is null),
          null, (v_side_a is null or v_side_b is null), false,
          case when v_side_a is null or v_side_b is null then 'bye' else 'pending' end
        );

        if v_legs = 2 then
          insert into public.tournament_matches (
            tournament_id, group_id, bracket_side, round, match_index,
            entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
            winner_entrant_id, is_bye, is_draw, status
          )
          values (
            v_tournament.id, p_group_id, 'league', v_base_rounds + v_round, v_m_idx,
            v_side_b, v_side_a, (v_side_b is null), (v_side_a is null),
            null, (v_side_a is null or v_side_b is null), false,
            case when v_side_a is null or v_side_b is null then 'bye' else 'pending' end
          );
        end if;
      end loop;

      v_circle := array[v_circle[1], v_circle[v_circle_len]] || v_circle[2:(v_circle_len - 1)];
    end loop;

    return to_jsonb(v_tournament);
  end if;

  -- Caso D: swiss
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
        'has_third_place', v_swiss_third,
        'default_best_of', v_default_best_of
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
        'has_third_place', v_swiss_third,
        'default_best_of', v_default_best_of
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
          entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, p_group_id, 'swiss', 1, v_m_idx,
          v_pair_a, v_pair_b, (v_pair_a is null), (v_pair_b is null),
          coalesce(v_pair_a, v_pair_b), true, false, 'bye'
        );
      else
        insert into public.tournament_matches (
          tournament_id, group_id, bracket_side, round, match_index,
          entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, p_group_id, 'swiss', 1, v_m_idx,
          v_pair_a, v_pair_b, false, false,
          null, false, false, 'pending'
        );
      end if;
    end loop;

    return to_jsonb(v_tournament);
  end if;

  -- Caso E: groups_knockout (Mundial: Grupos + Playoffs)
  if p_mode = 'groups_knockout' then
    v_group_count := coalesce((v_settings ->> 'group_count')::integer, 2);
    if v_group_count not in (1, 2, 4, 8) then
      raise exception 'Cantidad de grupos inválida. Usá 1, 2, 4 u 8.'
        using errcode = '22023';
    end if;

    if floor(v_entrant_count::numeric / v_group_count) < 2 then
      raise exception 'Se necesitan al menos 2 participantes por grupo.'
        using errcode = '22023';
    end if;

    v_qualifiers_per_group := coalesce((v_settings ->> 'qualifiers_per_group')::integer, 2);
    if v_qualifiers_per_group < 1
       or v_qualifiers_per_group > floor(v_entrant_count::numeric / v_group_count) then
      raise exception 'La cantidad de clasificados por grupo no es válida.'
        using errcode = '22023';
    end if;

    v_playoff_size := v_group_count * v_qualifiers_per_group;
    if v_playoff_size not in (2, 4, 8, 16) then
      raise exception 'El total de clasificados a playoffs debe ser 2, 4, 8 o 16.'
        using errcode = '22023';
    end if;

    v_legs := coalesce((v_settings ->> 'legs')::integer, 1);
    if v_legs not in (1, 2) then
      raise exception 'Cantidad de vueltas inválida. Usá 1 o 2.'
        using errcode = '22023';
    end if;

    v_allow_draws := coalesce((v_settings ->> 'allow_draws')::boolean, true);

    v_gk_playoff_style := coalesce(
      nullif(btrim(coalesce(v_settings ->> 'playoff_bracket_style', '')), ''),
      'single'
    );
    if v_gk_playoff_style not in ('single', 'double') then
      raise exception 'Formato de playoffs inválido.'
        using errcode = '22023';
    end if;
    if v_gk_playoff_style = 'double' and v_playoff_size < 4 then
      raise exception 'La doble eliminación en playoffs requiere al menos 4 clasificados.'
        using errcode = '22023';
    end if;

    if v_gk_playoff_style = 'double' then
      v_gk_third := false;
      v_gk_reset := coalesce((v_settings ->> 'grand_final_reset')::boolean, true);
    else
      v_gk_third := coalesce((v_settings ->> 'has_third_place')::boolean, false) and v_playoff_size >= 4;
      v_gk_reset := false;
    end if;

    if p_seeding = 'manual' then
      v_groups_jsonb := public._tm_validate_group_assignments(
        v_seen_entrant_ids,
        v_group_count,
        v_qualifiers_per_group,
        v_legs,
        p_group_assignments
      );
    else
      select array_agg(eid order by random())
      into v_shuffled_ids
      from unnest(v_seen_entrant_ids) as eid;

      v_groups_jsonb := '[]'::jsonb;
      for v_g_idx in 0..(v_group_count - 1) loop
        v_bucket_ids := '{}'::text[];
        for v_i in 1..v_entrant_count loop
          if ((v_i - 1) % v_group_count) = v_g_idx then
            v_bucket_ids := array_append(v_bucket_ids, v_shuffled_ids[v_i]);
          end if;
        end loop;

        v_base_rounds := case
          when (array_length(v_bucket_ids, 1) % 2) = 1 then array_length(v_bucket_ids, 1)
          else array_length(v_bucket_ids, 1) - 1
        end;
        if v_base_rounds * v_legs > 40 then
          raise exception 'Un grupo supera el máximo de 40 fechas. Usá solo ida o más grupos.'
            using errcode = '22023';
        end if;

        v_groups_jsonb := v_groups_jsonb || jsonb_build_array(to_jsonb(v_bucket_ids));
      end loop;
    end if;

    v_clean_settings := jsonb_build_object(
      'group_count', v_group_count,
      'qualifiers_per_group', v_qualifiers_per_group,
      'playoff_size', v_playoff_size,
      'legs', v_legs,
      'allow_draws', v_allow_draws,
      'playoff_bracket_style', v_gk_playoff_style,
      'has_third_place', v_gk_third,
      'grand_final_reset', v_gk_reset,
      'default_best_of', v_default_best_of,
      'groups', v_groups_jsonb
    );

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
      'groups_knockout', p_entry_type, 'active', p_seeding,
      v_gk_playoff_style, v_gk_third, v_gk_reset,
      v_clean_settings, 'groups', null,
      null, null, v_clean_entrants, null,
      v_played_at, v_note, v_creator_member_id, v_uid, v_creator_name
    )
    returning * into v_tournament;

    perform public._tm_generate_group_matches(
      v_tournament.id,
      p_group_id,
      v_groups_jsonb,
      v_legs
    );

    return to_jsonb(v_tournament);
  end if;

  -- Caso F: bracket (eliminación simple o doble)
  if v_bracket_style = 'double' then
    v_has_third_place := false;
    v_grand_final_reset := coalesce(p_grand_final_reset, true);
  else
    v_has_third_place := coalesce(p_has_third_place, false);
    v_grand_final_reset := false;
  end if;

  v_clean_settings := jsonb_build_object('default_best_of', v_default_best_of);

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
    v_clean_settings, 'main', null,
    v_bracket_size, v_total_rounds, v_clean_entrants, null,
    v_played_at, v_note, v_creator_member_id, v_uid, v_creator_name
  )
  returning * into v_tournament;

  perform public._tm_generate_bracket_matches(
    v_tournament.id,
    p_group_id,
    v_bracket_style,
    v_has_third_place,
    v_bracket_size,
    v_total_rounds,
    v_r1_a,
    v_r1_b
  );

  return to_jsonb(v_tournament);
end;
$$;

revoke all on function public.create_tournament(
  uuid, text, text, text, text, jsonb, date, text, jsonb, text, text, uuid, text, boolean, boolean, jsonb, jsonb, jsonb
) from public, anon;

grant execute on function public.create_tournament(
  uuid, text, text, text, text, jsonb, date, text, jsonb, text, text, uuid, text, boolean, boolean, jsonb, jsonb, jsonb
) to authenticated;

-- ============================================================================
-- 5. RPC: report_tournament_match (soporta bracket_side = 'group')
-- ============================================================================

create or replace function public.report_tournament_match(
  p_match_id uuid,
  p_winner_entrant_id text default null,
  p_score_a text default null,
  p_score_b text default null,
  p_is_draw boolean default false,
  p_best_of integer default null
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

  -- Normalización de marcadores: al guardar resultado/empate, vacío -> '0'
  if v_winner_id is not null or v_is_draw then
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
      and v_winner_id is not null
      and not v_is_draw
    ) then
      raise exception 'El torneo está finalizado. Reabrilo para editar resultados.'
        using errcode = '22023';
    end if;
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
      best_of = v_next_best_of,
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
        best_of = v_next_best_of,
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
      best_of = v_next_best_of,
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
      best_of = v_next_best_of,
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
    best_of = v_next_best_of,
    status = 'completed',
    updated_at = now()
  where id = v_match.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.report_tournament_match(uuid, text, text, text, boolean, integer) from public, anon;
grant execute on function public.report_tournament_match(uuid, text, text, text, boolean, integer) to authenticated;

-- ============================================================================
-- 6. RPC: reopen_tournament (soporta groups_knockout + playoffs)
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

-- ============================================================================
-- 7. RPC: save_ranking_standings (soporta guardar ranking_sort opcional)
-- ============================================================================

drop function if exists public.save_ranking_standings(uuid, jsonb, boolean);

create or replace function public.save_ranking_standings(
  p_tournament_id uuid,
  p_standings jsonb,
  p_finalize boolean default false,
  p_ranking_sort text default null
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
  v_settings jsonb;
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

  v_settings := coalesce(v_tournament.format_settings, '{}'::jsonb);
  if p_ranking_sort is not null then
    if p_ranking_sort not in ('desc', 'asc') then
      raise exception 'Orden de ranking inválido. Usá "desc" o "asc".'
        using errcode = '22023';
    end if;
    v_settings := jsonb_set(v_settings, '{ranking_sort}', to_jsonb(p_ranking_sort), true);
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
      format_settings = v_settings,
      status = 'completed',
      champion_entrant_id = v_champ_id,
      updated_at = now()
    where id = v_tournament.id
    returning * into v_updated;
  else
    update public.tournaments
    set
      standings = v_clean,
      format_settings = v_settings,
      updated_at = now()
    where id = v_tournament.id
    returning * into v_updated;
  end if;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.save_ranking_standings(uuid, jsonb, boolean, text) from public, anon;
grant execute on function public.save_ranking_standings(uuid, jsonb, boolean, text) to authenticated;

-- ============================================================================
-- 8. Nuevas RPCs de Mundial: start_group_playoffs, undo_group_playoffs,
--    update_group_assignments
-- ============================================================================

create or replace function public.start_group_playoffs(
  p_tournament_id uuid,
  p_playoff_size integer,
  p_round1_pairs jsonb,
  p_bracket_style text default 'single',
  p_has_third_place boolean default false,
  p_grand_final_reset boolean default true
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
  v_style text := coalesce(nullif(btrim(coalesce(p_bracket_style, '')), ''), 'single');
  v_expected_pairs integer;
  v_total_rounds integer;
  v_has_third boolean;
  v_reset boolean;
  v_r1_a text[];
  v_r1_b text[];
  v_pair jsonb;
  v_pair_a text;
  v_pair_b text;
  v_pair_idx integer := 0;
  v_assigned_ids text[] := '{}'::text[];
  v_settings jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para armar playoffs.'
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

  if v_tournament.mode <> 'groups_knockout'
     or v_tournament.current_stage <> 'groups'
     or v_tournament.status <> 'active' then
    raise exception 'Este torneo no está listo para iniciar playoffs.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'group'
      and not is_bye
      and status = 'pending'
  ) then
    raise exception 'Completá todos los partidos de la fase de grupos antes de iniciar playoffs.'
      using errcode = '22023';
  end if;

  if p_playoff_size is null or p_playoff_size not in (2, 4, 8, 16) then
    raise exception 'El tamaño de playoffs debe ser 2, 4, 8 o 16.'
      using errcode = '22023';
  end if;

  if v_style not in ('single', 'double') then
    raise exception 'Formato de playoffs inválido.'
      using errcode = '22023';
  end if;

  if v_style = 'double' and p_playoff_size < 4 then
    raise exception 'La doble eliminación requiere al menos 4 clasificados.'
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

  v_r1_a := array_fill(null::text, array[v_expected_pairs]);
  v_r1_b := array_fill(null::text, array[v_expected_pairs]);

  for v_pair in
    select value from jsonb_array_elements(p_round1_pairs)
  loop
    v_pair_idx := v_pair_idx + 1;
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
    v_r1_a[v_pair_idx] := v_pair_a;
    v_r1_b[v_pair_idx] := v_pair_b;
  end loop;

  v_total_rounds := case p_playoff_size
    when 2 then 1
    when 4 then 2
    when 8 then 3
    else 4
  end;

  if v_style = 'double' then
    v_has_third := false;
    v_reset := coalesce(p_grand_final_reset, true);
  else
    v_has_third := coalesce(p_has_third_place, false) and p_playoff_size >= 4;
    v_reset := false;
  end if;

  v_settings := coalesce(v_tournament.format_settings, '{}'::jsonb)
    || jsonb_build_object(
      'playoff_size', p_playoff_size,
      'playoff_bracket_style', v_style,
      'has_third_place', v_has_third,
      'grand_final_reset', v_reset
    );

  update public.tournaments
  set
    current_stage = 'playoffs',
    bracket_size = p_playoff_size,
    total_rounds = v_total_rounds,
    bracket_style = v_style,
    has_third_place = v_has_third,
    grand_final_reset = v_reset,
    format_settings = v_settings,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  perform public._tm_generate_bracket_matches(
    v_tournament.id,
    v_tournament.group_id,
    v_style,
    v_has_third,
    p_playoff_size,
    v_total_rounds,
    v_r1_a,
    v_r1_b
  );

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.start_group_playoffs(uuid, integer, jsonb, text, boolean, boolean) from public, anon;
grant execute on function public.start_group_playoffs(uuid, integer, jsonb, text, boolean, boolean) to authenticated;

create or replace function public.undo_group_playoffs(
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

  if v_tournament.mode <> 'groups_knockout'
     or v_tournament.current_stage <> 'playoffs'
     or v_tournament.status <> 'active' then
    raise exception 'Este torneo no tiene playoffs activos para cancelar.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side in ('winners', 'losers', 'grand_final', 'grand_final_reset', 'third_place')
      and status = 'completed'
  ) then
    raise exception 'Primero deshacé los resultados cargados en playoffs.'
      using errcode = '22023';
  end if;

  delete from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side in ('winners', 'losers', 'grand_final', 'grand_final_reset', 'third_place');

  update public.tournaments
  set
    current_stage = 'groups',
    bracket_size = null,
    total_rounds = null,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.undo_group_playoffs(uuid) from public, anon;
grant execute on function public.undo_group_playoffs(uuid) to authenticated;

create or replace function public.update_group_assignments(
  p_tournament_id uuid,
  p_group_assignments jsonb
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
  v_group_count integer;
  v_qualifiers integer;
  v_legs integer;
  v_clean_groups jsonb;
  v_settings jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para editar grupos.'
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
    raise exception 'Solo quien creó el torneo puede editar los grupos.'
      using errcode = '42501';
  end if;

  if v_tournament.mode <> 'groups_knockout'
     or v_tournament.current_stage <> 'groups'
     or v_tournament.status <> 'active' then
    raise exception 'Este torneo no admite editar grupos en su estado actual.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'group'
      and status = 'completed'
  ) then
    raise exception 'Ya hay resultados cargados en grupos. Deshacelos primero para reorganizar las zonas.'
      using errcode = '22023';
  end if;

  for v_ent in
    select value from jsonb_array_elements(v_tournament.entrants)
  loop
    v_valid_ids := array_append(v_valid_ids, v_ent ->> 'id');
  end loop;

  v_group_count := coalesce((v_tournament.format_settings ->> 'group_count')::integer, 2);
  v_qualifiers := coalesce((v_tournament.format_settings ->> 'qualifiers_per_group')::integer, 2);
  v_legs := coalesce((v_tournament.format_settings ->> 'legs')::integer, 1);

  v_clean_groups := public._tm_validate_group_assignments(
    v_valid_ids,
    v_group_count,
    v_qualifiers,
    v_legs,
    p_group_assignments
  );

  delete from public.tournament_matches
  where tournament_id = v_tournament.id
    and bracket_side = 'group';

  v_settings := jsonb_set(
    coalesce(v_tournament.format_settings, '{}'::jsonb),
    '{groups}',
    v_clean_groups,
    true
  );

  update public.tournaments
  set
    seeding = 'manual',
    format_settings = v_settings,
    updated_at = now()
  where id = v_tournament.id
  returning * into v_updated;

  perform public._tm_generate_group_matches(
    v_tournament.id,
    v_tournament.group_id,
    v_clean_groups,
    v_legs
  );

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.update_group_assignments(uuid, jsonb) from public, anon;
grant execute on function public.update_group_assignments(uuid, jsonb) to authenticated;

-- ============================================================================
-- 9. Actualizar update_tournament_bracket y swap_pending_round1_slots para
--    soportar también groups_knockout en current_stage = 'playoffs'
-- ============================================================================

create or replace function public.update_tournament_bracket(
  p_tournament_id uuid,
  p_round1_pairs jsonb default null,
  p_entrants jsonb default null,
  p_seeding text default 'manual',
  p_bracket_style text default null,
  p_has_third_place boolean default null,
  p_grand_final_reset boolean default null,
  p_default_best_of integer default null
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
  v_seeding text := coalesce(nullif(btrim(coalesce(p_seeding, '')), ''), 'manual');
  v_clean_entrants jsonb;
  v_entrant_ids text[] := '{}'::text[];
  v_ent jsonb;
  v_entrant_count integer;
  v_bracket_style text;
  v_has_third_place boolean;
  v_grand_final_reset boolean;
  v_format_settings jsonb;
  v_bracket_size integer;
  v_total_rounds integer;
  v_r1_count integer;
  v_bye_count integer;
  v_bye_order integer[];
  v_bye_slots integer[];
  v_shuffled_ids text[];
  v_r1_a text[];
  v_r1_b text[];
  v_cursor integer;
  v_pair jsonb;
  v_pair_a text;
  v_pair_b text;
  v_pair_idx integer;
  v_assigned_ids text[] := '{}'::text[];
  v_single_null_count integer := 0;
  v_max_swiss_round integer;
  v_m_idx integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para editar la llave.'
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
    raise exception 'Solo quien creó el torneo puede editar la llave.'
      using errcode = '42501';
  end if;

  if v_tournament.status <> 'active' then
    raise exception 'El torneo está finalizado. Reabrilo para editar la llave.'
      using errcode = '22023';
  end if;

  if v_seeding not in ('random', 'manual') then
    raise exception 'Seeding inválido.'
      using errcode = '22023';
  end if;

  v_format_settings := coalesce(v_tournament.format_settings, '{}'::jsonb);
  if p_default_best_of is not null then
    if p_default_best_of not in (1, 3, 5) then
      raise exception 'Serie por defecto inválida. Usá 1, 3 o 5.'
        using errcode = '22023';
    end if;
    v_format_settings := jsonb_set(
      v_format_settings,
      '{default_best_of}',
      to_jsonb(p_default_best_of),
      true
    );
  end if;

  -- Caso 1: Eliminación (mode = 'bracket')
  if v_tournament.mode = 'bracket' then
    if exists (
      select 1
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and status = 'completed'
    ) then
      raise exception 'Ya hay resultados cargados. Deshacelos para rearmar toda la llave o intercambiá solo cruces pendientes.'
        using errcode = '22023';
    end if;

    if p_entrants is not null then
      v_clean_entrants := public._tm_validate_and_clean_entrants(
        v_tournament.group_id,
        v_tournament.entry_type,
        p_entrants,
        false
      );
    else
      v_clean_entrants := v_tournament.entrants;
    end if;

    v_entrant_count := jsonb_array_length(v_clean_entrants);
    for v_ent in
      select value from jsonb_array_elements(v_clean_entrants)
    loop
      v_entrant_ids := array_append(v_entrant_ids, v_ent ->> 'id');
    end loop;

    v_bracket_style := coalesce(nullif(btrim(coalesce(p_bracket_style, '')), ''), v_tournament.bracket_style);
    if v_bracket_style not in ('single', 'double') then
      raise exception 'Formato de llave inválido.'
        using errcode = '22023';
    end if;

    if v_bracket_style = 'double' then
      v_has_third_place := false;
      v_grand_final_reset := coalesce(p_grand_final_reset, v_tournament.grand_final_reset, true);
      if v_entrant_count < 4 or v_entrant_count > 16 then
        raise exception 'Un torneo con doble eliminación requiere entre 4 y 16 participantes.'
          using errcode = '22023';
      end if;
    else
      v_has_third_place := coalesce(p_has_third_place, v_tournament.has_third_place, false);
      v_grand_final_reset := false;
      if v_entrant_count < 2 or v_entrant_count > 16 then
        raise exception 'Un torneo con llave requiere entre 2 y 16 participantes.'
          using errcode = '22023';
      end if;
      if v_has_third_place and v_entrant_count < 4 then
        raise exception 'El partido por el 3° puesto requiere al menos 4 participantes.'
          using errcode = '22023';
      end if;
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

    if v_seeding = 'manual' then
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
        v_pair_a := nullif(btrim(coalesce(v_pair ->> 'a', '')), '');
        v_pair_b := nullif(btrim(coalesce(v_pair ->> 'b', '')), '');

        if v_pair_a is null and v_pair_b is null then
          raise exception 'Un cruce no puede quedar sin participantes de los dos lados.'
            using errcode = '22023';
        end if;

        if v_pair_a is not null then
          if not (v_pair_a = any(v_entrant_ids)) then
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
          if not (v_pair_b = any(v_entrant_ids)) then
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
      from unnest(v_entrant_ids) as eid;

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

    delete from public.tournament_matches
    where tournament_id = v_tournament.id;

    update public.tournaments
    set
      entrants = v_clean_entrants,
      seeding = v_seeding,
      bracket_style = v_bracket_style,
      has_third_place = v_has_third_place,
      grand_final_reset = v_grand_final_reset,
      format_settings = v_format_settings,
      bracket_size = v_bracket_size,
      total_rounds = v_total_rounds,
      updated_at = now()
    where id = v_tournament.id
    returning * into v_updated;

    perform public._tm_generate_bracket_matches(
      v_tournament.id,
      v_tournament.group_id,
      v_bracket_style,
      v_has_third_place,
      v_bracket_size,
      v_total_rounds,
      v_r1_a,
      v_r1_b
    );

    return to_jsonb(v_updated);
  end if;

  -- Caso 2: Suizo o Mundial en Playoffs (current_stage = 'playoffs')
  if v_tournament.mode in ('swiss', 'groups_knockout')
     and v_tournament.current_stage = 'playoffs' then
    if p_entrants is not null then
      raise exception 'No podés cambiar la lista completa de participantes durante los playoffs.'
        using errcode = '22023';
    end if;

    if exists (
      select 1
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and bracket_side in ('winners', 'losers', 'grand_final', 'grand_final_reset', 'third_place')
        and status = 'completed'
    ) then
      raise exception 'Ya hay resultados cargados. Deshacelos para rearmar toda la llave o intercambiá solo cruces pendientes.'
        using errcode = '22023';
    end if;

    v_bracket_size := coalesce(v_tournament.bracket_size, 4);
    v_total_rounds := coalesce(v_tournament.total_rounds, 2);

    if v_tournament.mode = 'groups_knockout' then
      v_bracket_style := coalesce(nullif(btrim(coalesce(p_bracket_style, '')), ''), v_tournament.bracket_style, 'single');
      if v_bracket_style not in ('single', 'double') then
        raise exception 'Formato de llave inválido.'
          using errcode = '22023';
      end if;
      if v_bracket_style = 'double' and v_bracket_size < 4 then
        raise exception 'La doble eliminación requiere al menos 4 clasificados.'
          using errcode = '22023';
      end if;
      if v_bracket_style = 'double' then
        v_has_third_place := false;
        v_grand_final_reset := coalesce(p_grand_final_reset, v_tournament.grand_final_reset, true);
      else
        v_has_third_place := coalesce(p_has_third_place, v_tournament.has_third_place, false) and v_bracket_size >= 4;
        v_grand_final_reset := false;
      end if;
      v_format_settings := v_format_settings || jsonb_build_object(
        'playoff_bracket_style', v_bracket_style,
        'has_third_place', v_has_third_place,
        'grand_final_reset', v_grand_final_reset
      );
    else
      v_bracket_style := 'single';
      v_has_third_place := coalesce(p_has_third_place, v_tournament.has_third_place, false) and v_bracket_size >= 4;
      v_grand_final_reset := false;
    end if;

    v_r1_count := v_bracket_size / 2;

    for v_ent in
      select value from jsonb_array_elements(v_tournament.entrants)
    loop
      v_entrant_ids := array_append(v_entrant_ids, v_ent ->> 'id');
    end loop;

    if p_round1_pairs is null
       or jsonb_typeof(p_round1_pairs) <> 'array'
       or jsonb_array_length(p_round1_pairs) <> v_r1_count then
      raise exception 'Faltan definir los % cruces de playoffs.', v_r1_count
        using errcode = '22023';
    end if;

    v_r1_a := array_fill(null::text, array[v_r1_count]);
    v_r1_b := array_fill(null::text, array[v_r1_count]);
    v_pair_idx := 0;

    for v_pair in
      select value from jsonb_array_elements(p_round1_pairs)
    loop
      v_pair_idx := v_pair_idx + 1;
      v_pair_a := nullif(btrim(coalesce(v_pair ->> 'a', '')), '');
      v_pair_b := nullif(btrim(coalesce(v_pair ->> 'b', '')), '');

      if v_pair_a is null or v_pair_b is null then
        raise exception 'Todos los lugares de playoffs deben tener participante.'
          using errcode = '22023';
      end if;

      if not (v_pair_a = any(v_entrant_ids)) or not (v_pair_b = any(v_entrant_ids)) then
        raise exception 'Hay un participante inválido en los cruces de playoffs.'
          using errcode = '22023';
      end if;

      if v_pair_a = v_pair_b or v_pair_a = any(v_assigned_ids) or v_pair_b = any(v_assigned_ids) then
        raise exception 'No podés repetir participantes en playoffs.'
          using errcode = '22023';
      end if;

      v_assigned_ids := array_append(v_assigned_ids, v_pair_a);
      v_assigned_ids := array_append(v_assigned_ids, v_pair_b);
      v_r1_a[v_pair_idx] := v_pair_a;
      v_r1_b[v_pair_idx] := v_pair_b;
    end loop;

    delete from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side in ('winners', 'losers', 'grand_final', 'grand_final_reset', 'third_place');

    update public.tournaments
    set
      bracket_style = v_bracket_style,
      has_third_place = v_has_third_place,
      grand_final_reset = v_grand_final_reset,
      format_settings = v_format_settings,
      updated_at = now()
    where id = v_tournament.id
    returning * into v_updated;

    perform public._tm_generate_bracket_matches(
      v_tournament.id,
      v_tournament.group_id,
      v_bracket_style,
      v_has_third_place,
      v_bracket_size,
      v_total_rounds,
      v_r1_a,
      v_r1_b
    );

    return to_jsonb(v_updated);
  end if;

  -- Caso 3: Suizo en Ronda 1 sin resultados
  if v_tournament.mode = 'swiss' and v_tournament.current_stage = 'swiss' then
    select coalesce(max(round), 0)
    into v_max_swiss_round
    from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'swiss';

    if v_max_swiss_round > 1 then
      raise exception 'Ya existen rondas posteriores en el suizo.'
        using errcode = '22023';
    end if;

    if exists (
      select 1
      from public.tournament_matches
      where tournament_id = v_tournament.id
        and bracket_side = 'swiss'
        and round = 1
        and status = 'completed'
    ) then
      raise exception 'Ya hay resultados cargados. Deshacelos para rearmar toda la llave o intercambiá solo cruces pendientes.'
        using errcode = '22023';
    end if;

    v_clean_entrants := v_tournament.entrants;
    v_entrant_count := jsonb_array_length(v_clean_entrants);
    for v_ent in
      select value from jsonb_array_elements(v_clean_entrants)
    loop
      v_entrant_ids := array_append(v_entrant_ids, v_ent ->> 'id');
    end loop;

    v_r1_count := ceil(v_entrant_count / 2.0)::integer;
    v_r1_a := array_fill(null::text, array[v_r1_count]);
    v_r1_b := array_fill(null::text, array[v_r1_count]);

    if v_seeding = 'manual' then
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
          if not (v_pair_a = any(v_entrant_ids)) or v_pair_a = any(v_assigned_ids) then
            raise exception 'Revisá los participantes de Ronda 1.'
              using errcode = '22023';
          end if;
          v_assigned_ids := array_append(v_assigned_ids, v_pair_a);
        end if;

        if v_pair_b is not null then
          if not (v_pair_b = any(v_entrant_ids)) or v_pair_b = any(v_assigned_ids) then
            raise exception 'Revisá los participantes de Ronda 1.'
              using errcode = '22023';
          end if;
          v_assigned_ids := array_append(v_assigned_ids, v_pair_b);
        end if;

        v_r1_a[v_pair_idx] := v_pair_a;
        v_r1_b[v_pair_idx] := v_pair_b;
      end loop;

      if coalesce(array_length(v_assigned_ids, 1), 0) <> v_entrant_count
         or ((v_entrant_count % 2) = 0 and v_single_null_count > 0)
         or ((v_entrant_count % 2) = 1 and v_single_null_count <> 1) then
        raise exception 'Todos los participantes deben estar ubicados una vez en Ronda 1.'
          using errcode = '22023';
      end if;
    else
      select array_agg(eid order by random())
      into v_shuffled_ids
      from unnest(v_entrant_ids) as eid;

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

    delete from public.tournament_matches
    where tournament_id = v_tournament.id
      and bracket_side = 'swiss'
      and round = 1;

    update public.tournaments
    set
      seeding = v_seeding,
      format_settings = v_format_settings,
      updated_at = now()
    where id = v_tournament.id
    returning * into v_updated;

    for v_m_idx in 0..(v_r1_count - 1) loop
      v_pair_a := v_r1_a[v_m_idx + 1];
      v_pair_b := v_r1_b[v_m_idx + 1];

      if v_pair_a is null or v_pair_b is null then
        insert into public.tournament_matches (
          tournament_id, group_id, bracket_side, round, match_index,
          entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, v_tournament.group_id, 'swiss', 1, v_m_idx,
          v_pair_a, v_pair_b, (v_pair_a is null), (v_pair_b is null),
          coalesce(v_pair_a, v_pair_b), true, false, 'bye'
        );
      else
        insert into public.tournament_matches (
          tournament_id, group_id, bracket_side, round, match_index,
          entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye,
          winner_entrant_id, is_bye, is_draw, status
        )
        values (
          v_tournament.id, v_tournament.group_id, 'swiss', 1, v_m_idx,
          v_pair_a, v_pair_b, false, false,
          null, false, false, 'pending'
        );
      end if;
    end loop;

    return to_jsonb(v_updated);
  end if;

  raise exception 'Este formato de torneo no admite rearmar la llave.'
    using errcode = '22023';
end;
$$;

revoke all on function public.update_tournament_bracket(uuid, jsonb, jsonb, text, text, boolean, boolean, integer) from public, anon;
grant execute on function public.update_tournament_bracket(uuid, jsonb, jsonb, text, text, boolean, boolean, integer) to authenticated;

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

commit;
