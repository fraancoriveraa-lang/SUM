-- ============================================================================
-- SUM · Migración 012: Torneos v2
--       - Propiedad exclusiva del creador (created_by_member_id + backfill)
--       - Candado de torneo finalizado + nueva RPC reopen_tournament
--       - Doble eliminación (Ganadores, Perdedores, Gran Final + Reset)
--       - Partido por el 3° puesto (eliminación simple con >= 4 participantes)
--       - Jugadores repetidos permitidos entre equipos distintos (solo bloqueados
--         dentro del mismo equipo o en modo individual)
--       - Compatible con torneos ya existentes de la migración 011
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Columnas y constraints incrementales en public.tournaments
-- ============================================================================

alter table public.tournaments
  add column if not exists created_by_member_id uuid null;

-- Backfill de torneos existentes que ya tengan created_by_user_id
update public.tournaments t
set created_by_member_id = gm.id
from public.group_members gm
where t.created_by_member_id is null
  and t.created_by_user_id is not null
  and gm.group_id = t.group_id
  and gm.user_id = t.created_by_user_id;

alter table public.tournaments
  add column if not exists bracket_style text not null default 'single';

alter table public.tournaments
  drop constraint if exists tournaments_bracket_style_check;

alter table public.tournaments
  add constraint tournaments_bracket_style_check
  check (bracket_style in ('single', 'double'));

alter table public.tournaments
  add column if not exists has_third_place boolean not null default false;

alter table public.tournaments
  add column if not exists grand_final_reset boolean not null default true;

-- ============================================================================
-- 2. Columnas y constraints incrementales en public.tournament_matches
-- ============================================================================

alter table public.tournament_matches
  add column if not exists bracket_side text not null default 'winners';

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
      'third_place'
    )
  );

alter table public.tournament_matches
  add column if not exists slot_a_is_bye boolean not null default false;

alter table public.tournament_matches
  add column if not exists slot_b_is_bye boolean not null default false;

-- Backfill seguro para pases directos existentes de la migración 011
update public.tournament_matches
set
  slot_a_is_bye = (entrant_a_id is null),
  slot_b_is_bye = (entrant_b_id is null)
where is_bye = true
  and slot_a_is_bye = false
  and slot_b_is_bye = false;

-- Eliminar unique anterior (tournament_id, round, match_index) y crear el nuevo con bracket_side
alter table public.tournament_matches
  drop constraint if exists tournament_matches_tournament_id_round_match_index_key;

alter table public.tournament_matches
  drop constraint if exists tournament_matches_unique_slot;

alter table public.tournament_matches
  add constraint tournament_matches_unique_slot
  unique (tournament_id, bracket_side, round, match_index);

-- Ampliar CHECK de round a 1..6 (necesario para llave de perdedores de 16)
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
  check (round >= 1 and round <= 6);

-- ============================================================================
-- 3. Helpers internos PL/pgSQL: autorización del creador + ruteo y pases directos
--    (Solo invocables por funciones security definer; sin permiso directo)
-- ============================================================================

