-- ============================================================================
-- SUM · Migración 011: Módulo de Torneos (eliminación simple + Solo campeón)
--       - Tablas: public.tournaments, public.tournament_matches (RLS activa)
--       - RPCs: create_tournament, report_tournament_match,
--         update_tournament_meta, delete_tournament
--       - Actualización de delete_group para limpiar tournaments
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Tabla public.tournaments
-- ============================================================================

create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id),
  event_id uuid null references public.group_events(id) on delete set null,
  name text not null check (char_length(trim(name)) > 0 and char_length(name) <= 80),
  game_name text not null check (char_length(trim(game_name)) > 0 and char_length(game_name) <= 60),
  game_key text not null check (char_length(trim(game_key)) > 0 and char_length(game_key) <= 60),
  mode text not null default 'bracket' check (mode in ('bracket', 'quick')),
  entry_type text not null default 'solo' check (entry_type in ('solo', 'team')),
  status text not null default 'active' check (status in ('active', 'completed')),
  seeding text not null default 'random' check (seeding in ('random', 'manual')),
  bracket_size int null check (bracket_size is null or bracket_size in (2, 4, 8, 16)),
  total_rounds int null check (total_rounds is null or (total_rounds >= 1 and total_rounds <= 4)),
  entrants jsonb not null,
  champion_entrant_id text null,
  played_at date not null default current_date,
  note text null check (note is null or char_length(note) <= 200),
  created_by_user_id uuid null,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tournaments_group_played_created_idx
  on public.tournaments (group_id, played_at desc, created_at desc);

create index if not exists tournaments_group_game_key_idx
  on public.tournaments (group_id, game_key);

create index if not exists tournaments_group_event_idx
  on public.tournaments (group_id, event_id);

alter table public.tournaments enable row level security;

revoke all on table public.tournaments from public, anon, authenticated;
grant select on table public.tournaments to authenticated;

drop policy if exists "Group members can view tournaments" on public.tournaments;
create policy "Group members can view tournaments"
  on public.tournaments
  for select
  to authenticated
  using (coalesce(public.is_group_member(group_id), false));

-- ============================================================================
-- 2. Tabla public.tournament_matches
-- ============================================================================

create table if not exists public.tournament_matches (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  group_id uuid not null references public.groups(id),
  round int not null check (round >= 1 and round <= 4),
  match_index int not null check (match_index >= 0),
  entrant_a_id text null,
  entrant_b_id text null,
  score_a text null check (score_a is null or char_length(score_a) <= 16),
  score_b text null check (score_b is null or char_length(score_b) <= 16),
  winner_entrant_id text null,
  is_bye boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'completed', 'bye')),
  updated_at timestamptz not null default now(),
  unique (tournament_id, round, match_index)
);

create index if not exists tournament_matches_group_tournament_idx
  on public.tournament_matches (group_id, tournament_id);

alter table public.tournament_matches enable row level security;

revoke all on table public.tournament_matches from public, anon, authenticated;
grant select on table public.tournament_matches to authenticated;

drop policy if exists "Group members can view tournament matches" on public.tournament_matches;
create policy "Group members can view tournament matches"
  on public.tournament_matches
  for select
  to authenticated
  using (coalesce(public.is_group_member(group_id), false));

