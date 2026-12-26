-- ============================================================================
-- SUM · Migración 008: Módulo Amigo Invisible
--       - Tablas: public.secret_santas, public.secret_santa_assignments (sin
--         policies directas), public.secret_santa_hints (pistas públicas)
--       - RPCs: create_secret_santa, get_my_secret_santa_assignment,
--         upsert_secret_santa_hint, delete_secret_santa
--       - Actualización de delete_group para limpiar secret_santas
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Tabla public.secret_santas (RLS activa, solo lectura directa para miembros)
-- ============================================================================

create table if not exists public.secret_santas (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id),
  event_id uuid null references public.group_events(id) on delete set null,
  title text not null check (char_length(trim(title)) > 0 and char_length(title) <= 100),
  budget_label text null check (budget_label is null or char_length(budget_label) <= 60),
  participants jsonb not null,
  exclusions jsonb not null default '[]'::jsonb,
  excluded_previous_id uuid null,
  created_by_user_id uuid null,
  created_by_name text not null,
  created_at timestamptz not null default now()
);

create index if not exists secret_santas_group_created_at_idx
  on public.secret_santas (group_id, created_at desc);

alter table public.secret_santas enable row level security;

revoke all on table public.secret_santas from public, anon, authenticated;
grant select on table public.secret_santas to authenticated;

drop policy if exists "Group members can view secret santas" on public.secret_santas;
create policy "Group members can view secret santas"
  on public.secret_santas
  for select
  to authenticated
  using (coalesce(public.is_group_member(group_id), false));

-- ============================================================================
-- 2. Tabla public.secret_santa_assignments
--    RLS activa SIN ninguna policy ni permiso directo (solo RPC security definer)
-- ============================================================================

create table if not exists public.secret_santa_assignments (
  secret_santa_id uuid not null references public.secret_santas(id) on delete cascade,
  giver_member_id uuid not null,
  receiver_member_id uuid not null,
  receiver_name text not null,
  primary key (secret_santa_id, giver_member_id),
  unique (secret_santa_id, receiver_member_id),
  check (giver_member_id <> receiver_member_id)
);

alter table public.secret_santa_assignments enable row level security;

revoke all on table public.secret_santa_assignments from public, anon, authenticated;

-- ============================================================================
-- 3. Tabla public.secret_santa_hints (pistas públicas para el grupo)
-- ============================================================================

create table if not exists public.secret_santa_hints (
  secret_santa_id uuid not null references public.secret_santas(id) on delete cascade,
  member_id uuid not null,
  hint_text text not null check (char_length(hint_text) <= 280),
  updated_at timestamptz not null default now(),
  primary key (secret_santa_id, member_id)
);

alter table public.secret_santa_hints enable row level security;

revoke all on table public.secret_santa_hints from public, anon, authenticated;
grant select on table public.secret_santa_hints to authenticated;

drop policy if exists "Group members can view secret santa hints" on public.secret_santa_hints;
create policy "Group members can view secret santa hints"
  on public.secret_santa_hints
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.secret_santas ss
      where ss.id = secret_santa_id
        and coalesce(public.is_group_member(ss.group_id), false)
    )
  );

-- ============================================================================
-- 4. RPC: create_secret_santa
--    Calcula una biyección válida aleatoria (MRV + backtracking acotado)
--    respetando exclusiones manuales bidireccionales y exclusión direccional
--    de la ronda anterior, inserta atómicamente y devuelve solo secret_santas.
-- ============================================================================

