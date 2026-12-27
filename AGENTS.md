<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

<!-- BEGIN:nextjs-agent-feedback -->

## Report Next.js feedback

The project owner enabled `experimental.agentFeedback`, authorizing this feedback pass. When enabled, `next dev` writes this block and restores it if removed. Commit `AGENTS.md` with your work to keep the tree clean.

During the current user request, retain anonymized facts as feedback candidates for meaningful or recurring Next.js issues:

- Crashes, hangs, OOMs, or unexpected slowness
- Incorrect behavior, output, errors, or diagnostics
- Missing, unclear, or conflicting documentation
- Unexpected CLI, codemod, Skill, or upgrade behavior and non-obvious workarounds

Continue the current user request without reporting immediately. Routine debugging is not feedback. Verify changes before retaining them as feedback candidates. Never retain code, logs, paths, URLs, secrets, personal information, or project-specific data.

Retain qualifying friction even if it is later fixed or worked around; record the final outcome during the reporting pass.

Before the final response, run one reporting pass. If candidates remain, run `npx --no-install next internal agent-feedback-instructions` once from the directory whose `package.json` declares `next` without piping or truncating its output. Follow its output or error guidance. If a network sandbox blocks it, retry with network access; if it still returns no output, continue normally.

<!-- END:nextjs-agent-feedback -->

# Contexto técnico y de producto: SUM

## Visión del producto
SUM es una app web mobile-first que funciona como asistente de actividades para grupos persistentes (coordinación de salidas, viajes, eventos o proyectos recurrentes con fricción mínima desde un link).
- `/g/[id]` es el hub persistente del grupo con barra inferior fija de 3 tabs (**Inicio · Actividades · Grupo**), pensado para sumar módulos de actividades sin romper la navegación.
- Módulos activos: **Gastos** (split igual/exacto, fórmulas inline, propina +10%, fijar y repartir resto, eventos opcionales en Movimientos sobre la tabla `group_events`, saldos mínimos globales y liquidaciones), **Sorteos** (integrantes + invitados sueltos sin asiento o modo Opciones libres, ruleta SVG pura o revelación rápida en overlay fijo `fixed inset-0`, exclusión de ganadores previos e historial compartible), **Amigo Invisible** (emparejamiento privado vía RPC con exclusiones manuales bidireccionales y de ronda previa direccional, revelación individual y pistas públicas del grupo) y **Juegos** (torneos de eliminación simple estilo Challonge o carga rápida `Solo campeón`, ranking objetivo únicamente por `Títulos` sin sistema de puntos, y partidas sueltas `1v1` / `Equipos` / `Todos` con invitados y empates).
- Idioma de UI y copy: español rioplatense.

## Stack y entorno
- Ruta local: F:\dev\sum (Windows)
- Next.js 16.5.3 (App Router directo en `app/`, SIN `src/`), Turbopack, Cache Components habilitado, TypeScript, Tailwind CSS.
- Regla crítica de build en Next.js 16.5.3: cualquier Client Component que use `useParams()`, `usePathname()` o `useSearchParams()` DEBE estar envuelto en `<Suspense>` (sin eso pasa `next dev`, pero falla `next build` en Vercel).
- Cliente DB: `@supabase/supabase-js` en `lib/supabase.ts` (`supabase`, `ensureAnonymousSession`, `linkWithGoogle`, `signInWithGoogle`, `signOut`).
- Deploy: repo privado GitHub `fraancoriveraa-lang/SUM` (rama `main`) conectado a Vercel.
- Los warnings `ERESOLVE` de ESLint 10 en `npm install` son conocidos y no bloquean el build: no tocar dependencias de `eslint`.

