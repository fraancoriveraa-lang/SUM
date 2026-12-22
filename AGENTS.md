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
SUM es una app web mobile-first que funciona como asistente de actividades para grupos persistentes (coordinación de salidas, viajes, juntadas o proyectos recurrentes con fricción mínima desde un link).
- Gastos compartidos (split + saldos mínimos + liquidaciones) es el primer gran módulo, NO la totalidad del producto.
- `/g/[id]` es el hub persistente del grupo, pensado para sumar nuevos módulos más adelante (encuestas, fechas/asistencia, checklists, itinerarios — fuera de alcance hasta pedido explícito).
- Idioma de UI y copy: español rioplatense.

## Stack y entorno
- Ruta local: F:\dev\sum (Windows)
- Next.js 16.5.3 (App Router directo en `app/`, SIN `src/`), Turbopack, Cache Components habilitado, TypeScript, Tailwind CSS.
- Regla crítica de build en Next.js 16.5.3: cualquier Client Component que use `useParams()` DEBE estar envuelto en `<Suspense>` (sin eso pasa `next dev`, pero falla `next build` en Vercel).
- Cliente DB: `@supabase/supabase-js` en `lib/supabase.ts` (`supabase` y `ensureAnonymousSession`).
- Deploy: repo privado GitHub `fraancoriveraa-lang/SUM` (rama `main`) conectado a Vercel.
- Los warnings `ERESOLVE` de ESLint 10 en `npm install` son conocidos y no bloquean el build: no tocar dependencias de `eslint`.

## Variables de entorno (.env.local y Vercel)
- `NEXT_PUBLIC_SUPABASE_URL` (URL base del proyecto, sin `/rest/v1/`)
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` (publishable key)
- NO renombrar estas variables, NO leer ni commitear `.env.local`, NO exponer claves secretas / `service_role`.

## Arquitectura modular objetivo
- No convertir `app/g/[id]/page.tsx` en un monolito.
- Separar la lógica pura (p. ej. `lib/money.ts`) y los componentes por dominio (`components/expenses/`, `components/group/`, etc.), dejando `/g/[id]` liviano para futuros módulos.

## Esquema real en Supabase (schema `public`, RLS activa en las 6 tablas)
- `groups`: id, name, icon, invite_code, is_public_view (default true), currency (default 'ARS'), created_by, created_at
- `group_members`: id, group_id, user_id, display_name, payment_alias, role ('admin'|'member'), status ('active'|'archived'), claim_token, created_at. Índice único parcial `group_members_active_user_unique` en (group_id, user_id) donde user_id is not null y status = 'active'.
- `profiles`: id, display_name, avatar_url, payment_alias, updated_at
- `expenses`: id, group_id, paid_by_member_id, created_by_user_id, updated_by_user_id, title, amount_cents (> 0), split_type ('equal'|'exact'), expense_date, created_at, updated_at
- `expense_splits`: expense_id, member_id, owed_cents (>= 0)
- `settlements`: id, group_id, from_member_id, to_member_id (distintos), amount_cents (> 0), settled_at, created_by_user_id, created_at

## RPCs ya desplegadas en Supabase
- `create_group(p_name, p_creator_display_name, p_icon, p_currency)`
- `generate_invite_code(code_len)`
- `is_group_admin(target_group_id)` / `is_group_member(target_group_id)`
- `get_group_preview_by_invite(p_invite_code)`
- `claim_member_seat(p_invite_code, p_member_id)`
- `join_group_as_new_member(p_invite_code, p_display_name, p_payment_alias)`
- `add_group_member(p_group_id, p_display_name, p_payment_alias)`
- `update_my_member_profile(p_group_id, p_display_name, p_payment_alias)`

## Reglas invariantes
- NUNCA hacer `.select('*')` sobre `group_members` (para no exponer `claim_token`). Listar siempre columnas explícitas.
- Montos siempre en enteros (`bigint` centavos), nunca floats.
- Escrituras multi-tabla (`expenses` + `expense_splits`) siempre vía RPC atómica `security definer` con `set search_path = public`.
- Verificar `npm run build` local antes de sugerir push/deploy.
- Los `.sql` van en `supabase/` y los ejecuto yo manualmente en el SQL Editor de Supabase.

## Próximos pasos
1. Confirmar si ya corrí en Supabase la migración SQL de gastos/saldos (revocar SELECT de `claim_token` y crear `create_expense_with_splits`, `update_expense_with_splits`, `delete_expense`, `record_settlement`, `delete_settlement`).
2. Implementar el módulo de gastos y saldos de forma modular.
3. Pospuesto para después: vincular cuenta real (Google/email manteniendo `auth.uid()`), botón de admin para liberar/archivar asientos y editar nombre/moneda del grupo.
4. No empezar nuevos módulos de actividades hasta validar gastos con al menos un grupo real.

