# vocab-management-be

NestJS 10 REST API (Postgres/Prisma, Redis, Bull) for vocabulary learning, AI translation/chat, reminders and push. Commands live in `package.json` scripts; style lives in `.eslintrc.js` and `.prettierrc` (the lint-staged hook and `pre-push` typecheck + lint enforce them).

## Context pointers

- **Domain terms** (embedding state, lease, candidate, stale…): `GLOSSARY.md`. Read before touching vocab embedding code.
- **Decisions**: `docs/adr/`. Read the ADRs for the area you edit.
- **System diagram**: `docs/architecture.md`.
- **Feature flow traces** (vocab CRUD, trainer, AI chat, reminders, SSE/WebSocket, catalog, media): `docs/agents/feature-workflows.md`. Read before changing one of those flows.
- **Identity linking**: `docs/adr/0003-identity-table-keyed-by-issuer-subject.md`, `docs/adr/0004-user-initiated-account-link.md`.
- Feature docs: `docs/features/` (fsrs, quick-add-vocab, semantic-search), `docs/reminder/`, `docs/sentry.md`.
- Issue tracker, triage labels, domain-doc conventions: `docs/agents/issue-tracker.md`, `triage-labels.md`, `domain.md`.

## Layout

`src/domains/<domain>/` holds business logic: `ai`, `catalog` (language, language-folder, plan, subject, word-type), `chat`, `identity` (auth, user, api-key, auth0-management), `mcp` (public MCP endpoint), `media`, `notification`, `platform` (admin, config, events, sse, webhook), `reminder`, `vocab`, `vocab-trainer`. Cross-cutting code: `src/auth` (global guard, decorators), `src/shared` (`@Global` module), `src/queues` (producers, DLQ), `src/database` (`BaseRepository`), `src/config` (env loaders + Joi schema), `src/common` (filters, logger).

A domain folds in `controllers/ services/ repositories/ dto/ exceptions/ mappers/ pipes/ processors/ strategies/ utils/ constants/`, creating only what it needs. Every subfolder has an `index.ts` barrel. Register new domain modules in `src/app/application.module.ts`.

## Architecture rules

1. Controllers route and delegate; business logic lives in services.
2. Services reach Prisma only through a repository (extends `BaseRepository`: `this.prisma`, `this.client(tx)`, `this.runInTransaction`).
3. Redis caching lives in repositories (read-through; invalidate with `clearCache` / `clearListCaches` / `clearCacheById` after every mutation). Keys: `RedisPrefix` enum + suffix.
4. Entity → DTO mapping lives in mappers; output DTOs take the Prisma entity in their constructor.
5. Every query is scoped by `userId` (multi-tenant isolation).
6. Domain exceptions extend NestJS HTTP exceptions, named `<Domain><Status>Exception`. Wrap external calls in an opossum `CircuitBreaker` (pattern: `qdrant.service.ts`, `auth0-management.service.ts`).
7. Log through the injected `LoggerService`; report unexpected errors with `captureSentryException()` from `@/shared/utils/sentry.util`.
8. Import `src/` code through the `@/` alias.

## Endpoints

Each controller method carries `@UseGuards(RolesGuard)` + `@Roles([...])` (`ADMIN`, `MEMBER`, `GUEST`) + `@ApiOperation` + `@ApiResponse`; the controller carries `@ApiBearerAuth()` and `@ApiTags`. Skip auth with `@Public()`. `GlobalAuthGuard`, `UserThrottlerGuard` and `SentryGlobalFilter` are global (`APP_GUARD` / `APP_FILTER`): leave them out of module providers. Expensive routes (AI) add `@Throttle(...)`. Paginated routes return `PaginationDto<T>` via `getPagination()` / `getOrderBy()` from `@/shared/utils/pagination.util`. Validate with class-validator DTOs; use a Joi pipe (`extends JoiValidationPipe`) for cross-field rules.

## Prisma

Models take `@@map("snake_case")`, fields `@map("snake_case")`, ids `@default(cuid())`, timestamps `createdAt` + `updatedAt`. Index liberally. Cascade owned children, `SetNull` optional references.

## Background work

- Bull (`@nestjs/bull`; never import `bullmq`, see ADR 0005): producers in `src/queues/producers/`, processors in the owning domain's `processors/`, queue registration in `src/queues/queues.module.ts`, payload types in `src/queues/interfaces/`. Failures persist to `JobFailure` through the DLQ listener.
- `@nestjs/schedule` jobs: `SchedulerPollerService` (reminder claims, 10s), `ReminderReconciliationService` (stale claims and escalations, 60s), `VocabEmbeddingWorkerService` (Gemini embeddings → Qdrant, 30s), `QdrantService.keepAlive` (Mon and Thu 03:00, stops the free-tier cluster suspending).
- Postgres changes reach the embedding pipeline through Sequin CDC → `cdc-webhook.controller.ts`; the webhook ignores the payload (ADR 0001).
- Realtime: AI results reach the FE over Socket.IO (`NotificationGateway`, `ChatBotGateway`) and SSE. Event names are in `docs/agents/feature-workflows.md`.

## New env var

Add to `.env.example` with a comment, add a Joi rule in `src/config/validation.schema.ts`, and add a loader in `src/config/` when it belongs to a group.

## Gotchas

1. `import './instrument'` stays the first import in `src/server.ts` (Sentry instruments only what loads after it).
2. `.prettierrc` (printWidth 180, tabWidth 4) governs `src/`; `prettier.config.cjs` is shadowed by it.
3. `ValidationPipe.whitelist` stays off until every DTO is audited (TODO in `server.ts`).
4. `@/` resolves in `dist/` only because the build runs `tsc-alias`. A prod "module not found" means that step was skipped.
5. `setJsonCacheSafely()` deletes then re-sets a key on a Redis wrong-type error, by design.
6. `tsconfig.json` excludes `**/*.spec.ts`; ts-jest compiles specs, so new tests need no tsconfig change.
7. Tests sit beside source: `*.spec.ts` (unit), `*.integration.spec.ts` (Supertest + `Test.createTestingModule`).
8. `prisma/seed.ts` runs through `ts-node` (`prisma.seed` in `package.json`).
9. Deploy (`.github/workflows/deploy.yml`): a push to `main` bumps the semver from the commit prefix (`feat` minor, `fix`/other patch, `BREAKING CHANGE:` / `feat!` / `fix!` major), builds the Docker image and pushes it.

## Cloud runs

Rules for cloud runs are in `docs/cloud-runs.md`. Read that file first.