create or replace function public._is_tournament_creator(
  p_group_id uuid,
  p_created_by_member_id uuid,
  p_created_by_user_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_my_member_id uuid;
begin
  if v_uid is null or p_group_id is null then
    return false;
  end if;

  select gm.id
  into v_my_member_id
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  if v_my_member_id is null then
    return false;
  end if;

  -- Exclusivamente quien creó el torneo (NO incluye is_group_admin)
  return (
    (p_created_by_member_id is not null and p_created_by_member_id = v_my_member_id)
    or (p_created_by_member_id is null and p_created_by_user_id = v_uid)
  );
end;
$$;

revoke all on function public._is_tournament_creator(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public._tm_get_winner_dest(
  p_bracket_style text,
  p_total_rounds integer,
  p_bracket_side text,
  p_round integer,
  p_match_index integer,
  out o_side text,
  out o_round integer,
  out o_match_index integer,
  out o_slot text
)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_losers_rounds integer;
begin
  o_side := null;
  o_round := null;
  o_match_index := null;
  o_slot := null;

  if p_bracket_side = 'winners' then
    if p_round < p_total_rounds then
      o_side := 'winners';
      o_round := p_round + 1;
      o_match_index := floor(p_match_index / 2.0)::integer;
      o_slot := case when (p_match_index % 2) = 0 then 'a' else 'b' end;
    elsif p_bracket_style = 'double' then
      o_side := 'grand_final';
      o_round := 1;
      o_match_index := 0;
      o_slot := 'a';
    end if;
    return;
  end if;

  if p_bracket_side = 'losers' and p_bracket_style = 'double' then
    v_losers_rounds := 2 * (p_total_rounds - 1);
    if p_round = v_losers_rounds then
      o_side := 'grand_final';
      o_round := 1;
      o_match_index := 0;
      o_slot := 'b';
    elsif (p_round % 2) = 1 then
      o_side := 'losers';
      o_round := p_round + 1;
      o_match_index := p_match_index;
      o_slot := 'a';
    else
      o_side := 'losers';
      o_round := p_round + 1;
      o_match_index := floor(p_match_index / 2.0)::integer;
      o_slot := case when (p_match_index % 2) = 0 then 'a' else 'b' end;
    end if;
    return;
  end if;
end;
$$;

revoke all on function public._tm_get_winner_dest(text, integer, text, integer, integer) from public, anon, authenticated;

create or replace function public._tm_get_loser_dest(
  p_bracket_style text,
  p_has_third_place boolean,
  p_bracket_size integer,
  p_total_rounds integer,
  p_bracket_side text,
  p_round integer,
  p_match_index integer,
  out o_side text,
  out o_round integer,
  out o_match_index integer,
  out o_slot text
)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_matches_in_round integer;
begin
  o_side := null;
  o_round := null;
  o_match_index := null;
  o_slot := null;

  if p_bracket_side <> 'winners' then
    return;
  end if;

  if p_bracket_style = 'single' then
    if coalesce(p_has_third_place, false)
       and p_total_rounds >= 2
       and p_round = p_total_rounds - 1 then
      o_side := 'third_place';
      o_round := 1;
      o_match_index := 0;
      o_slot := case when p_match_index = 0 then 'a' else 'b' end;
    end if;
    return;
  end if;

  -- Doble eliminación: perdedor de winners cae a losers
  if p_round = 1 then
    o_side := 'losers';
    o_round := 1;
    o_match_index := floor(p_match_index / 2.0)::integer;
    o_slot := case when (p_match_index % 2) = 0 then 'a' else 'b' end;
  elsif p_round >= 2 and p_round <= p_total_rounds then
    v_matches_in_round := p_bracket_size / (2 ^ p_round)::integer;
    o_side := 'losers';
    o_round := 2 * (p_round - 1);
    o_match_index := (v_matches_in_round - 1) - p_match_index;
    o_slot := 'b';
  end if;
end;
$$;

revoke all on function public._tm_get_loser_dest(text, boolean, integer, integer, text, integer, integer) from public, anon, authenticated;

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

  -- Si este cruce se había auto-resuelto como pase directo con el entrant en este slot,
  -- primero limpiar recursivamente el slot que llenó aguas abajo.
  if v_m.status = 'bye' and v_m.winner_entrant_id is not null then
    select *
    into v_dest
    from public._tm_get_winner_dest(
      p_bracket_style,
      p_total_rounds,
      v_m.bracket_side,
      v_m.round,
      v_m.match_index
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

  -- Si el lado opuesto no tiene rival (pase directo), auto-avanzar este cruce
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
    from public._tm_get_winner_dest(
      p_bracket_style,
      p_total_rounds,
      v_m.bracket_side,
      v_m.round,
      v_m.match_index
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

create or replace function public._tm_mark_slot_bye(
  p_tournament_id uuid,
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
begin
  if p_bracket_side is null or p_round is null or p_match_index is null or p_slot is null then
    return;
  end if;

  if p_slot = 'a' then
    update public.tournament_matches
    set slot_a_is_bye = true, updated_at = now()
    where tournament_id = p_tournament_id
      and bracket_side = p_bracket_side
      and round = p_round
      and match_index = p_match_index;
  else
    update public.tournament_matches
    set slot_b_is_bye = true, updated_at = now()
    where tournament_id = p_tournament_id
      and bracket_side = p_bracket_side
      and round = p_round
      and match_index = p_match_index;
  end if;
end;
$$;

revoke all on function public._tm_mark_slot_bye(uuid, text, integer, integer, text) from public, anon, authenticated;

create or replace function public._tm_propagate_initial_byes(
  p_tournament_id uuid,
  p_bracket_style text,
  p_has_third_place boolean,
  p_bracket_size integer,
  p_total_rounds integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_changed boolean := true;
  v_guard integer := 0;
  v_m public.tournament_matches%rowtype;
  v_winner_id text;
  v_w_dest record;
  v_l_dest record;
begin
  while v_changed and v_guard < 32 loop
    v_changed := false;
    v_guard := v_guard + 1;

    for v_m in
      select *
      from public.tournament_matches
      where tournament_id = p_tournament_id
        and status = 'pending'
        and (
          (slot_a_is_bye and slot_b_is_bye)
          or (entrant_a_id is not null and slot_b_is_bye)
          or (entrant_b_id is not null and slot_a_is_bye)
        )
      order by
        case bracket_side
          when 'winners' then 1
          when 'losers' then 2
          else 3
        end,
        round asc,
        match_index asc
    loop
      v_changed := true;

      if v_m.slot_a_is_bye and v_m.slot_b_is_bye then
        -- Doble slot vacío en perdedores: sin ganador real, propaga slot sin rival
        update public.tournament_matches
        set
          is_bye = true,
          status = 'bye',
          winner_entrant_id = null,
          updated_at = now()
        where id = v_m.id;

        select *
        into v_w_dest
        from public._tm_get_winner_dest(
          p_bracket_style,
          p_total_rounds,
          v_m.bracket_side,
          v_m.round,
          v_m.match_index
        );

        if v_w_dest.o_side is not null then
          perform public._tm_mark_slot_bye(
            p_tournament_id,
            v_w_dest.o_side,
            v_w_dest.o_round,
            v_w_dest.o_match_index,
            v_w_dest.o_slot
          );
        end if;
      else
        -- Pase directo: el participante presente avanza automáticamente
        v_winner_id := coalesce(v_m.entrant_a_id, v_m.entrant_b_id);

        update public.tournament_matches
        set
          is_bye = true,
          status = 'bye',
          winner_entrant_id = v_winner_id,
          updated_at = now()
        where id = v_m.id;

        select *
        into v_w_dest
        from public._tm_get_winner_dest(
          p_bracket_style,
          p_total_rounds,
          v_m.bracket_side,
          v_m.round,
          v_m.match_index
        );

        if v_w_dest.o_side is not null then
          perform public._tm_place_entrant(
            p_tournament_id,
            p_bracket_style,
            p_total_rounds,
            v_w_dest.o_side,
            v_w_dest.o_round,
            v_w_dest.o_match_index,
            v_w_dest.o_slot,
            v_winner_id
          );
        end if;

        -- Si es winners en doble eliminación, el lado ausente cae como slot sin rival a perdedores
        if v_m.bracket_side = 'winners' and p_bracket_style = 'double' then
          select *
          into v_l_dest
          from public._tm_get_loser_dest(
            p_bracket_style,
            p_has_third_place,
            p_bracket_size,
            p_total_rounds,
            v_m.bracket_side,
            v_m.round,
            v_m.match_index
          );

          if v_l_dest.o_side is not null then
            perform public._tm_mark_slot_bye(
              p_tournament_id,
              v_l_dest.o_side,
              v_l_dest.o_round,
              v_l_dest.o_match_index,
              v_l_dest.o_slot
            );
          end if;
        end if;
      end if;
    end loop;
  end loop;
end;
$$;

revoke all on function public._tm_propagate_initial_byes(uuid, text, boolean, integer, integer) from public, anon, authenticated;

-- ============================================================================
-- 4. RPC: create_tournament (reemplaza firma de 12 parámetros por 15)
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
  uuid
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
  p_grand_final_reset boolean default true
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

  v_entrant_count := jsonb_array_length(p_entrants);

  if p_mode = 'quick' then
    v_bracket_style := 'single';
    v_has_third_place := false;
    v_grand_final_reset := false;

    if v_entrant_count < 1 or v_entrant_count > 32 then
      raise exception 'Un torneo rápido requiere entre 1 y 32 participantes.'
        using errcode = '22023';
    end if;
  else
    if v_bracket_style = 'double' then
      v_has_third_place := false;
      v_grand_final_reset := coalesce(p_grand_final_reset, true);
      if v_entrant_count < 4 or v_entrant_count > 16 then
        raise exception 'Un torneo con doble eliminación requiere entre 4 y 16 participantes.'
          using errcode = '22023';
      end if;
    else
      v_has_third_place := coalesce(p_has_third_place, false);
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
  end if;

  -- Validar y reconstruir entrants en el servidor.
  -- En modo 'solo' no se repiten jugadores en el torneo;
  -- en modo 'team' se permite repetir jugadores entre equipos distintos,
  -- pero nunca dos veces dentro del mismo equipo.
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

        -- Acepta miembros del grupo (activos o archivados para históricos)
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
      group_id,
      event_id,
      name,
      game_name,
      game_key,
      mode,
      entry_type,
      status,
      seeding,
      bracket_style,
      has_third_place,
      grand_final_reset,
      bracket_size,
      total_rounds,
      entrants,
      champion_entrant_id,
      played_at,
      note,
      created_by_member_id,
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
      'single',
      false,
      false,
      null,
      null,
      v_clean_entrants,
      v_champion_id,
      v_played_at,
      v_note,
      v_creator_member_id,
      v_uid,
      v_creator_name
    )
    returning * into v_tournament;

    return to_jsonb(v_tournament);
  end if;

  -- ==========================================================================
  -- Caso B: modo 'bracket' (Eliminación simple o doble)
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
    group_id,
    event_id,
    name,
    game_name,
    game_key,
    mode,
    entry_type,
    status,
    seeding,
    bracket_style,
    has_third_place,
    grand_final_reset,
    bracket_size,
    total_rounds,
    entrants,
    champion_entrant_id,
    played_at,
    note,
    created_by_member_id,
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
    v_bracket_style,
    v_has_third_place,
    v_grand_final_reset,
    v_bracket_size,
    v_total_rounds,
    v_clean_entrants,
    null,
    v_played_at,
    v_note,
    v_creator_member_id,
    v_uid,
    v_creator_name
  )
  returning * into v_tournament;

  -- 1) Cruces de Winners Ronda 1 (marcando slot_*_is_bye; se propagan luego)
  for v_m_idx in 0..(v_r1_count - 1) loop
    v_pair_a := v_r1_a[v_m_idx + 1];
    v_pair_b := v_r1_b[v_m_idx + 1];

    insert into public.tournament_matches (
      tournament_id,
      group_id,
      bracket_side,
      round,
      match_index,
      entrant_a_id,
      entrant_b_id,
      slot_a_is_bye,
      slot_b_is_bye,
      is_bye,
      status
    )
    values (
      v_tournament.id,
      p_group_id,
      'winners',
      1,
      v_m_idx,
      v_pair_a,
      v_pair_b,
      (v_pair_a is null),
      (v_pair_b is null),
      false,
      'pending'
    );
  end loop;

  -- 2) Cruces de Winners Rondas 2..v_total_rounds
  for v_round in 2..v_total_rounds loop
    v_matches_in_round := v_bracket_size / (2 ^ v_round)::integer;
    for v_m_idx in 0..(v_matches_in_round - 1) loop
      insert into public.tournament_matches (
        tournament_id,
        group_id,
        bracket_side,
        round,
        match_index,
        status
      )
      values (
        v_tournament.id,
        p_group_id,
        'winners',
        v_round,
        v_m_idx,
        'pending'
      );
    end loop;
  end loop;

  -- 3) Partido por el 3° puesto (eliminación simple con >= 4 participantes)
  if v_bracket_style = 'single' and v_has_third_place and v_bracket_size >= 4 then
    insert into public.tournament_matches (
      tournament_id,
      group_id,
      bracket_side,
      round,
      match_index,
      status
    )
    values (
      v_tournament.id,
      p_group_id,
      'third_place',
      1,
      0,
      'pending'
    );
  end if;

  -- 4) Llave de Perdedores + Gran Final (doble eliminación)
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
          tournament_id,
          group_id,
          bracket_side,
          round,
          match_index,
          status
        )
        values (
          v_tournament.id,
          p_group_id,
          'losers',
          v_round,
          v_m_idx,
          'pending'
        );
      end loop;
    end loop;

    insert into public.tournament_matches (
      tournament_id,
      group_id,
      bracket_side,
      round,
      match_index,
      status
    )
    values (
      v_tournament.id,
      p_group_id,
      'grand_final',
      1,
      0,
      'pending'
    );
  end if;

  -- 5) Propagación determinista de todos los pases directos iniciales en cascada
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
) from public, anon;

