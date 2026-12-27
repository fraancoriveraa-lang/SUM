-- ============================================================================
-- SUM · Migración 010: Módulo de Juegos (Partidas + Ranking)
--       - Tabla public.game_matches (RLS activa, solo lectura directa para miembros)
--       - RPCs: create_game_match, update_game_match, delete_game_match
--       - Actualización de delete_group para limpiar game_matches
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Tabla public.game_matches
-- ============================================================================

create table if not exists public.game_matches (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id),
  event_id uuid null references public.group_events(id) on delete set null,
  game_name text not null check (char_length(trim(game_name)) > 0 and char_length(game_name) <= 60),
  game_key text not null check (char_length(trim(game_key)) > 0 and char_length(game_key) <= 60),
  format text not null default 'ffa' check (format in ('1v1', 'teams', 'ffa')),
  outcome text not null default 'win' check (outcome in ('win', 'draw')),
  sides jsonb not null,
  note text null check (note is null or char_length(note) <= 140),
  played_at date not null default current_date,
  created_by_user_id uuid null,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists game_matches_group_played_created_idx
  on public.game_matches (group_id, played_at desc, created_at desc);

create index if not exists game_matches_group_game_key_idx
  on public.game_matches (group_id, game_key);

create index if not exists game_matches_group_event_idx
  on public.game_matches (group_id, event_id);

alter table public.game_matches enable row level security;

revoke all on table public.game_matches from public, anon, authenticated;
grant select on table public.game_matches to authenticated;

drop policy if exists "Group members can view game matches" on public.game_matches;
create policy "Group members can view game matches"
  on public.game_matches
  for select
  to authenticated
  using (coalesce(public.is_group_member(group_id), false));

-- ============================================================================
-- 2. RPC: create_game_match
-- ============================================================================

