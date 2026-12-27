-- ============================================================================
-- SUM · Migración 013: Vincular invitado a integrante (solo admin)
--       - Helper: public.normalize_person_key(text)
--       - RPC 1: public.preview_link_guest_to_member(...)
--       - RPC 2: public.link_guest_to_member(...)
--       - Sin tablas nuevas (no requiere cambios en delete_group)
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Helper interno: normalize_person_key
--    trim, colapsa espacios múltiples, lower, quita tildes en vocales (ñ queda ñ)
-- ============================================================================

create or replace function public.normalize_person_key(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select translate(
    lower(regexp_replace(btrim(coalesce(p_text, '')), '\s+', ' ', 'g')),
    'áéíóúàèìòùäëïöüâêîôû',
    'aeiouaeiouaeiouaeiou'
  );
$$;

revoke all on function public.normalize_person_key(text) from public, anon, authenticated;

-- ============================================================================
-- 2. RPC: preview_link_guest_to_member (solo admin, solo lectura)
-- ============================================================================

create or replace function public.preview_link_guest_to_member(
  p_group_id uuid,
  p_guest_name text,
  p_member_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_guest_trimmed text;
  v_key text;
  v_member_name text;
  v_t record;
  v_m record;
  v_d record;
  v_ent jsonb;
  v_side jsonb;
  v_p jsonb;
  v_has_guest boolean;
  v_is_champion boolean;
  v_is_winner boolean;
  v_member_in_any boolean;
  v_member_in_same_entrant boolean;
  v_member_in_other_entrant boolean;
  v_ent_has_guest boolean;
  v_ent_has_member boolean;
  v_matched_names text[];
  v_name text;
  v_action text;
  v_skip_reason text;
  v_warn_multiple boolean;
  v_tournaments jsonb := '[]'::jsonb;
  v_matches jsonb := '[]'::jsonb;
  v_draws jsonb := '[]'::jsonb;
  v_tournaments_update integer := 0;
  v_tournaments_skipped integer := 0;
  v_matches_update integer := 0;
  v_matches_skipped integer := 0;
  v_draws_update integer := 0;
  v_draws_skipped integer := 0;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para vincular un invitado.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_admin(p_group_id), false) then
    raise exception 'Solo un admin del grupo puede vincular invitados.'
      using errcode = '42501';
  end if;

  v_guest_trimmed := btrim(coalesce(p_guest_name, ''));
  v_key := public.normalize_person_key(v_guest_trimmed);
  if char_length(v_key) = 0 then
    raise exception 'Falta indicar el nombre del invitado.'
      using errcode = '22023';
  end if;

  if p_member_id is null then
    raise exception 'Elegí un integrante activo del grupo.'
      using errcode = '22023';
  end if;

  select gm.display_name
  into v_member_name
  from public.group_members gm
  where gm.id = p_member_id
    and gm.group_id = p_group_id
    and gm.status = 'active';

  if v_member_name is null then
    raise exception 'El integrante elegido no está activo en este grupo.'
      using errcode = '22023';
  end if;

  -- 1) Torneos
  for v_t in
    select
      t.id,
      t.name,
      t.game_name,
      t.played_at,
      t.status,
      t.entry_type,
      t.entrants,
      t.champion_entrant_id
    from public.tournaments t
    where t.group_id = p_group_id
    order by t.played_at desc, t.created_at desc
  loop
    v_has_guest := false;
    v_is_champion := false;
    v_member_in_any := false;
    v_member_in_same_entrant := false;
    v_member_in_other_entrant := false;
    v_matched_names := '{}'::text[];

    if jsonb_typeof(v_t.entrants) = 'array' then
      for v_ent in
        select value from jsonb_array_elements(v_t.entrants)
      loop
        v_ent_has_guest := false;
        v_ent_has_member := false;

        if jsonb_typeof(v_ent -> 'players') = 'array' then
          for v_p in
            select value from jsonb_array_elements(v_ent -> 'players')
          loop
            if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null then
              if public.normalize_person_key(v_p ->> 'display_name') = v_key then
                v_ent_has_guest := true;
                v_name := btrim(coalesce(v_p ->> 'display_name', ''));
                if char_length(v_name) > 0 and not (v_name = any(v_matched_names)) then
                  v_matched_names := array_append(v_matched_names, v_name);
                end if;
              end if;
            elsif nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') = p_member_id::text then
              v_ent_has_member := true;
            end if;
          end loop;
        end if;

        if v_ent_has_member then
          v_member_in_any := true;
        end if;

        if v_ent_has_guest then
          v_has_guest := true;
          if v_t.champion_entrant_id is not null and (v_ent ->> 'id') = v_t.champion_entrant_id then
            v_is_champion := true;
          end if;
          if v_ent_has_member then
            v_member_in_same_entrant := true;
          end if;
        elsif v_ent_has_member then
          v_member_in_other_entrant := true;
        end if;
      end loop;
    end if;

    if v_has_guest then
      v_warn_multiple := false;
      if v_t.entry_type = 'solo' then
        if v_member_in_any then
          v_action := 'skip';
          v_skip_reason := 'already_in_tournament';
          v_tournaments_skipped := v_tournaments_skipped + 1;
        else
          v_action := 'update';
          v_skip_reason := null;
          v_tournaments_update := v_tournaments_update + 1;
        end if;
      else
        if v_member_in_same_entrant then
          v_action := 'skip';
          v_skip_reason := 'already_in_same_team';
          v_tournaments_skipped := v_tournaments_skipped + 1;
        else
          v_action := 'update';
          v_skip_reason := null;
          v_warn_multiple := v_member_in_other_entrant;
          v_tournaments_update := v_tournaments_update + 1;
        end if;
      end if;

      v_tournaments := v_tournaments || jsonb_build_array(
        jsonb_build_object(
          'id', v_t.id,
          'name', v_t.name,
          'game_name', v_t.game_name,
          'played_at', v_t.played_at,
          'status', v_t.status,
          'entry_type', v_t.entry_type,
          'matched_names', to_jsonb(v_matched_names),
          'is_champion', v_is_champion,
          'action', v_action,
          'skip_reason', v_skip_reason,
          'warn_multiple_teams', v_warn_multiple
        )
      );
    end if;
  end loop;

  -- 2) Partidas sueltas
  for v_m in
    select
      gm.id,
      gm.game_name,
      gm.format,
      gm.played_at,
      gm.outcome,
      gm.sides
    from public.game_matches gm
    where gm.group_id = p_group_id
    order by gm.played_at desc, gm.created_at desc
  loop
    v_has_guest := false;
    v_member_in_any := false;
    v_matched_names := '{}'::text[];

    if jsonb_typeof(v_m.sides) = 'array' then
      for v_side in
        select value from jsonb_array_elements(v_m.sides)
      loop
        if jsonb_typeof(v_side -> 'players') = 'array' then
          for v_p in
            select value from jsonb_array_elements(v_side -> 'players')
          loop
            if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null then
              if public.normalize_person_key(v_p ->> 'display_name') = v_key then
                v_has_guest := true;
                v_name := btrim(coalesce(v_p ->> 'display_name', ''));
                if char_length(v_name) > 0 and not (v_name = any(v_matched_names)) then
                  v_matched_names := array_append(v_matched_names, v_name);
                end if;
              end if;
            elsif nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') = p_member_id::text then
              v_member_in_any := true;
            end if;
          end loop;
        end if;
      end loop;
    end if;

    if v_has_guest then
      if v_member_in_any then
        v_action := 'skip';
        v_skip_reason := 'already_in_match';
        v_matches_skipped := v_matches_skipped + 1;
      else
        v_action := 'update';
        v_skip_reason := null;
        v_matches_update := v_matches_update + 1;
      end if;

      v_matches := v_matches || jsonb_build_array(
        jsonb_build_object(
          'id', v_m.id,
          'game_name', v_m.game_name,
          'format', v_m.format,
          'played_at', v_m.played_at,
          'outcome', v_m.outcome,
          'matched_names', to_jsonb(v_matched_names),
          'action', v_action,
          'skip_reason', v_skip_reason
        )
      );
    end if;
  end loop;

  -- 3) Sorteos (solo draw_type = 'members'; ignorar 'items')
  for v_d in
    select
      d.id,
      d.title,
      d.created_at,
      d.participants,
      d.winners
    from public.draws d
    where d.group_id = p_group_id
      and d.draw_type = 'members'
    order by d.created_at desc
  loop
    v_has_guest := false;
    v_is_winner := false;
    v_member_in_any := false;
    v_matched_names := '{}'::text[];

    if jsonb_typeof(v_d.participants) = 'array' then
      for v_p in
        select value from jsonb_array_elements(v_d.participants)
      loop
        if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null then
          if public.normalize_person_key(v_p ->> 'display_name') = v_key then
            v_has_guest := true;
            v_name := btrim(coalesce(v_p ->> 'display_name', ''));
            if char_length(v_name) > 0 and not (v_name = any(v_matched_names)) then
              v_matched_names := array_append(v_matched_names, v_name);
            end if;
          end if;
        elsif nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') = p_member_id::text then
          v_member_in_any := true;
        end if;
      end loop;
    end if;

    if jsonb_typeof(v_d.winners) = 'array' then
      for v_p in
        select value from jsonb_array_elements(v_d.winners)
      loop
        if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null
           and public.normalize_person_key(v_p ->> 'display_name') = v_key then
          v_is_winner := true;
          v_has_guest := true;
          v_name := btrim(coalesce(v_p ->> 'display_name', ''));
          if char_length(v_name) > 0 and not (v_name = any(v_matched_names)) then
            v_matched_names := array_append(v_matched_names, v_name);
          end if;
        end if;
      end loop;
    end if;

    if v_has_guest then
      if v_member_in_any then
        v_action := 'skip';
        v_skip_reason := 'already_in_draw';
        v_draws_skipped := v_draws_skipped + 1;
      else
        v_action := 'update';
        v_skip_reason := null;
        v_draws_update := v_draws_update + 1;
      end if;

      v_draws := v_draws || jsonb_build_array(
        jsonb_build_object(
          'id', v_d.id,
          'title', v_d.title,
          'created_at', v_d.created_at,
          'is_winner', v_is_winner,
          'matched_names', to_jsonb(v_matched_names),
          'action', v_action,
          'skip_reason', v_skip_reason
        )
      );
    end if;
  end loop;

  return jsonb_build_object(
    'target_member', jsonb_build_object(
      'id', p_member_id,
      'display_name', v_member_name
    ),
    'guest_name', v_guest_trimmed,
    'guest_key', v_key,
    'summary', jsonb_build_object(
      'update_total', v_tournaments_update + v_matches_update + v_draws_update,
      'skipped_total', v_tournaments_skipped + v_matches_skipped + v_draws_skipped,
      'tournaments_update', v_tournaments_update,
      'tournaments_skipped', v_tournaments_skipped,
      'matches_update', v_matches_update,
      'matches_skipped', v_matches_skipped,
      'draws_update', v_draws_update,
      'draws_skipped', v_draws_skipped
    ),
    'tournaments', v_tournaments,
    'matches', v_matches,
    'draws', v_draws
  );