create or replace function public.create_secret_santa(
  p_group_id uuid,
  p_title text,
  p_participant_ids uuid[],
  p_excluded_pairs jsonb default '[]'::jsonb,
  p_exclude_previous_id uuid default null,
  p_budget_label text default null,
  p_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_title text;
  v_budget text;
  v_unique_ids uuid[];
  v_requested_count integer;
  v_valid_count integer;
  v_member_ids uuid[];
  v_member_names text[];
  v_n integer;
  v_forbidden boolean[];
  v_exclusions jsonb := '[]'::jsonb;
  v_excluded_prev_id uuid := null;
  v_pair jsonb;
  v_a_id uuid;
  v_b_id uuid;
  v_a_idx integer;
  v_b_idx integer;
  v_prev_row record;
  v_i integer;
  v_j integer;
  v_attempt integer;
  v_assign integer[];
  v_used boolean[];
  v_found boolean := false;
  v_best_giver integer;
  v_best_deg integer;
  v_deg integer;
  v_tie_count integer;
  v_candidates integer[];
  v_pick_idx integer;
  v_chosen_r integer;
  v_assigned_count integer;
  -- Backtracking iterativo acotado
  v_bt_depth integer;
  v_bt_givers integer[];
  v_bt_cand_lists text[];
  v_bt_cand_pos integer[];
  v_bt_steps integer;
  v_bt_cands integer[];
  v_bt_next_r integer;
  v_creator_name text;
  v_participants jsonb;
  v_game public.secret_santas%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para crear un Amigo Invisible.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_member(p_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) = 0 then
    raise exception 'Escribí un título para el juego.'
      using errcode = '22023';
  end if;
  if char_length(v_title) > 100 then
    raise exception 'El título no puede superar los 100 caracteres.'
      using errcode = '22023';
  end if;

  v_budget := nullif(btrim(coalesce(p_budget_label, '')), '');
  if v_budget is not null and char_length(v_budget) > 60 then
    raise exception 'El presupuesto no puede superar los 60 caracteres.'
      using errcode = '22023';
  end if;

  if p_event_id is not null and not exists (
    select 1
    from public.group_events ge
    where ge.id = p_event_id
      and ge.group_id = p_group_id
  ) then
    raise exception 'El evento seleccionado no pertenece a este grupo.'
      using errcode = '22023';
  end if;

  if p_participant_ids is null or array_length(p_participant_ids, 1) is null then
    raise exception 'Se necesitan al menos 3 participantes.'
      using errcode = '22023';
  end if;

  select array_agg(distinct pid)
  into v_unique_ids
  from unnest(p_participant_ids) as pid
  where pid is not null;

  v_requested_count := coalesce(array_length(v_unique_ids, 1), 0);
  if v_requested_count < 3 then
    raise exception 'Se necesitan al menos 3 participantes.'
      using errcode = '22023';
  end if;

  select
    count(*),
    array_agg(gm.id order by lower(gm.display_name), gm.display_name, gm.id),
    array_agg(gm.display_name order by lower(gm.display_name), gm.display_name, gm.id)
  into v_valid_count, v_member_ids, v_member_names
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.status = 'active'
    and gm.id = any(v_unique_ids);

  if v_valid_count <> v_requested_count then
    raise exception 'Todos los participantes deben ser integrantes activos del grupo.'
      using errcode = '22023';
  end if;

  v_n := v_valid_count;

  -- Matriz de pares prohibidos (v_n x v_n) indexada 1..(v_n * v_n)
  v_forbidden := array_fill(false, array[v_n * v_n]);

  -- Nadie se saca a sí mismo
  for v_i in 1..v_n loop
    v_forbidden[(v_i - 1) * v_n + v_i] := true;
  end loop;

  -- Exclusiones manuales (bidireccionales)
  if p_excluded_pairs is not null and jsonb_typeof(p_excluded_pairs) = 'array' then
    for v_pair in
      select value from jsonb_array_elements(p_excluded_pairs)
    loop
      if jsonb_typeof(v_pair) <> 'object' then
        continue;
      end if;
      if not (v_pair ? 'a_member_id') or not (v_pair ? 'b_member_id') then
        continue;
      end if;
      if (v_pair ->> 'a_member_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or (v_pair ->> 'b_member_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        continue;
      end if;

      v_a_id := (v_pair ->> 'a_member_id')::uuid;
      v_b_id := (v_pair ->> 'b_member_id')::uuid;
      if v_a_id = v_b_id then
        continue;
      end if;

      v_a_idx := array_position(v_member_ids, v_a_id);
      v_b_idx := array_position(v_member_ids, v_b_id);

      if v_a_idx is not null and v_b_idx is not null then
        if not v_forbidden[(v_a_idx - 1) * v_n + v_b_idx]
           or not v_forbidden[(v_b_idx - 1) * v_n + v_a_idx] then
          v_forbidden[(v_a_idx - 1) * v_n + v_b_idx] := true;
          v_forbidden[(v_b_idx - 1) * v_n + v_a_idx] := true;
          if v_a_idx < v_b_idx then
            v_exclusions := v_exclusions || jsonb_build_array(
              jsonb_build_object(
                'a_member_id', v_a_id,
                'b_member_id', v_b_id
              )
            );
          else
            v_exclusions := v_exclusions || jsonb_build_array(
              jsonb_build_object(
                'a_member_id', v_b_id,
                'b_member_id', v_a_id
              )
            );
          end if;
        end if;
      end if;
    end loop;
  end if;

  -- Exclusión direccional de una ronda anterior del mismo grupo
  if p_exclude_previous_id is not null then
    select ss.id
    into v_excluded_prev_id
    from public.secret_santas ss
    where ss.id = p_exclude_previous_id
      and ss.group_id = p_group_id;

    if v_excluded_prev_id is null then
      raise exception 'El juego anterior seleccionado no pertenece a este grupo.'
        using errcode = '22023';
    end if;

    for v_prev_row in
      select ssa.giver_member_id, ssa.receiver_member_id
      from public.secret_santa_assignments ssa
      where ssa.secret_santa_id = v_excluded_prev_id
    loop
      v_a_idx := array_position(v_member_ids, v_prev_row.giver_member_id);
      v_b_idx := array_position(v_member_ids, v_prev_row.receiver_member_id);
      if v_a_idx is not null and v_b_idx is not null then
        v_forbidden[(v_a_idx - 1) * v_n + v_b_idx] := true;
      end if;
    end loop;
  end if;

  -- Verificación rápida: cada persona debe poder regalar a alguien y recibir de alguien
  for v_i in 1..v_n loop
    v_deg := 0;
    for v_j in 1..v_n loop
      if not v_forbidden[(v_i - 1) * v_n + v_j] then
        v_deg := v_deg + 1;
      end if;
    end loop;
    if v_deg = 0 then
      raise exception 'No hay una combinación válida con esas exclusiones. Quitá alguna e intentá de nuevo.'
        using errcode = '22023';
    end if;

    v_deg := 0;
    for v_j in 1..v_n loop
      if not v_forbidden[(v_j - 1) * v_n + v_i] then
        v_deg := v_deg + 1;
      end if;
    end loop;
    if v_deg = 0 then
      raise exception 'No hay una combinación válida con esas exclusiones. Quitá alguna e intentá de nuevo.'
        using errcode = '22023';
    end if;
  end loop;

  -- Fase 1: reintentos rápidos aleatorios con heurística MRV
  for v_attempt in 1..60 loop
    v_assign := array_fill(0, array[v_n]);
    v_used := array_fill(false, array[v_n]);
    v_assigned_count := 0;

    while v_assigned_count < v_n loop
      v_best_giver := 0;
      v_best_deg := v_n + 1;
      v_tie_count := 0;

      for v_i in 1..v_n loop
        if v_assign[v_i] <> 0 then
          continue;
        end if;

        v_deg := 0;
        for v_j in 1..v_n loop
          if not v_used[v_j] and not v_forbidden[(v_i - 1) * v_n + v_j] then
            v_deg := v_deg + 1;
          end if;
        end loop;

        if v_deg = 0 then
          v_best_deg := 0;
          exit;
        end if;

        if v_deg < v_best_deg then
          v_best_deg := v_deg;
          v_best_giver := v_i;
          v_tie_count := 1;
        elsif v_deg = v_best_deg then
          v_tie_count := v_tie_count + 1;
          if random() < (1.0 / v_tie_count) then
            v_best_giver := v_i;
          end if;
        end if;
      end loop;

      if v_best_deg = 0 or v_best_giver = 0 then
        exit;
      end if;

      v_candidates := '{}'::integer[];
      for v_j in 1..v_n loop
        if not v_used[v_j] and not v_forbidden[(v_best_giver - 1) * v_n + v_j] then
          v_candidates := array_append(v_candidates, v_j);
        end if;
      end loop;

      v_pick_idx := floor(random() * array_length(v_candidates, 1))::integer + 1;
      v_chosen_r := v_candidates[v_pick_idx];
      v_assign[v_best_giver] := v_chosen_r;
      v_used[v_chosen_r] := true;
      v_assigned_count := v_assigned_count + 1;
    end loop;

    if v_assigned_count = v_n then
      v_found := true;
      exit;
    end if;
  end loop;

  -- Fase 2: backtracking iterativo acotado con MRV y orden aleatorio de candidatos
  if not v_found then
    v_assign := array_fill(0, array[v_n]);
    v_used := array_fill(false, array[v_n]);
    v_bt_givers := array_fill(0, array[v_n]);
    v_bt_cand_lists := array_fill(''::text, array[v_n]);
    v_bt_cand_pos := array_fill(0, array[v_n]);
    v_bt_depth := 0;
    v_bt_steps := 0;

    while v_bt_steps < 5000 loop
      v_bt_steps := v_bt_steps + 1;

      if v_bt_depth = v_n then
        v_found := true;
        exit;
      end if;

      if v_bt_givers[v_bt_depth + 1] = 0 then
        -- Elegir próximo giver sin asignar por MRV
        v_best_giver := 0;
        v_best_deg := v_n + 1;

        for v_i in 1..v_n loop
          if v_assign[v_i] <> 0 then
            continue;
          end if;

          v_deg := 0;
          for v_j in 1..v_n loop
            if not v_used[v_j] and not v_forbidden[(v_i - 1) * v_n + v_j] then
              v_deg := v_deg + 1;
            end if;
          end loop;

          if v_deg = 0 then
            v_best_deg := 0;
            exit;
          end if;

          if v_deg < v_best_deg then
            v_best_deg := v_deg;
            v_best_giver := v_i;
          end if;
        end loop;

        if v_best_deg = 0 or v_best_giver = 0 then
          -- Retroceder
          if v_bt_depth = 0 then
            exit;
          end if;
          v_chosen_r := v_assign[v_bt_givers[v_bt_depth]];
          v_assign[v_bt_givers[v_bt_depth]] := 0;
          v_used[v_chosen_r] := false;
          v_bt_depth := v_bt_depth - 1;
          continue;
        end if;

        select array_agg(c order by random())
        into v_bt_cands
        from generate_series(1, v_n) as c
        where not v_used[c]
          and not v_forbidden[(v_best_giver - 1) * v_n + c];

        v_bt_givers[v_bt_depth + 1] := v_best_giver;
        v_bt_cand_lists[v_bt_depth + 1] := array_to_string(v_bt_cands, ',');
        v_bt_cand_pos[v_bt_depth + 1] := 1;
      end if;

      v_bt_cands := string_to_array(v_bt_cand_lists[v_bt_depth + 1], ',')::integer[];
      if v_bt_cand_pos[v_bt_depth + 1] > coalesce(array_length(v_bt_cands, 1), 0) then
        -- Agotados los candidatos en este nivel: limpiar y retroceder
        v_bt_givers[v_bt_depth + 1] := 0;
        v_bt_cand_lists[v_bt_depth + 1] := '';
        v_bt_cand_pos[v_bt_depth + 1] := 0;

        if v_bt_depth = 0 then
          exit;
        end if;

        v_chosen_r := v_assign[v_bt_givers[v_bt_depth]];
        v_assign[v_bt_givers[v_bt_depth]] := 0;
        v_used[v_chosen_r] := false;
        v_bt_depth := v_bt_depth - 1;
        continue;
      end if;

      v_bt_next_r := v_bt_cands[v_bt_cand_pos[v_bt_depth + 1]];
      v_bt_cand_pos[v_bt_depth + 1] := v_bt_cand_pos[v_bt_depth + 1] + 1;
      v_assign[v_bt_givers[v_bt_depth + 1]] := v_bt_next_r;
      v_used[v_bt_next_r] := true;
      v_bt_depth := v_bt_depth + 1;
    end loop;
  end if;

  if not v_found then
    raise exception 'No hay una combinación válida con esas exclusiones. Quitá alguna e intentá de nuevo.'
      using errcode = '22023';
  end if;

  select gm.display_name
  into v_creator_name
  from public.group_members gm
  where gm.group_id = p_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  v_creator_name := coalesce(nullif(btrim(v_creator_name), ''), 'Integrante');

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'member_id', v_member_ids[idx],
        'display_name', v_member_names[idx]
      )
      order by idx
    ),
    '[]'::jsonb
  )
  into v_participants
  from generate_series(1, v_n) as idx;

  insert into public.secret_santas (
    group_id,
    event_id,
    title,
    budget_label,
    participants,
    exclusions,
    excluded_previous_id,
    created_by_user_id,
    created_by_name
  )
  values (
    p_group_id,
    p_event_id,
    v_title,
    v_budget,
    v_participants,
    v_exclusions,
    v_excluded_prev_id,
    v_uid,
    v_creator_name
  )
  returning * into v_game;

  for v_i in 1..v_n loop
    insert into public.secret_santa_assignments (
      secret_santa_id,
      giver_member_id,
      receiver_member_id,
      receiver_name
    )
    values (
      v_game.id,
      v_member_ids[v_i],
      v_member_ids[v_assign[v_i]],
      v_member_names[v_assign[v_i]]
    );
  end loop;

  return to_jsonb(v_game);