grant execute on function public.create_tournament(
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
) to authenticated;

-- ============================================================================
-- 5. RPC: report_tournament_match (solo creador + candado torneo finalizado)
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
  v_tournament public.tournaments%rowtype;
  v_updated public.tournament_matches%rowtype;
  v_reset_match public.tournament_matches%rowtype;
  v_winner_id text;
  v_loser_id text;
  v_score_a text;
  v_score_b text;
  v_total_rounds integer;
  v_bracket_size integer;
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

  -- Candado de torneo finalizado: solo permite cargar 3° puesto si seguía pendiente
  if v_tournament.status = 'completed' then
    if not (
      v_match.bracket_side = 'third_place'
      and v_match.status = 'pending'
      and v_winner_id is not null
    ) then
      raise exception 'El torneo está finalizado. Reabrilo para editar resultados.'
        using errcode = '22023';
    end if;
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
            tournament_id,
            group_id,
            bracket_side,
            round,
            match_index,
            entrant_a_id,
            entrant_b_id,
            status
          )
          values (
            v_tournament.id,
            v_tournament.group_id,
            'grand_final_reset',
            1,
            0,
            v_match.entrant_a_id,
            v_match.entrant_b_id,
            'pending'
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
      score_a = v_score_a,
      score_b = v_score_b,
      status = 'completed',
      updated_at = now()
    where id = v_match.id
    returning * into v_updated;

    return to_jsonb(v_updated);
  end if;

  -- ==========================================================================
  -- Caso 4: Cruces de Winners y Losers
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
-- 6. Nueva RPC: reopen_tournament (solo creador, reabre la final decisiva)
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

  if v_tournament.mode <> 'bracket' then
    raise exception 'Solo los torneos con llave se pueden reabrir.'
      using errcode = '22023';
  end if;

  if v_tournament.status <> 'completed' then
    raise exception 'El torneo ya está en curso.'
      using errcode = '22023';
  end if;

  -- Localizar el cruce decisivo: grand_final_reset -> grand_final -> winners Final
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
      score_a = null,
      score_b = null,
      updated_at = now()
    where id = v_deciding_match_id;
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
-- 7. RPC: update_tournament_meta (solo creador; permitido incluso finalizado)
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

  if not public._is_tournament_creator(
    v_existing.group_id,
    v_existing.created_by_member_id,
    v_existing.created_by_user_id
  ) then
    raise exception 'Solo quien creó el torneo puede editarlo.'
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
-- 8. RPC: delete_tournament (exclusivamente creador del torneo)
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
  v_existing public.tournaments%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para eliminar un torneo.'
      using errcode = '42501';
  end if;

  if p_tournament_id is null then
    raise exception 'Falta indicar el torneo a eliminar.'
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

  if not public._is_tournament_creator(
    v_existing.group_id,
    v_existing.created_by_member_id,
    v_existing.created_by_user_id
  ) then
    raise exception 'Solo quien creó el torneo puede eliminarlo.'
      using errcode = '42501';
  end if;

  delete from public.tournaments
  where id = p_tournament_id;

  return true;
end;
$$;

revoke all on function public.delete_tournament(uuid) from public, anon;
grant execute on function public.delete_tournament(uuid) to authenticated;

commit;