-- ============================================================================
-- 3. RPC: create_tournament
-- ============================================================================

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
  p_event_id uuid default null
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
  v_creator_name text;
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
  v_clean_entrants jsonb := '[]'::jsonb;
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
  v_matches_in_round integer;
  v_m_idx integer;
  v_is_bye boolean;
  v_winner_id text;
  v_match_status text;
  v_next_match_idx integer;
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

  if p_mode is null or p_mode not in ('bracket', 'quick') then
    raise exception 'Modo inválido. Usá "bracket" o "quick".'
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

  v_entrant_count := jsonb_array_length(p_entrants);

  if p_mode = 'quick' then
    if v_entrant_count < 1 or v_entrant_count > 32 then
      raise exception 'Un torneo rápido requiere entre 1 y 32 participantes.'
        using errcode = '22023';
    end if;
  else
    if v_entrant_count < 2 or v_entrant_count > 16 then
      raise exception 'Un torneo con llave requiere entre 2 y 16 participantes.'
        using errcode = '22023';
    end if;
  end if;

  -- Validar y reconstruir entrants en el servidor
  for v_entrant in
    select value from jsonb_array_elements(p_entrants)
  loop
    v_entrant_idx := v_entrant_idx + 1;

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

        if v_member_id = any(v_seen_member_ids) then
          raise exception 'No podés repetir el mismo integrante en el mismo torneo.'
            using errcode = '22023';
        end if;

        -- Acepta miembros del grupo (activos o archivados para cargar históricos)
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

        v_guest_key := lower(regexp_replace(v_guest_name, '\s+', ' ', 'g'));
        if v_guest_key = any(v_seen_guest_keys) then
          raise exception 'No podés repetir el mismo invitado en el mismo torneo.'
            using errcode = '22023';
        end if;

        v_seen_guest_keys := array_append(v_seen_guest_keys, v_guest_key);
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

  select gm.display_name
  into v_creator_name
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
      group_id,
      event_id,
      name,
      game_name,
      game_key,
      mode,
      entry_type,
      status,
      seeding,
      bracket_size,
      total_rounds,
      entrants,
      champion_entrant_id,
      played_at,
      note,
      created_by_user_id,
      created_by_name
    )
    values (
      p_group_id,
      p_event_id,
      v_name,
      v_game_name,
      v_game_key,
      'quick',
      p_entry_type,
      'completed',
      'manual',
      null,
      null,
      v_clean_entrants,
      v_champion_id,
      v_played_at,
      v_note,
      v_uid,
      v_creator_name
    )
    returning * into v_tournament;

    return to_jsonb(v_tournament);
  end if;

  -- ==========================================================================
  -- Caso B: modo 'bracket' (Eliminación simple: 2, 4, 8 o 16)
  -- ==========================================================================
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
        raise exception 'No puede haber un cruce BYE contra BYE.'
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
    -- Seeding aleatorio equilibrando BYEs entre mitad superior e inferior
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
    group_id,
    event_id,
    name,
    game_name,
    game_key,
    mode,
    entry_type,
    status,
    seeding,
    bracket_size,
    total_rounds,
    entrants,
    champion_entrant_id,
    played_at,
    note,
    created_by_user_id,
    created_by_name
  )
  values (
    p_group_id,
    p_event_id,
    v_name,
    v_game_name,
    v_game_key,
    'bracket',
    p_entry_type,
    'active',
    p_seeding,
    v_bracket_size,
    v_total_rounds,
    v_clean_entrants,
    null,
    v_played_at,
    v_note,
    v_uid,
    v_creator_name
  )
  returning * into v_tournament;

  -- Crear cruces de Ronda 1
  for v_m_idx in 0..(v_r1_count - 1) loop
    v_pair_a := v_r1_a[v_m_idx + 1];
    v_pair_b := v_r1_b[v_m_idx + 1];

    if v_pair_a is null or v_pair_b is null then
      v_is_bye := true;
      v_match_status := 'bye';
      v_winner_id := coalesce(v_pair_a, v_pair_b);
    else
      v_is_bye := false;
      v_match_status := 'pending';
      v_winner_id := null;
    end if;

    insert into public.tournament_matches (
      tournament_id,
      group_id,
      round,
      match_index,
      entrant_a_id,
      entrant_b_id,
      winner_entrant_id,
      is_bye,
      status
    )
    values (
      v_tournament.id,
      p_group_id,
      1,
      v_m_idx,
      v_pair_a,
      v_pair_b,
      v_winner_id,
      v_is_bye,
      v_match_status
    );
  end loop;

  -- Crear cruces vacíos de Rondas 2..v_total_rounds
  for v_round in 2..v_total_rounds loop
    v_matches_in_round := v_bracket_size / (2 ^ v_round)::integer;
    for v_m_idx in 0..(v_matches_in_round - 1) loop
      insert into public.tournament_matches (
        tournament_id,
        group_id,
        round,
        match_index,
        status
      )
      values (
        v_tournament.id,
        p_group_id,
        v_round,
        v_m_idx,
        'pending'
      );
    end loop;
  end loop;

  -- Promover automáticamente ganadores de cruces BYE de Ronda 1 a Ronda 2
  if v_total_rounds >= 2 then
    for v_m_idx in 0..(v_r1_count - 1) loop
      v_pair_a := v_r1_a[v_m_idx + 1];
      v_pair_b := v_r1_b[v_m_idx + 1];

      if v_pair_a is null or v_pair_b is null then
        v_winner_id := coalesce(v_pair_a, v_pair_b);
        v_next_match_idx := floor(v_m_idx / 2.0)::integer;

        if (v_m_idx % 2) = 0 then
          update public.tournament_matches
          set entrant_a_id = v_winner_id, updated_at = now()
          where tournament_id = v_tournament.id
            and round = 2
            and match_index = v_next_match_idx;
        else
          update public.tournament_matches
          set entrant_b_id = v_winner_id, updated_at = now()
          where tournament_id = v_tournament.id
            and round = 2
            and match_index = v_next_match_idx;
        end if;
      end if;
    end loop;
  end if;

  return to_jsonb(v_tournament);