end;
$$;

revoke all on function public.preview_link_guest_to_member(uuid, text, uuid) from public, anon;
grant execute on function public.preview_link_guest_to_member(uuid, text, uuid) to authenticated;

-- ============================================================================
-- 3. RPC: link_guest_to_member (solo admin, transacción atómica)
-- ============================================================================

create or replace function public.link_guest_to_member(
  p_group_id uuid,
  p_guest_name text,
  p_member_id uuid,
  p_expected_update_total integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_guest_trimmed text;
  v_key text;
  v_member_name text;
  v_t record;
  v_m record;
  v_d record;
  v_ent jsonb;
  v_side jsonb;
  v_p jsonb;
  v_has_guest boolean;
  v_member_in_any boolean;
  v_member_in_same_entrant boolean;
  v_ent_has_guest boolean;
  v_ent_has_member boolean;
  v_tournament_ids_to_update uuid[] := '{}'::uuid[];
  v_match_ids_to_update uuid[] := '{}'::uuid[];
  v_draw_ids_to_update uuid[] := '{}'::uuid[];
  v_tournaments_update integer := 0;
  v_tournaments_skipped integer := 0;
  v_matches_update integer := 0;
  v_matches_skipped integer := 0;
  v_draws_update integer := 0;
  v_draws_skipped integer := 0;
  v_update_total integer := 0;
  v_new_entrants jsonb;
  v_new_sides jsonb;
  v_new_participants jsonb;
  v_new_winners jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión para vincular un invitado.'
      using errcode = '42501';
  end if;

  if p_group_id is null or not coalesce(public.is_group_admin(p_group_id), false) then
    raise exception 'Solo un admin del grupo puede vincular invitados.'
      using errcode = '42501';
  end if;

  v_guest_trimmed := btrim(coalesce(p_guest_name, ''));
  v_key := public.normalize_person_key(v_guest_trimmed);
  if char_length(v_key) = 0 then
    raise exception 'Falta indicar el nombre del invitado.'
      using errcode = '22023';
  end if;

  if p_member_id is null then
    raise exception 'Elegí un integrante activo del grupo.'
      using errcode = '22023';
  end if;

  select gm.display_name
  into v_member_name
  from public.group_members gm
  where gm.id = p_member_id
    and gm.group_id = p_group_id
    and gm.status = 'active';

  if v_member_name is null then
    raise exception 'El integrante elegido no está activo en este grupo.'
      using errcode = '22023';
  end if;

  -- Fase 1: Bloquear y clasificar registros con las mismas reglas que la vista previa

  -- 1) Torneos
  for v_t in
    select t.id, t.entry_type, t.entrants
    from public.tournaments t
    where t.group_id = p_group_id
    order by t.id
    for update
  loop
    v_has_guest := false;
    v_member_in_any := false;
    v_member_in_same_entrant := false;

    if jsonb_typeof(v_t.entrants) = 'array' then
      for v_ent in
        select value from jsonb_array_elements(v_t.entrants)
      loop
        v_ent_has_guest := false;
        v_ent_has_member := false;

        if jsonb_typeof(v_ent -> 'players') = 'array' then
          for v_p in
            select value from jsonb_array_elements(v_ent -> 'players')
          loop
            if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null then
              if public.normalize_person_key(v_p ->> 'display_name') = v_key then
                v_ent_has_guest := true;
              end if;
            elsif nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') = p_member_id::text then
              v_ent_has_member := true;
            end if;
          end loop;
        end if;

        if v_ent_has_member then
          v_member_in_any := true;
        end if;

        if v_ent_has_guest then
          v_has_guest := true;
          if v_ent_has_member then
            v_member_in_same_entrant := true;
          end if;
        end if;
      end loop;
    end if;

    if v_has_guest then
      if (v_t.entry_type = 'solo' and v_member_in_any)
         or (v_t.entry_type = 'team' and v_member_in_same_entrant) then
        v_tournaments_skipped := v_tournaments_skipped + 1;
      else
        v_tournaments_update := v_tournaments_update + 1;
        v_tournament_ids_to_update := array_append(v_tournament_ids_to_update, v_t.id);
      end if;
    end if;
  end loop;

  -- 2) Partidas sueltas
  for v_m in
    select gm.id, gm.sides
    from public.game_matches gm
    where gm.group_id = p_group_id
    order by gm.id
    for update
  loop
    v_has_guest := false;
    v_member_in_any := false;

    if jsonb_typeof(v_m.sides) = 'array' then
      for v_side in
        select value from jsonb_array_elements(v_m.sides)
      loop
        if jsonb_typeof(v_side -> 'players') = 'array' then
          for v_p in
            select value from jsonb_array_elements(v_side -> 'players')
          loop
            if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null then
              if public.normalize_person_key(v_p ->> 'display_name') = v_key then
                v_has_guest := true;
              end if;
            elsif nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') = p_member_id::text then
              v_member_in_any := true;
            end if;
          end loop;
        end if;
      end loop;
    end if;

    if v_has_guest then
      if v_member_in_any then
        v_matches_skipped := v_matches_skipped + 1;
      else
        v_matches_update := v_matches_update + 1;
        v_match_ids_to_update := array_append(v_match_ids_to_update, v_m.id);
      end if;
    end if;
  end loop;

  -- 3) Sorteos (draw_type = 'members')
  for v_d in
    select d.id, d.participants, d.winners
    from public.draws d
    where d.group_id = p_group_id
      and d.draw_type = 'members'
    order by d.id
    for update
  loop
    v_has_guest := false;
    v_member_in_any := false;

    if jsonb_typeof(v_d.participants) = 'array' then
      for v_p in
        select value from jsonb_array_elements(v_d.participants)
      loop
        if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null then
          if public.normalize_person_key(v_p ->> 'display_name') = v_key then
            v_has_guest := true;
          end if;
        elsif nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') = p_member_id::text then
          v_member_in_any := true;
        end if;
      end loop;
    end if;

    if jsonb_typeof(v_d.winners) = 'array' then
      for v_p in
        select value from jsonb_array_elements(v_d.winners)
      loop
        if nullif(btrim(coalesce(v_p ->> 'member_id', '')), '') is null
           and public.normalize_person_key(v_p ->> 'display_name') = v_key then
          v_has_guest := true;
        end if;
      end loop;
    end if;

    if v_has_guest then
      if v_member_in_any then
        v_draws_skipped := v_draws_skipped + 1;
      else
        v_draws_update := v_draws_update + 1;
        v_draw_ids_to_update := array_append(v_draw_ids_to_update, v_d.id);
      end if;
    end if;
  end loop;

  v_update_total := v_tournaments_update + v_matches_update + v_draws_update;

  -- Control de concurrencia contra la vista previa confirmada
  if p_expected_update_total is not null and v_update_total <> p_expected_update_total then
    raise exception 'Los registros cambiaron. Volvé a revisar la vista previa antes de confirmar.'
      using errcode = '40001';
  end if;

  -- Fase 2: Aplicar actualizaciones preservando orden exacto (with ordinality)

  -- 2.1) Actualizar tournaments.entrants
  for v_t in
    select t.id, t.entrants
    from public.tournaments t
    where t.id = any(v_tournament_ids_to_update)
  loop
    select coalesce(
      jsonb_agg(
        jsonb_set(
          ent.val,
          '{players}',
          coalesce(
            (
              select jsonb_agg(
                case
                  when nullif(btrim(coalesce(pl.val ->> 'member_id', '')), '') is null
                       and public.normalize_person_key(pl.val ->> 'display_name') = v_key
                  then jsonb_build_object(
                    'member_id', p_member_id,
                    'display_name', v_member_name
                  )
                  else pl.val
                end
                order by pl.ord
              )
              from jsonb_array_elements(ent.val -> 'players') with ordinality as pl(val, ord)
            ),
            '[]'::jsonb
          )
        )
        order by ent.ord
      ),
      '[]'::jsonb
    )
    into v_new_entrants
    from jsonb_array_elements(v_t.entrants) with ordinality as ent(val, ord);

    update public.tournaments
    set
      entrants = v_new_entrants,
      updated_at = now()
    where id = v_t.id;
  end loop;

  -- 2.2) Actualizar game_matches.sides
  for v_m in
    select gm.id, gm.sides
    from public.game_matches gm
    where gm.id = any(v_match_ids_to_update)
  loop
    select coalesce(
      jsonb_agg(
        jsonb_set(
          sd.val,
          '{players}',
          coalesce(
            (
              select jsonb_agg(
                case
                  when nullif(btrim(coalesce(pl.val ->> 'member_id', '')), '') is null
                       and public.normalize_person_key(pl.val ->> 'display_name') = v_key
                  then jsonb_build_object(
                    'member_id', p_member_id,
                    'display_name', v_member_name
                  )
                  else pl.val
                end
                order by pl.ord
              )
              from jsonb_array_elements(sd.val -> 'players') with ordinality as pl(val, ord)
            ),
            '[]'::jsonb
          )
        )
        order by sd.ord
      ),
      '[]'::jsonb
    )
    into v_new_sides
    from jsonb_array_elements(v_m.sides) with ordinality as sd(val, ord);

    update public.game_matches
    set
      sides = v_new_sides,
      updated_at = now()
    where id = v_m.id;
  end loop;

  -- 2.3) Actualizar draws.participants y draws.winners (solo draw_type = 'members')
  for v_d in
    select d.id, d.participants, d.winners
    from public.draws d
    where d.id = any(v_draw_ids_to_update)
  loop
    select coalesce(
      jsonb_agg(
        case
          when nullif(btrim(coalesce(el.val ->> 'member_id', '')), '') is null
               and public.normalize_person_key(el.val ->> 'display_name') = v_key
          then jsonb_build_object(
            'member_id', p_member_id,
            'display_name', v_member_name
          )
          else el.val
        end
        order by el.ord
      ),
      '[]'::jsonb
    )
    into v_new_participants
    from jsonb_array_elements(v_d.participants) with ordinality as el(val, ord);

    select coalesce(
      jsonb_agg(
        case
          when nullif(btrim(coalesce(el.val ->> 'member_id', '')), '') is null
               and public.normalize_person_key(el.val ->> 'display_name') = v_key
          then jsonb_build_object(
            'member_id', p_member_id,
            'display_name', v_member_name
          )
          else el.val
        end
        order by el.ord
      ),
      '[]'::jsonb
    )
    into v_new_winners
    from jsonb_array_elements(v_d.winners) with ordinality as el(val, ord);

    update public.draws
    set
      participants = v_new_participants,
      winners = v_new_winners
    where id = v_d.id;
  end loop;

  return jsonb_build_object(
    'updated_total', v_update_total,
    'skipped_total', v_tournaments_skipped + v_matches_skipped + v_draws_skipped,
    'tournaments_update', v_tournaments_update,
    'tournaments_skipped', v_tournaments_skipped,
    'matches_update', v_matches_update,
    'matches_skipped', v_matches_skipped,
    'draws_update', v_draws_update,
    'draws_skipped', v_draws_skipped
  );
end;
$$;

revoke all on function public.link_guest_to_member(uuid, text, uuid, integer) from public, anon;
grant execute on function public.link_guest_to_member(uuid, text, uuid, integer) to authenticated;

commit;