create or replace function public.create_game_match(
  p_group_id uuid,
  p_game_name text,
  p_format text,
  p_sides jsonb,
  p_outcome text default 'win',
  p_played_at date default current_date,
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
  v_game_name text;
  v_game_key text;
  v_note text;
  v_played_at date;
  v_creator_name text;
  v_side_count integer;
  v_side_idx integer := 0;
  v_side jsonb;
  v_side_label text;
  v_side_score text;
  v_side_is_winner boolean;
  v_side_players_raw jsonb;
  v_side_player_count integer;
  v_side_players_clean jsonb;
  v_player jsonb;
  v_member_id_text text;
  v_member_id uuid;
  v_member_name text;
  v_guest_name text;
  v_guest_key text;
  v_seen_member_ids uuid[] := '{}'::uuid[];
  v_seen_guest_keys text[] := '{}'::text[];
  v_total_players integer := 0;
  v_winner_sides integer := 0;
  v_clean_sides jsonb := '[]'::jsonb;
  v_match public.game_matches%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para registrar una partida.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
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

  if p_format is null or p_format not in ('1v1', 'teams', 'ffa') then
    raise exception 'Formato inválido. Usá "1v1", "teams" o "ffa".'
      using errcode = '22023';
  end if;

  if p_outcome is null or p_outcome not in ('win', 'draw') then
    raise exception 'Resultado inválido. Usá "win" o "draw".'
      using errcode = '22023';
  end if;

  v_note := nullif(btrim(coalesce(p_note, '')), '');
  if v_note is not null and char_length(v_note) > 140 then
    raise exception 'La nota no puede superar los 140 caracteres.'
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

  if p_sides is null or jsonb_typeof(p_sides) <> 'array' then
    raise exception 'Faltan los jugadores o equipos de la partida.'
      using errcode = '22023';
  end if;

  v_side_count := jsonb_array_length(p_sides);
  if v_side_count < 2 or v_side_count > 20 then
    raise exception 'La partida debe tener entre 2 y 20 lados.'
      using errcode = '22023';
  end if;

  if p_format = '1v1' and v_side_count <> 2 then
    raise exception 'En formato 1v1 debe haber exactamente 2 jugadores.'
      using errcode = '22023';
  end if;

  for v_side in
    select value from jsonb_array_elements(p_sides)
  loop
    v_side_idx := v_side_idx + 1;

    if jsonb_typeof(v_side) <> 'object' then
      raise exception 'Cada lado de la partida debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    if (v_side ? 'label') and jsonb_typeof(v_side -> 'label') not in ('string', 'null') then
      raise exception 'El nombre del equipo debe ser texto o null.'
        using errcode = '22023';
    end if;
    v_side_label := nullif(btrim(coalesce(v_side ->> 'label', '')), '');
    if v_side_label is not null and char_length(v_side_label) > 40 then
      raise exception 'El nombre de equipo no puede superar los 40 caracteres.'
        using errcode = '22023';
    end if;

    if (v_side ? 'score') and jsonb_typeof(v_side -> 'score') not in ('string', 'number', 'null') then
      raise exception 'El puntaje debe ser texto corto o null.'
        using errcode = '22023';
    end if;
    v_side_score := nullif(btrim(coalesce(v_side ->> 'score', '')), '');
    if v_side_score is not null and char_length(v_side_score) > 16 then
      raise exception 'El puntaje no puede superar los 16 caracteres.'
        using errcode = '22023';
    end if;

    v_side_players_raw := v_side -> 'players';
    if v_side_players_raw is null or jsonb_typeof(v_side_players_raw) <> 'array' then
      raise exception 'Cada lado debe incluir al menos un jugador.'
        using errcode = '22023';
    end if;

    v_side_player_count := jsonb_array_length(v_side_players_raw);
    if v_side_player_count < 1 then
      raise exception 'Cada lado debe incluir al menos un jugador.'
        using errcode = '22023';
    end if;

    if p_format in ('1v1', 'ffa') and v_side_player_count <> 1 then
      raise exception 'En este formato cada lado debe tener exactamente 1 jugador.'
        using errcode = '22023';
    end if;

    v_side_players_clean := '[]'::jsonb;

    for v_player in
      select value from jsonb_array_elements(v_side_players_raw)
    loop
      if jsonb_typeof(v_player) <> 'object' then
        raise exception 'Cada jugador debe ser un objeto válido.'
          using errcode = '22023';
      end if;

      v_total_players := v_total_players + 1;
      if v_total_players > 30 then
        raise exception 'La partida admite hasta 30 jugadores en total.'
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
          raise exception 'No podés repetir el mismo integrante en la misma partida.'
            using errcode = '22023';
        end if;

        select gm.display_name
        into v_member_name
        from public.group_members gm
        where gm.id = v_member_id
          and gm.group_id = p_group_id
          and gm.status = 'active';

        if v_member_name is null then
          raise exception 'Todos los integrantes elegidos deben estar activos en el grupo.'
            using errcode = '22023';
        end if;

        v_seen_member_ids := array_append(v_seen_member_ids, v_member_id);
        v_side_players_clean := v_side_players_clean || jsonb_build_array(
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
          raise exception 'No podés repetir el mismo invitado en la misma partida.'
            using errcode = '22023';
        end if;

        v_seen_guest_keys := array_append(v_seen_guest_keys, v_guest_key);
        v_side_players_clean := v_side_players_clean || jsonb_build_array(
          jsonb_build_object(
            'member_id', null::uuid,
            'display_name', v_guest_name
          )
        );
      end if;
    end loop;

    if p_outcome = 'draw' then
      v_side_is_winner := false;
    else
      v_side_is_winner := coalesce((v_side ->> 'is_winner')::boolean, false);
      if v_side_is_winner then
        v_winner_sides := v_winner_sides + 1;
      end if;
    end if;

    v_clean_sides := v_clean_sides || jsonb_build_array(
      jsonb_build_object(
        'id', 's' || v_side_idx,
        'label', v_side_label,
        'players', v_side_players_clean,
        'score', v_side_score,
        'is_winner', v_side_is_winner
      )
    );
  end loop;

  if p_outcome = 'win' then
    if v_winner_sides < 1 then
      raise exception 'Elegí al menos un ganador o marcá empate.'
        using errcode = '22023';
    end if;
    if v_winner_sides >= v_side_count then
      raise exception 'Si ganan todos, marcá empate.'
        using errcode = '22023';
    end if;
  end if;

  select gm.display_name
  into v_creator_name
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  v_creator_name := coalesce(nullif(btrim(v_creator_name), ''), 'Integrante');

  insert into public.game_matches (
    group_id,
    event_id,
    game_name,
    game_key,
    format,
    outcome,
    sides,
    note,
    played_at,
    created_by_user_id,
    created_by_name
  )
  values (
    p_group_id,
    p_event_id,
    v_game_name,
    v_game_key,
    p_format,
    p_outcome,
    v_clean_sides,
    v_note,
    v_played_at,
    v_uid,
    v_creator_name
  )
  returning * into v_match;

  return to_jsonb(v_match);
end;
$$;

revoke all on function public.create_game_match(uuid, text, text, jsonb, text, date, text, uuid) from public, anon;
grant execute on function public.create_game_match(uuid, text, text, jsonb, text, date, text, uuid) to authenticated;

-- ============================================================================
-- 3. RPC: update_game_match
--    Permite integrantes existentes del grupo aunque estén archived.
-- ============================================================================

create or replace function public.update_game_match(
  p_match_id uuid,
  p_game_name text,
  p_format text,
  p_sides jsonb,
  p_outcome text default 'win',
  p_played_at date default current_date,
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
  v_existing public.game_matches%rowtype;
  v_updated public.game_matches%rowtype;
  v_game_name text;
  v_game_key text;
  v_note text;
  v_played_at date;
  v_side_count integer;
  v_side_idx integer := 0;
  v_side jsonb;
  v_side_label text;
  v_side_score text;
  v_side_is_winner boolean;
  v_side_players_raw jsonb;
  v_side_player_count integer;
  v_side_players_clean jsonb;
  v_player jsonb;
  v_member_id_text text;
  v_member_id uuid;
  v_member_name text;
  v_guest_name text;
  v_guest_key text;
  v_seen_member_ids uuid[] := '{}'::uuid[];
  v_seen_guest_keys text[] := '{}'::text[];
  v_total_players integer := 0;
  v_winner_sides integer := 0;
  v_clean_sides jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para editar una partida.'
      using errcode = '42501';
  end if;

  if p_match_id is null then
    raise exception 'Falta indicar la partida a editar.'
      using errcode = '22023';
  end if;

  select *
  into v_existing
  from public.game_matches
  where id = p_match_id
  for update;

  if not found then
    raise exception 'No se encontró la partida.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_existing.group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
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

  if p_format is null or p_format not in ('1v1', 'teams', 'ffa') then
    raise exception 'Formato inválido. Usá "1v1", "teams" o "ffa".'
      using errcode = '22023';
  end if;

  if p_outcome is null or p_outcome not in ('win', 'draw') then
    raise exception 'Resultado inválido. Usá "win" o "draw".'
      using errcode = '22023';
  end if;

  v_note := nullif(btrim(coalesce(p_note, '')), '');
  if v_note is not null and char_length(v_note) > 140 then
    raise exception 'La nota no puede superar los 140 caracteres.'
      using errcode = '22023';
  end if;

  v_played_at := coalesce(p_played_at, v_existing.played_at);

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = v_existing.group_id
  ) then
    raise exception 'El evento seleccionado no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  if p_sides is null or jsonb_typeof(p_sides) <> 'array' then
    raise exception 'Faltan los jugadores o equipos de la partida.'
      using errcode = '22023';
  end if;

  v_side_count := jsonb_array_length(p_sides);
  if v_side_count < 2 or v_side_count > 20 then
    raise exception 'La partida debe tener entre 2 y 20 lados.'
      using errcode = '22023';
  end if;

  if p_format = '1v1' and v_side_count <> 2 then
    raise exception 'En formato 1v1 debe haber exactamente 2 jugadores.'
      using errcode = '22023';
  end if;

  for v_side in
    select value from jsonb_array_elements(p_sides)
  loop
    v_side_idx := v_side_idx + 1;

    if jsonb_typeof(v_side) <> 'object' then
      raise exception 'Cada lado de la partida debe ser un objeto válido.'
        using errcode = '22023';
    end if;

    if (v_side ? 'label') and jsonb_typeof(v_side -> 'label') not in ('string', 'null') then
      raise exception 'El nombre del equipo debe ser texto o null.'
        using errcode = '22023';
    end if;
    v_side_label := nullif(btrim(coalesce(v_side ->> 'label', '')), '');
    if v_side_label is not null and char_length(v_side_label) > 40 then
      raise exception 'El nombre de equipo no puede superar los 40 caracteres.'
        using errcode = '22023';
    end if;

    if (v_side ? 'score') and jsonb_typeof(v_side -> 'score') not in ('string', 'number', 'null') then
      raise exception 'El puntaje debe ser texto corto o null.'
        using errcode = '22023';
    end if;
    v_side_score := nullif(btrim(coalesce(v_side ->> 'score', '')), '');
    if v_side_score is not null and char_length(v_side_score) > 16 then
      raise exception 'El puntaje no puede superar los 16 caracteres.'
        using errcode = '22023';
    end if;

    v_side_players_raw := v_side -> 'players';
    if v_side_players_raw is null or jsonb_typeof(v_side_players_raw) <> 'array' then
      raise exception 'Cada lado debe incluir al menos un jugador.'
        using errcode = '22023';
    end if;

    v_side_player_count := jsonb_array_length(v_side_players_raw);
    if v_side_player_count < 1 then
      raise exception 'Cada lado debe incluir al menos un jugador.'
        using errcode = '22023';
    end if;

    if p_format in ('1v1', 'ffa') and v_side_player_count <> 1 then
      raise exception 'En este formato cada lado debe tener exactamente 1 jugador.'
        using errcode = '22023';
    end if;

    v_side_players_clean := '[]'::jsonb;

    for v_player in
      select value from jsonb_array_elements(v_side_players_raw)
    loop
      if jsonb_typeof(v_player) <> 'object' then
        raise exception 'Cada jugador debe ser un objeto válido.'
          using errcode = '22023';
      end if;

      v_total_players := v_total_players + 1;
      if v_total_players > 30 then
        raise exception 'La partida admite hasta 30 jugadores en total.'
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
          raise exception 'No podés repetir el mismo integrante en la misma partida.'
            using errcode = '22023';
        end if;

        select gm.display_name
        into v_member_name
        from public.group_members gm
        where gm.id = v_member_id
          and gm.group_id = v_existing.group_id;

        if v_member_name is null then
          raise exception 'Todos los integrantes elegidos deben pertenecer al grupo.'
            using errcode = '22023';
        end if;

        v_seen_member_ids := array_append(v_seen_member_ids, v_member_id);
        v_side_players_clean := v_side_players_clean || jsonb_build_array(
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
          raise exception 'No podés repetir el mismo invitado en la misma partida.'
            using errcode = '22023';
        end if;

        v_seen_guest_keys := array_append(v_seen_guest_keys, v_guest_key);
        v_side_players_clean := v_side_players_clean || jsonb_build_array(
          jsonb_build_object(
            'member_id', null::uuid,
            'display_name', v_guest_name
          )
        );
      end if;
    end loop;

    if p_outcome = 'draw' then
      v_side_is_winner := false;
    else
      v_side_is_winner := coalesce((v_side ->> 'is_winner')::boolean, false);
      if v_side_is_winner then
        v_winner_sides := v_winner_sides + 1;
      end if;
    end if;

    v_clean_sides := v_clean_sides || jsonb_build_array(
      jsonb_build_object(
        'id', 's' || v_side_idx,
        'label', v_side_label,
        'players', v_side_players_clean,
        'score', v_side_score,
        'is_winner', v_side_is_winner
      )
    );
  end loop;

  if p_outcome = 'win' then
    if v_winner_sides < 1 then
      raise exception 'Elegí al menos un ganador o marcá empate.'
        using errcode = '22023';
    end if;
    if v_winner_sides >= v_side_count then
      raise exception 'Si ganan todos, marcá empate.'
        using errcode = '22023';
    end if;
  end if;

  update public.game_matches
  set
    event_id = p_event_id,
    game_name = v_game_name,
    game_key = v_game_key,
    format = p_format,
    outcome = p_outcome,
    sides = v_clean_sides,
    note = v_note,
    played_at = v_played_at,
    updated_at = now()
  where id = p_match_id
  returning * into v_updated;

  return to_jsonb(v_updated);
end;
$$;

revoke all on function public.update_game_match(uuid, text, text, jsonb, text, date, text, uuid) from public, anon;
grant execute on function public.update_game_match(uuid, text, text, jsonb, text, date, text, uuid) to authenticated;

-- ============================================================================
-- 4. RPC: delete_game_match (solo admin del grupo)
-- ============================================================================

create or replace function public.delete_game_match(
  p_match_id uuid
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
    raise exception 'Tenés que iniciar sesión para eliminar una partida.'
      using errcode = '42501';
  end if;

  if p_match_id is null then
    raise exception 'Falta indicar la partida a eliminar.'
      using errcode = '22023';
  end if;

  select gm.group_id
  into v_group_id
  from public.game_matches gm
  where gm.id = p_match_id
  for update;

  if v_group_id is null then
    raise exception 'No se encontró la partida.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_admin(v_group_id), false) then
    raise exception 'Solo un admin del grupo puede eliminar partidas.'
      using errcode = '42501';
  end if;

  delete from public.game_matches
  where id = p_match_id;

  return true;
end;
$$;

revoke all on function public.delete_game_match(uuid) from public, anon;
grant execute on function public.delete_game_match(uuid) to authenticated;

-- ============================================================================
-- 5. Actualización de delete_group (misma firma) para borrar game_matches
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
