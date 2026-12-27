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
- Módulos activos: **Gastos** (split igual/exacto, fórmulas inline, propina +10%, fijar y repartir resto, eventos opcionales en Movimientos sobre la tabla `group_events`, saldos mínimos globales y liquidaciones), **Sorteos** (integrantes + invitados sueltos sin asiento o modo Opciones libres, ruleta SVG pura o revelación rápida en overlay fijo `fixed inset-0`, exclusión de ganadores previos e historial compartible) y **Amigo Invisible** (emparejamiento privado vía RPC con exclusiones manuales bidireccionales y de ronda previa direccional, revelación individual y pistas públicas del grupo).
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
- `/`: inicio con lista de grupos (si ya tiene 1+, "Mis grupos" arriba sin código de moneda y "+ Crear grupo" colapsado abajo) y acceso opcional con Google.
- `/auth/callback`: retorno de Google OAuth (PKCE/linkIdentity).
- `/u/[code]`: invitación con freno anti-duplicados priorizando reclamar asientos libres.
- `/g/[id]/layout.tsx` + `components/group/GroupContext.tsx`: shell persistente con estado compartido del grupo (encabezado limpio con nombre y cantidad de integrantes, sin código de moneda ni código de invitación — el código queda en `Grupo`) y barra inferior fija de 3 tabs (**Inicio · Actividades · Grupo**).
  - `/g/[id]` (**Inicio**): jerarquía dinámica en 3 casos — con eventos activos (`En curso` / `Próximo`): **Eventos** (`+ Nuevo`) → **Cuentas** → **Sorteos** / **Amigo Invisible** (solo con datos) → **Invitación** (si aplica) → **Eventos anteriores** al final (filas planas abiertas, top 3 + `Ver N más`); sin activos pero con anteriores: **Cuentas** → **Sorteos** / **Amigo Invisible** → **Invitación** → **Eventos** (`+ Nuevo` + filas planas al final); con 0 eventos: **Cuentas** → **Eventos** con card punteada tocable `+ Creá tu primer evento` → **Sorteos** / **Amigo Invisible** → **Invitación**. La card **Cuentas** muestra saldo neto directo (sin caja interna) + `N por saldar` o `"Todo saldado"`, `+ Gasto` (único botón sólido en `--accent`) y fila inferior liviana `Movimientos | Saldos`.
  - `/g/[id]/eventos/[eventId]` (**Evento**): vista propia del evento (marca `Inicio` como activa) con encabezado editable/eliminable, gastos del evento con `+ Gasto` preseleccionado y `Resumen del evento` colapsado, tarjetas condicionales de **Amigo Invisible** y **Sorteos** vinculados, y accesos rápidos `+ Sorteo` / `+ Amigo Invisible` con `eventId` preseleccionado.
  - `/g/[id]/actividades` (**Actividades**): catálogo de herramientas del grupo (**Gastos** con estado de pendientes o `"Todo saldado"`, línea discreta del evento activo más prioritario sin total histórico, **Sorteos** y **Amigo Invisible**).
  - `/g/[id]/gastos`: módulo de gastos (`components/expenses/`) con sub-tabs **Movimientos | Saldos** (eventos opcionales en acordeones dentro de `Movimientos` sobre `group_events` con rango opcional `event_date`..`end_date`, link `Ver evento` hacia `/g/[id]/eventos/[eventId]`, jerarquía visual destacada para eventos activos `'ongoing'`/`'upcoming'` y compacta para `'past'`/`'undated'`/`Sin evento`, y bloque colapsable `Resumen del evento` de `Pagó` / `Su parte`; `Saldos` siempre global con etiqueta discreta de moneda `Moneda: ARS`, `Por saldar`, lista limpia de `Saldos` y acordeones colapsados por defecto `Pagos registrados` y `Resumen histórico`; marca `Actividades` como activa).
  - `/g/[id]/sorteos`: módulo de sorteos (`components/draws/`) con selector `Integrantes | Opciones`, selector opcional de `Evento` (y preselección por `?eventId=`), invitados externos sueltos (`member_id: null` sin crear filas en `group_members`), ruleta SVG pura o reveal rápido en overlay fijo `fixed inset-0` e historial con link al evento vinculado (marca `Actividades` como activa).
  - `/g/[id]/amigo-invisible`: módulo de Amigo Invisible (`components/secret-santa/`) con modal de creación (`fixed inset-0`), soporte para `?eventId=` y `?new=1&eventId=`, exclusiones manuales bidireccionales y de ronda previa direccional, revelación individual de resultado bajo demanda (`get_my_secret_santa_assignment`), pista propia editable y lista pública de pistas del grupo (marca `Actividades` como activa).
  - `/g/[id]/grupo`: integrantes, invitación, perfil propio, acciones de admin y Zona de peligro (`components/group/`).