## Variables de entorno (.env.local y Vercel)
- `NEXT_PUBLIC_SUPABASE_URL` (URL base del proyecto, sin `/rest/v1/`)
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` (publishable key)
- NO renombrar estas variables, NO leer ni commitear `.env.local`, NO exponer claves secretas / `service_role`.

## Arquitectura modular y rutas
- `/`: inicio con lista de grupos (si ya tiene 1+, "Mis grupos" arriba sin código de moneda ni código de invitación y "+ Crear grupo" colapsado abajo) y acceso opcional con Google.
- `/auth/callback`: retorno de Google OAuth (PKCE/linkIdentity).
- `/u/[code]`: invitación con freno anti-duplicados priorizando reclamar asientos libres.
- `/g/[id]/layout.tsx` + `components/group/GroupContext.tsx`: shell persistente con estado compartido del grupo (encabezado limpio con nombre y cantidad de integrantes, sin código de moneda ni código de invitación — el código queda en `Grupo`) y barra inferior fija de 3 tabs (**Inicio · Actividades · Grupo**).
  - `/g/[id]` (**Inicio**): jerarquía adaptativa automática según uso real del grupo (manteniendo siempre **un único botón sólido en `--accent`** por pantalla y sin código de grupo ni `ARS`):
    - Si hay eventos activos (`En curso` / `Próximo`): **Eventos** (`+ Nuevo`) arriba en cards de 2 líneas.
    - Si hay deudas pendientes: **Cuentas** protagonista (`Tu saldo`, `N por saldar`, `+ Gasto` en `--accent`, `Movimientos | Saldos`) → **Juegos** / **Sorteos** / **Amigo Invisible** (solo con datos) → **Invitación**.
    - Si no hay deudas pero sí actividad en Juegos: **Juegos** protagonista (torneo activo o último + mini top 3 de `Títulos` + `+ Torneo` en `--accent`) → fila liviana `Cuentas · Todo saldado/Sin gastos` → **Sorteos** / **Amigo Invisible** → **Invitación**.
    - Si no hay deudas ni Juegos pero sí gastos: **Cuentas** (`Todo saldado`, `+ Gasto` en `--accent`) → **Sorteos** / **Amigo Invisible** → **Invitación**.
    - Si es un grupo nuevo con todo en 0 (`isFreshGroup`): bloque liviano con 4 accesos (`+ Gasto`, `+ Torneo`, `+ Sorteo`, `+ Evento`) → **Invitación**.
    - Al final (si no es `isFreshGroup`): **Eventos anteriores** (o **Eventos** + `+ Nuevo` si no hubo activos) en filas planas abiertas (top 3 + `Ver N más`), o card punteada `+ Creá tu primer evento` si hay 0 eventos.
  - `/g/[id]/eventos/[eventId]` (**Evento**): vista propia del evento (marca `Inicio` como activa) con encabezado editable/eliminable (conteo de gastos, sorteos, Amigo Invisible, torneos y partidas), gastos del evento con `+ Gasto` preseleccionado y `Resumen del evento` colapsado, tarjetas condicionales de **Amigo Invisible**, **Sorteos** y **Juegos** (torneos + partidas) vinculados, y accesos rápidos `+ Torneo` / `+ Partida` / `+ Sorteo` / `+ Amigo Invisible` con `eventId` preseleccionado.
  - `/g/[id]/actividades` (**Actividades**): catálogo de herramientas del grupo (**Gastos** con estado de pendientes o `"Todo saldado"`, línea discreta del evento activo más prioritario sin total histórico, **Sorteos**, **Amigo Invisible** y **Juegos**).
  - `/g/[id]/gastos`: módulo de gastos (`components/expenses/`) con sub-tabs **Movimientos | Saldos** (eventos opcionales en acordeones dentro de `Movimientos` sobre `group_events` con rango opcional `event_date`..`end_date`, link `Ver evento` hacia `/g/[id]/eventos/[eventId]`, jerarquía visual destacada para eventos activos `'ongoing'`/`'upcoming'` y compacta para `'past'`/`'undated'`/`Sin evento`, y bloque colapsable `Resumen del evento` de `Pagó` / `Su parte`; `Saldos` siempre global con etiqueta discreta de moneda `Moneda: ARS`, `Por saldar`, lista limpia de `Saldos` y acordeones colapsados por defecto `Pagos registrados` y `Resumen histórico`; marca `Actividades` como activa).
  - `/g/[id]/sorteos`: módulo de sorteos (`components/draws/`) con selector `Integrantes | Opciones`, selector opcional de `Evento` (y preselección por `?eventId=`), invitados externos sueltos (`member_id: null` sin crear filas en `group_members`), ruleta SVG pura o reveal rápido en overlay fijo `fixed inset-0` e historial con link al evento vinculado (marca `Actividades` como activa).
  - `/g/[id]/amigo-invisible`: módulo de Amigo Invisible (`components/secret-santa/`) con modal de creación (`fixed inset-0`), soporte para `?eventId=` y `?new=1&eventId=`, exclusiones manuales bidireccionales y de ronda previa direccional, revelación individual de resultado bajo demanda (`get_my_secret_santa_assignment`), pista propia editable y lista pública de pistas del grupo (marca `Actividades` como activa).
  - `/g/[id]/juegos`: módulo de Juegos (`components/games/` + `lib/games.ts`) con sub-tabs **Torneos | Ranking | Partidas**, CTA principal `+ Torneo`, ranking objetivo basado únicamente en `Títulos` con empates reales *standard competition ranking* (`1, 1, 3`, sin puntos, con selector interno opcional `Torneos | Partidas` si hay partidas sueltas y botón `Vincular` solo admin en filas de invitados), filtro por juego (`game_key` normalizado), modales `fixed inset-0` protegidos contra cierre accidental (confirmación inline si `isDirty`) para crear torneos en 5 formatos (`Eliminación` simple con opcional 3° puesto o doble con Gran Final reset; `Liga` todos contra todos por fechas Berger 1 o 2 vueltas con empates opcionales; `Suizo` Estilo Worlds K victorias / L derrotas o Rondas fijas con Buchholz, propuesta anti-revanchas y Playoffs opcionales `Top 2 | Top 4 | Top 8`; `Ranking` único con reordenamiento y empates `=`; o `Solo campeón` histórico; seeding aleatorio o `Ubicar a mano` con swap automático y sin mostrar `"BYE"`, equipos con jugadores repetidos permitidos entre equipos distintos con advertencia visual en `--negative`) o partidas sueltas, soporte `?new=tournament&eventId=` / `?new=1&eventId=` / `?eventId=`, copiado de ranking para WhatsApp y borrado solo admin para partidas sueltas (marca `Actividades` como activa).
  - `/g/[id]/juegos/torneos/[tournamentId]`: detalle compartible de torneo con `Organiza: [created_by_name]`, tag de formato (`Elim. simple/doble`, `Liga`, `Suizo · Worlds`, `Suizo`, `Ranking único`, `Solo campeón`) y serie por defecto si aplica (`Bo3`/`Bo5`), vistas adaptadas por formato (`Rondas | Llave`, `Tabla | Fechas` en Liga, `Tabla | Rondas | Playoffs` en Suizo con generación/deshacer rondas y playoffs, y tabla reordenable con empates en Ranking), propiedad exclusiva del creador (`created_by_member_id` / `created_by_user_id`, sin admin del grupo), candado de torneo finalizado (`Reabrir torneo` vía `reopen_tournament`), edición post-creación (`Editar llave` / `Editar participantes` en `EditTournamentBracketModal.tsx`: rearmado completo con 0 resultados cargados, o intercambio seguro de slots pendientes en Ronda 1 + edición in-place de nombres/equipos si ya hay resultados), carga de resultados con selector `Único | Bo3 | Bo5`, botones `-`/`+`, marcador por defecto `'0'` (vacío se guarda como `'0'`, deshacer vuelve a `null`), preselección automática del ganador/empate (sin auto-guardar), edición de metadata (`update_tournament_meta`) protegida contra cierre accidental y copiado para WhatsApp (marca `Actividades` como activa).
  - `/g/[id]/grupo`: integrantes, invitación, perfil propio, acciones de admin, bloque condicional `Invitados sin vincular` (solo admin cuando existan invitados sueltos en torneos/partidas/sorteos, abriendo `components/group/LinkGuestModal.tsx`) y Zona de peligro (`components/group/`).
- Lógica pura separada en `lib/money.ts`, `lib/math-input.ts`, `lib/games.ts`, `lib/guests.ts`, `lib/types.ts`, `lib/utils.ts`.

## Esquema real en Supabase (schema `public`, RLS activa)
- `groups`: id, name, icon, invite_code, is_public_view (default true), currency (default 'ARS'), created_by, created_at
- `group_members`: id, group_id, user_id, display_name, payment_alias, role ('admin'|'member'), status ('active'|'archived'), claim_token (SELECT revocado), created_at. Índice único parcial `group_members_active_user_unique` en (group_id, user_id) donde user_id is not null y status = 'active'.
- `profiles`: id, display_name, avatar_url, payment_alias, updated_at
- `expenses`: id, group_id, event_id (uuid null -> `group_events.id` ON DELETE SET NULL), paid_by_member_id, created_by_user_id, updated_by_user_id, title, amount_cents (> 0), split_type ('equal'|'exact'), expense_date, created_at, updated_at
- `group_events`: id, group_id, title (<= 80), event_date (date null), end_date (date null, >= event_date), created_by_user_id, created_at
- `expense_splits`: expense_id, member_id, owed_cents (>= 0), expression (text <= 100, opcional)
- `settlements`: id, group_id, from_member_id, to_member_id (distintos), amount_cents (> 0), settled_at, created_by_user_id, created_at
- `draws`: id, group_id, event_id (uuid null -> `group_events.id` ON DELETE SET NULL), draw_type ('members'|'items'), title (<= 100), participants (jsonb snapshot con `member_id` nullable para invitados/opciones), winners (jsonb snapshot), winner_count (>= 1), excluded_previous_draw_id, created_by_user_id, created_by_name, created_at
- `secret_santas`: id, group_id, event_id (uuid null -> `group_events.id` ON DELETE SET NULL), title (<= 100), budget_label (<= 60, null), participants (jsonb snapshot), exclusions (jsonb pares bidireccionales), excluded_previous_id, created_by_user_id, created_by_name, created_at
- `secret_santa_assignments`: secret_santa_id, giver_member_id, receiver_member_id, receiver_name. **RLS activa SIN policies ni SELECT directo** — solo accesible vía RPC `security definer`.
- `secret_santa_hints`: secret_santa_id, member_id, hint_text (<= 280), updated_at. Pistas públicas visibles (`SELECT`) para miembros del grupo; escritura solo vía RPC.
- `game_matches`: id, group_id, event_id (uuid null -> `group_events.id` ON DELETE SET NULL), game_name (<= 60), game_key (<= 60 normalizado), format ('1v1'|'teams'|'ffa'), outcome ('win'|'draw'), sides (jsonb snapshot), note (<= 140, null), played_at (date), created_by_user_id, created_by_name, created_at, updated_at.
- `tournaments`: id, group_id, event_id (uuid null -> `group_events.id` ON DELETE SET NULL), name (<= 80), game_name (<= 60), game_key (<= 60 normalizado), mode ('bracket'|'league'|'swiss'|'ranking'|'quick'), entry_type ('solo'|'team'), status ('active'|'completed'), seeding ('random'|'manual'), bracket_style ('single'|'double'), has_third_place (boolean), grand_final_reset (boolean), format_settings (jsonb, incluye `default_best_of` 1|3|5 opcional), current_stage ('main'|'swiss'|'playoffs'), standings (jsonb null para `mode = 'ranking'`), bracket_size (2|4|8|16|null), total_rounds (1..4|null), entrants (jsonb snapshot), champion_entrant_id, played_at (date), note (<= 200, null), created_by_member_id (uuid null, sin FK dura), created_by_user_id, created_by_name, created_at, updated_at.
- `tournament_matches`: id, tournament_id (`tournaments.id` ON DELETE CASCADE), group_id, bracket_side ('winners'|'losers'|'grand_final'|'grand_final_reset'|'third_place'|'league'|'swiss'), round (1..40), match_index (>= 0), entrant_a_id, entrant_b_id, slot_a_is_bye (boolean), slot_b_is_bye (boolean), score_a (<= 16), score_b (<= 16), best_of (int null: 1|3|5|7), winner_entrant_id, is_bye, is_draw (boolean), status ('pending'|'completed'|'bye'), updated_at. Unique `(tournament_id, bracket_side, round, match_index)`.

## RPCs en Supabase (`supabase/001` a `015`)
- Base: `create_group`, `generate_invite_code`, `is_group_admin`, `is_group_member`, `get_group_preview_by_invite`, `claim_member_seat`, `join_group_as_new_member`, `add_group_member`, `update_my_member_profile`
- Gastos, eventos (`group_events`) y liquidaciones (`001`, `002`, `005`, `006`): `create_expense_with_splits` (acepta `p_event_id` opcional), `update_expense_with_splits` (acepta `p_event_id` opcional), `delete_expense`, `create_group_event(p_group_id, p_title, p_event_date, p_end_date)`, `update_group_event(p_event_id, p_title, p_event_date, p_end_date)`, `delete_group_event`, `record_settlement`, `delete_settlement`
- Administración (`003`, `004`, `005`, `008`, `010`, `011`, `013`): `release_member_seat`, `remove_group_member`, `delete_group`, helper interno `normalize_person_key`, `preview_link_guest_to_member(p_group_id, p_guest_name, p_member_id)`, `link_guest_to_member(p_group_id, p_guest_name, p_member_id, p_expected_update_total)` (exclusivo admin, con vista previa obligatoria antes de confirmar y control de concurrencia `p_expected_update_total`; sin vinculación automática en `/u/[code]`)
- Sorteos (`004`, `007`, `009`): `create_member_draw(p_group_id, p_title, p_participant_ids, p_winner_count, p_excluded_previous_draw_id, p_guest_names, p_event_id)`, `create_items_draw(p_group_id, p_title, p_options, p_winner_count, p_event_id)`, `delete_draw`
- Amigo Invisible (`008`): `create_secret_santa(p_group_id, p_title, p_participant_ids, p_excluded_pairs, p_exclude_previous_id, p_budget_label, p_event_id)`, `get_my_secret_santa_assignment(p_secret_santa_id)`, `upsert_secret_santa_hint(p_secret_santa_id, p_hint_text)`, `delete_secret_santa(p_secret_santa_id)`
- Juegos y Torneos (`010`, `011`, `012`, `014`, `015`): `create_game_match(...)`, `update_game_match(...)`, `delete_game_match(p_match_id)`, `create_tournament(..., p_bracket_style, p_has_third_place, p_grand_final_reset, p_format_settings, p_standings)`, `report_tournament_match(p_match_id, p_winner_entrant_id, p_score_a, p_score_b, p_is_draw, p_best_of)`, `update_tournament_bracket(p_tournament_id, p_round1_pairs, p_entrants, p_seeding, p_bracket_style, p_has_third_place, p_grand_final_reset, p_default_best_of)`, `swap_pending_round1_slots(p_tournament_id, p_match_1_id, p_slot_1, p_match_2_id, p_slot_2)`, `update_tournament_entrants(p_tournament_id, p_entrants)`, `generate_next_swiss_round(p_tournament_id, p_pairs)`, `delete_latest_swiss_round(p_tournament_id)`, `start_swiss_playoffs(p_tournament_id, p_playoff_size, p_round1_pairs, p_has_third_place)`, `undo_swiss_playoffs(p_tournament_id)`, `save_ranking_standings(p_tournament_id, p_standings, p_finalize)`, `complete_tournament_with_champion(p_tournament_id, p_champion_entrant_id)`, `reopen_tournament(p_tournament_id)`, `update_tournament_meta(p_tournament_id, p_name, p_game_name, p_played_at, p_note, p_event_id)`, `delete_tournament(p_tournament_id)` (tiebreakers: Liga `Pts -> DG -> GF -> G`; Suizo `Estado -> V/Pts -> D asc -> Buchholz -> DG -> GF`, emparejamiento por récord con backtracking anti-revanchas)

## Reglas invariantes
- NUNCA hacer `.select('*')` sobre `group_members` (para no exponer `claim_token`). Listar siempre columnas explícitas.
- `MemberAvatar` (`components/ui/MemberAvatar.tsx`): acepta `claimed?: boolean` (default `true`). Cuando `claimed={false}` (`user_id === null`, integrante que todavía no entró) se renderiza con fondo oscuro neutro (`#0F0D0D`), borde punteado (`1.5px dashed`) e iniciales en `--text-muted`, sin usar la paleta de colores determinista.
- **Torneos (propiedad, candado y UI sin "BYE"):** solo el creador del torneo (`created_by_member_id` o fallback `created_by_user_id`, NO el admin del grupo) puede reportar resultados, editar metadata, reabrir o eliminar; un torneo `completed` bloquea edición de resultados en UI y DB (salvo `third_place` pendiente) hasta usar `reopen_tournament`; y la UI nunca muestra el texto `"BYE"` (usar `"Pasa directo"` / `"Sin rival (pasa directo)"`, manteniendo los nombres internos `is_bye`, `slot_a_is_bye`, `slot_b_is_bye`, `status = 'bye'`).
- Montos siempre en enteros (`bigint` centavos), nunca floats.
- Escrituras multi-tabla o sensibles siempre vía RPC atómica `security definer` con `set search_path = public`.
- **Amigo Invisible (privacidad vs. pistas):** `secret_santa_assignments` no tiene policies ni `SELECT` directo (cada usuario solo consulta su propia pareja vía `get_my_secret_santa_assignment`), mientras que `secret_santa_hints` es pública para todos los miembros del grupo (`SELECT` por membresía, escritura vía `upsert_secret_santa_hint`).
- Todas las acciones destructivas deben pedir confirmación explícita mediante modal (`components/ui/ConfirmDialog.tsx`).
- Verificar `npm run build` local antes de sugerir push/deploy.
- Los `.sql` van en `supabase/` y los ejecuto yo manualmente en el SQL Editor de Supabase.