end;
$$;

revoke all on function public.create_tournament(uuid, text, text, text, text, jsonb, date, text, jsonb, text, text, uuid) from public, anon;
grant execute on function public.create_tournament(uuid, text, text, text, text, jsonb, date, text, jsonb, text, text, uuid) to authenticated;

-- ============================================================================
-- 4. RPC: report_tournament_match
-- ============================================================================

create or replace function public.report_tournament_match(
  p_match_id uuid,
  p_winner_entrant_id text default null,
  p_score_a text default null,
  p_score_b text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_match public.tournament_matches%rowtype;
  v_next_match public.tournament_matches%rowtype;
  v_tournament public.tournaments%rowtype;
  v_updated public.tournament_matches%rowtype;
  v_winner_id text;
  v_score_a text;
  v_score_b text;
  v_next_match_idx integer;
  v_is_final boolean;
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

  if not coalesce(public.is_group_member(v_match.group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  if v_match.status = 'bye' or v_match.is_bye then
    raise exception 'No se puede modificar un cruce BYE.'
      using errcode = '22023';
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
  v_is_final := (v_match.round = coalesce(v_tournament.total_rounds, 1));

  -- Deshacer resultado
  if v_winner_id is null then
    if not v_is_final then
      v_next_match_idx := floor(v_match.match_index / 2.0)::integer;

      select *
      into v_next_match
      from public.tournament_matches
      where tournament_id = v_match.tournament_id
        and round = v_match.round + 1
        and match_index = v_next_match_idx
      for update;

      if found and v_next_match.status = 'completed' then
        raise exception 'Primero deshacé el resultado del cruce siguiente.'
          using errcode = '22023';
      end if;

      if found then
        if (v_match.match_index % 2) = 0 then
          update public.tournament_matches
          set entrant_a_id = null, updated_at = now()
          where id = v_next_match.id;
        else
          update public.tournament_matches
          set entrant_b_id = null, updated_at = now()
          where id = v_next_match.id;
        end if;
      end if;
    else
      update public.tournaments
      set
        status = 'active',
        champion_entrant_id = null,
        updated_at = now()
      where id = v_tournament.id;
    end if;

    update public.tournament_matches
    set
      winner_entrant_id = null,
      score_a = null,
      score_b = null,
      status = 'pending',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- Cargar o corregir ganador
  if v_match.entrant_a_id is null or v_match.entrant_b_id is null then
    raise exception 'Todavía faltan definir ambos lados de este cruce.'
      using errcode = '22023';
  end if;

  if v_winner_id <> v_match.entrant_a_id and v_winner_id <> v_match.entrant_b_id then
    raise exception 'El ganador elegido no corresponde a este cruce.'
      using errcode = '22023';
  end if;

  if not v_is_final then
    v_next_match_idx := floor(v_match.match_index / 2.0)::integer;

    select *
    into v_next_match
    from public.tournament_matches
    where tournament_id = v_match.tournament_id
      and round = v_match.round + 1
      and match_index = v_next_match_idx
    for update;

    if found and v_next_match.status = 'completed' and coalesce(v_match.winner_entrant_id, '') <> v_winner_id then
      raise exception 'Primero deshacé el resultado del cruce siguiente.'
        using errcode = '22023';
    end if;

    if found then
      if (v_match.match_index % 2) = 0 then
        update public.tournament_matches
        set entrant_a_id = v_winner_id, updated_at = now()
        where id = v_next_match.id;
      else
        update public.tournament_matches
        set entrant_b_id = v_winner_id, updated_at = now()
        where id = v_next_match.id;
      end if;
    end if;
  else
    update public.tournaments
    set
      status = 'completed',
      champion_entrant_id = v_winner_id,
      updated_at = now()
    where id = v_tournament.id;
  end if;

  update public.tournament_matches
  set
    winner_entrant_id = v_winner_id,
    score_a = v_score_a,
    score_b = v_score_b,
    status = 'completed',
    updated_at = now()
  where id = v_match.id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.report_tournament_match(uuid, text, text, text) from public, anon;
grant execute on function public.report_tournament_match(uuid, text, text, text) to authenticated;

-- ============================================================================
-- 5. RPC: update_tournament_meta
-- ============================================================================

create or replace function public.update_tournament_meta(
  p_tournament_id uuid,
  p_name text,
  p_game_name text,
  p_played_at date,
  p_note text default null,
  p_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.tournaments%rowtype;
  v_updated public.tournaments%rowtype;
  v_name text;
  v_game_name text;
  v_game_key text;
  v_note text;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para editar el torneo.'
      using errcode = '42501';
  end if;

  if p_tournament_id is null then
    raise exception 'Falta indicar el torneo a editar.'
      using errcode = '22023';
  end if;

  select *
  into v_existing
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'No se encontró el torneo.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_existing.group_id), false) then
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

  v_note := nullif(btrim(coalesce(p_note, '')), '');
  if v_note is not null and char_length(v_note) > 200 then
    raise exception 'La nota no puede superar los 200 caracteres.'
      using errcode = '22023';
  end if;

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = v_existing.group_id
  ) then
    raise exception 'El evento seleccionado no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  update public.tournaments
  set
    name = v_name,
    game_name = v_game_name,
    game_key = v_game_key,
    played_at = coalesce(p_played_at, v_existing.played_at),
    note = v_note,
    event_id = p_event_id,
    updated_at = now()
  where id = p_tournament_id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.update_tournament_meta(uuid, text, text, date, text, uuid) from public, anon;
grant execute on function public.update_tournament_meta(uuid, text, text, date, text, uuid) to authenticated;

-- ============================================================================
-- 6. RPC: delete_tournament (solo admin del grupo)
-- ============================================================================

create or replace function public.delete_tournament(
  p_tournament_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_group_id uuid;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para eliminar un torneo.'
      using errcode = '42501';
  end if;

  if p_tournament_id is null then
    raise exception 'Falta indicar el torneo a eliminar.'
      using errcode = '22023';
  end if;

  select t.group_id
  into v_group_id
  from public.tournaments t
  where t.id = p_tournament_id
  for update;

  if v_group_id is null then
    raise exception 'No se encontró el torneo.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_admin(v_group_id), false) then
    raise exception 'Solo un admin del grupo puede eliminar torneos.'
      using errcode = '42501';
  end if;

  delete from public.tournaments
  where id = p_tournament_id;

  return true;
end;
$$;

revoke all on function public.delete_tournament(uuid) from public, anon;
grant execute on function public.delete_tournament(uuid) to authenticated;

-- ============================================================================
-- 7. Actualización de delete_group (misma firma) para borrar también tournaments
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

  delete from public.secret_santas
  where group_id = p_group_id;

  delete from public.game_matches
  where group_id = p_group_id;

  delete from public.tournaments
  where group_id = p_group_id;

  delete from public.draws
  where group_id = p_group_id;

  delete from public.group_events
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