- Lógica pura separada en `lib/money.ts`, `lib/math-input.ts`, `lib/types.ts`, `lib/utils.ts`.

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

## RPCs en Supabase (`supabase/001` a `009`)
- Base: `create_group`, `generate_invite_code`, `is_group_admin`, `is_group_member`, `get_group_preview_by_invite`, `claim_member_seat`, `join_group_as_new_member`, `add_group_member`, `update_my_member_profile`
- Gastos, eventos (`group_events`) y liquidaciones (`001`, `002`, `005`, `006`): `create_expense_with_splits` (acepta `p_event_id` opcional), `update_expense_with_splits` (acepta `p_event_id` opcional), `delete_expense`, `create_group_event(p_group_id, p_title, p_event_date, p_end_date)`, `update_group_event(p_event_id, p_title, p_event_date, p_end_date)`, `delete_group_event`, `record_settlement`, `delete_settlement`
- Administración (`003`, `004`, `005`, `008`): `release_member_seat`, `remove_group_member`, `delete_group`
- Sorteos (`004`, `007`, `009`): `create_member_draw(p_group_id, p_title, p_participant_ids, p_winner_count, p_excluded_previous_draw_id, p_guest_names, p_event_id)`, `create_items_draw(p_group_id, p_title, p_options, p_winner_count, p_event_id)`, `delete_draw`
- Amigo Invisible (`008`): `create_secret_santa(p_group_id, p_title, p_participant_ids, p_excluded_pairs, p_exclude_previous_id, p_budget_label, p_event_id)`, `get_my_secret_santa_assignment(p_secret_santa_id)`, `upsert_secret_santa_hint(p_secret_santa_id, p_hint_text)`, `delete_secret_santa(p_secret_santa_id)`

## Reglas invariantes
- NUNCA hacer `.select('*')` sobre `group_members` (para no exponer `claim_token`). Listar siempre columnas explícitas.
- `MemberAvatar` (`components/ui/MemberAvatar.tsx`): acepta `claimed?: boolean` (default `true`). Cuando `claimed={false}` (`user_id === null`, integrante que todavía no entró) se renderiza con fondo oscuro neutro (`#0F0D0D`), borde punteado (`1.5px dashed`) e iniciales en `--text-muted`, sin usar la paleta de colores determinista.
- Montos siempre en enteros (`bigint` centavos), nunca floats.
- Escrituras multi-tabla o sensibles siempre vía RPC atómica `security definer` con `set search_path = public`.
- **Amigo Invisible (privacidad vs. pistas):** `secret_santa_assignments` no tiene policies ni `SELECT` directo (cada usuario solo consulta su propia pareja vía `get_my_secret_santa_assignment`), mientras que `secret_santa_hints` es pública para todos los miembros del grupo (`SELECT` por membresía, escritura vía `upsert_secret_santa_hint`).
- Todas las acciones destructivas deben pedir confirmación explícita mediante modal (`components/ui/ConfirmDialog.tsx`).
- Verificar `npm run build` local antes de sugerir push/deploy.
- Los `.sql` van en `supabase/` y los ejecuto yo manualmente en el SQL Editor de Supabase.