end;
$$;

revoke all on function public.create_secret_santa(uuid, text, uuid[], jsonb, uuid, text, uuid) from public, anon;
grant execute on function public.create_secret_santa(uuid, text, uuid[], jsonb, uuid, text, uuid) to authenticated;

-- ============================================================================
-- 5. RPC: get_my_secret_santa_assignment
--    Devuelve solo la asignación del usuario actual (y la pista del destinatario),
--    o null si el usuario no participa en ese juego.
-- ============================================================================

create or replace function public.get_my_secret_santa_assignment(
  p_secret_santa_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_group_id uuid;
  v_my_member_id uuid;
  v_assignment public.secret_santa_assignments%rowtype;
  v_hint_text text;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para ver tu resultado.'
      using errcode = '42501';
  end if;

  if p_secret_santa_id is null then
    raise exception 'Falta indicar el juego.'
      using errcode = '22023';
  end if;

  select ss.group_id
  into v_group_id
  from public.secret_santas ss
  where ss.id = p_secret_santa_id;

  if v_group_id is null then
    raise exception 'No se encontró el juego.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  select gm.id
  into v_my_member_id
  from public.group_members gm
  where gm.group_id = v_group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  if v_my_member_id is null then
    return null;
  end if;

  select *
  into v_assignment
  from public.secret_santa_assignments ssa
  where ssa.secret_santa_id = p_secret_santa_id
    and ssa.giver_member_id = v_my_member_id;

  if not found then
    return null;
  end if;

  select ssh.hint_text
  into v_hint_text
  from public.secret_santa_hints ssh
  where ssh.secret_santa_id = p_secret_santa_id
    and ssh.member_id = v_assignment.receiver_member_id;

  return jsonb_build_object(
    'receiver_member_id', v_assignment.receiver_member_id,
    'receiver_name', v_assignment.receiver_name,
    'hint_text', v_hint_text
  );
end;
$$;

revoke all on function public.get_my_secret_santa_assignment(uuid) from public, anon;
grant execute on function public.get_my_secret_santa_assignment(uuid) to authenticated;

-- ============================================================================
-- 6. RPC: upsert_secret_santa_hint
--    Guarda o borra (si queda vacío) la pista pública del usuario actual.
-- ============================================================================

create or replace function public.upsert_secret_santa_hint(
  p_secret_santa_id uuid,
  p_hint_text text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.secret_santas%rowtype;
  v_my_member_id uuid;
  v_hint text;
  v_saved public.secret_santa_hints%rowtype;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para guardar tu pista.'
      using errcode = '42501';
  end if;

  if p_secret_santa_id is null then
    raise exception 'Falta indicar el juego.'
      using errcode = '22023';
  end if;

  select *
  into v_game
  from public.secret_santas ss
  where ss.id = p_secret_santa_id;

  if not found then
    raise exception 'No se encontró el juego.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_member(v_game.group_id), false) then
    raise exception 'No sos integrante activo de este grupo.'
      using errcode = '42501';
  end if;

  select gm.id
  into v_my_member_id
  from public.group_members gm
  where gm.group_id = v_game.group_id
    and gm.user_id = v_uid
    and gm.status = 'active'
  limit 1;

  if v_my_member_id is null or not exists (
    select 1
    from jsonb_array_elements(v_game.participants) as elem
    where (elem ->> 'member_id')::uuid = v_my_member_id
  ) then
    raise exception 'No participás en este juego.'
      using errcode = '42501';
  end if;

  v_hint := btrim(coalesce(p_hint_text, ''));
  if char_length(v_hint) > 280 then
    raise exception 'La pista no puede superar los 280 caracteres.'
      using errcode = '22023';
  end if;

  if char_length(v_hint) = 0 then
    delete from public.secret_santa_hints
    where secret_santa_id = p_secret_santa_id
      and member_id = v_my_member_id;
    return null;
  end if;

  insert into public.secret_santa_hints (
    secret_santa_id,
    member_id,
    hint_text,
    updated_at
  )
  values (
    p_secret_santa_id,
    v_my_member_id,
    v_hint,
    now()
  )
  on conflict (secret_santa_id, member_id)
  do update set
    hint_text = excluded.hint_text,
    updated_at = now()
  returning * into v_saved;

  return to_jsonb(v_saved);
end;
$$;

revoke all on function public.upsert_secret_santa_hint(uuid, text) from public, anon;
grant execute on function public.upsert_secret_santa_hint(uuid, text) to authenticated;

-- ============================================================================
-- 7. RPC: delete_secret_santa (solo admin del grupo)
-- ============================================================================

create or replace function public.delete_secret_santa(
  p_secret_santa_id uuid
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
    raise exception 'Tenés que iniciar sesión para eliminar el juego.'
      using errcode = '42501';
  end if;

  if p_secret_santa_id is null then
    raise exception 'Falta indicar el juego a eliminar.'
      using errcode = '22023';
  end if;

  select ss.group_id
  into v_group_id
  from public.secret_santas ss
  where ss.id = p_secret_santa_id
  for update;

  if v_group_id is null then
    raise exception 'No se encontró el juego.'
      using errcode = 'P0002';
  end if;

  if not coalesce(public.is_group_admin(v_group_id), false) then
    raise exception 'Solo un admin del grupo puede eliminar un Amigo Invisible.'
      using errcode = '42501';
  end if;

  delete from public.secret_santas
  where id = p_secret_santa_id;

  return true;
end;
$$;

revoke all on function public.delete_secret_santa(uuid) from public, anon;
grant execute on function public.delete_secret_santa(uuid) to authenticated;

-- ============================================================================
-- 8. Actualización de delete_group (misma firma) para borrar secret_santas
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

  delete from public.group_events
  where group_id = p_group_id;

  delete from public.settlements
  where group_id = p_group_id;

  delete from public.draws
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
