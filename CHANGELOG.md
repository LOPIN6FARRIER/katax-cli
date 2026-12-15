# Changelog - Katax CLI

## [1.10.0] - 2026-12-14

### Added
- `shared/openapi.utils.ts` (template), for clients that generate types from the document (TypeTide,
  openapi-typescript):
  - `named(name, schema)`: emits the schema under `components.schemas` and returns a `$ref`, so the generated
    type keeps that name. A name reused for a different schema throws.
  - `withProperties(schema, overrides)`: replaces properties, typically with a `named()` ref so a nested object
    gets its own model.
  - `arrayOf(schema)` for list data.
  - `docs({ paginated: true })`: documents the top-level pagination fields next to `data`.
  - `docs({ params | query | body })` also take a plain JSON Schema (e.g. a `named()` ref).
  - `mountApiDocs(app, { excludePrefixes })`: leave paths out (MCP / OAuth protocol endpoints).

### Fixed
- Routes with an inline regexp (`/:section(home|music)`) were documented as `/{section}(home|music)`; they are now
  `/{section}`.

Existing projects: copy the new `templates/project/src/shared/openapi.utils.ts`.

## [1.9.0] - 2026-12-14

### Added
- `docs({ operationId })` in `shared/openapi.utils.ts`: emitted as the operation's `operationId`, so client
  generators (TypeTide, openapi-typescript, SDKs) name types and functions after it instead of the path.
  A repeated `operationId` throws when the document is built.
- `katax add endpoint` writes an `operationId` on every route: `list<Plural>`, `create<Singular>`,
  `get<Singular>`, `update<Singular>`, `delete<Singular>`.

Existing projects: copy the new `templates/project/src/shared/openapi.utils.ts` (or add the `operationId`
field and its two blocks by hand) and add `operationId` to each `docs()` call.

## [1.8.0] - 2026-12-08

Generated APIs create their own clients; katax-service-manager (0.7.0) only manages their lifecycle.

### Added
- `src/infra/` modules: `http.ts` (always), `postgres.ts`, `redis.ts`, `socket.ts`, `cron.ts`. Each creates the
  native client with its `'error'` listener and registers it with `katax.register()` (closed on shutdown,
  last registered first; reported in `/api/health`).
- `katax add infra <modules...>` (`http`, `postgres`, `redis`, `cron`, `socket`) for existing projects, with
  `--dry-run` and `--force`. Prints the missing `npm install` line and how to wire each module. Adding
  `postgres` rewrites a `src/shared/db.ts` that still uses `katax.db()` (same `db()`/`withTransaction()` API).
- `katax init` asks for cron jobs: `src/infra/cron.ts` + `src/jobs.ts`. With Redis, each job run takes a lock
  (`SET NX PX` + compare-and-delete release) so it runs once across PM2 instances; runs never overlap and
  shutdown waits for running jobs.
- Generated `ecosystem.config.cjs` sets `kill_timeout: 12000` (PM2's 1.6s default cut the graceful shutdown).

### Changed
- `katax init` pins `katax-service-manager@^0.7.0`. `src/index.ts` no longer calls `katax.database()` /
  `katax.socket()`: it calls `connectPostgres()`, `connectRedis()`, `registerJobs()`, starts the HTTP server
  with `listen()` **after** them (so it stops taking requests before the pools close), attaches Socket.IO after
  `listen()` on the same port, and passes `shutdownTimeoutMs: 10_000`. A failed startup now runs
  `katax.shutdown()` before exiting.
- `src/shared/db.ts` uses the pg `Pool` from `src/infra/postgres.ts` (no more `as unknown as ISqlDatabase`).
  `add endpoint` creates `src/infra/postgres.ts` too when it has to create a missing `db.ts`.

## [1.7.2] - 2026-11-20

### Fixed
- `katax init` scaffolded new projects pinned to `katax-core@^1.6.6` (asyncRefine before `.transform()`/`.refine()`
  silently skipped, see katax-ecosystem known-issues.md B9) and `katax-service-manager@^0.6.1` (raw `redis(...)`
  calls with a numeric arg — `RedisTransport`'s `maxLen`, `CacheService`'s ttl/seconds/increment — threw
  `"arguments[N] must be of type string | Buffer"`, fixed in 0.6.2). Bumped to `^1.6.7` / `^0.6.2`.

## [1.7.1] - 2026-10-19

### Added
- `katax add endpoint` asks which operations to generate (checklist, all selected) when `--methods` is omitted in
  interactive mode. `--no-interactive` keeps generating all five.
- `katax generate endpoint <path>` (`katax gen endpoint`), same as `add endpoint`; `gen crud` still works.

- `katax -h` lists the endpoint options.

### Changed
- `katax deploy` reworked for projects created by `katax init`:
  - `init` uses the repo's `ecosystem.config.cjs` instead of overwriting it (it was replaced by a cluster/`max`
    config, which breaks in-memory rate limits, Socket.IO and cron, and left the tracked file modified so later
    pulls failed). Without one, it writes an untracked config: fork, 1 instance by default.
  - `init` offers to create `.env` from `.env.example` (production mode, random secrets, permissions 600).
  - Install with the lockfile's package manager (pnpm/yarn/npm), devDependencies included.
  - `update` uses `git merge --ff-only` and `pm2 reload --update-env`; `-y/--yes` on `update` and `rollback`
    (without a terminal it fails instead of hanging).
  - New or changed SQL migrations are listed after `init`/`update` (never applied automatically).
  - Clear error output when a step fails.

### Fixed
- `bin` path without `./` (npm 11 publish warning).
- `deploy update/rollback/logs` could pick another PM2 app whose folder starts with the same name
  (`/apps/api` matched `/apps/api-v2`).
- `deploy rollback -c` validates the number of commits.
- Generated `.gitignore` includes `logs/` and `.katax-deploy.json`.

## [1.7.0] - 2026-10-17

### Changed
- **`katax add endpoint <path>`** rewritten (and `generate crud` is now an alias). Not interactive by default:
  `--methods`, `--id uuid|number|string` (uuid default), `--fields "name:type, other:type?"`, `--table`,
  `--singular`, `--public`, `--no-repository`, `--dry-run`, `--force`. Generates the six house-style files
  (validator, types, repository, controller, handler, routes) wired together, the row type in
  `types/db.types.ts`, the mount in `api/routes.ts` (after `requireAuth`) and a migration.
- Naming: functions use the singular of the last segment (`listHabits`, `getHabit`); fixes `listProductss`,
  plural `getProducts` and prefixed names (`listAdminUserRoless`).
- Sub-resources: `habits/:habitId/reminders` (mergeParams, parent ownership check, FK in the migration).
- Query params use `k.coerce` (list `page`/`limit` were `k.number()` and rejected every request); `date` fields
  are `YYYY-MM-DD` strings; optional fields are `.nullish()` with a `*_CLEARABLE` list for updates.
- **`katax init`**: always katax-core + katax-service-manager (singleton) + OpenAPI docs; database is
  PostgreSQL or none (+ Redis); new prompt to print the endpoint map at startup; `--no-install`. Generates the
  shared utilities (`api.utils` with the public error contract, `errors.utils`, `null.utils`, `validation.utils`,
  `pagination.utils`, `db.ts`, `openapi.utils`, `route-map.utils`, `startup-routes.utils`, `async-errors`),
  `requireAuth`/`requireRole`, a JSON-safe error middleware and `/api` 404.
- OpenAPI 3.1 is built at runtime from the routes (`docs()` metadata) and katax-core `toJsonSchema()`.
- `.env.example` has placeholders only (real secrets stay in `.env`); `bcryptjs ^3`; no fallback JWT secrets;
  `index.ts` loads `.env` before building the logger config (LOG_LEVEL from `.env` was ignored).
- `katax deploy init` writes `.katax-deploy.json` after cloning (the clone failed before).

### Removed
- `katax generate repository`, `katax generate docs`, `katax fix docs|all|list`, the `/hello` example,
  MySQL/MongoDB in `init`, "manual" and "instance" katax modes, static `openapi.json`, EJS and dead generator code.

## [1.5.2] - 2026-08-06

Current published version. Entries between 1.4.3 and 1.5.2 were not individually tracked in this file — see README.md for the current, accurate command reference (`init`, `add endpoint`, `generate crud/repository/docs`, `deploy init/update/rollback/logs/status`, `fix docs/all/list`, `info`).

## [1.4.2] - 2026-04-02

### ✨ Added
- **Pagination Support**: `ControllerResult` now includes optional pagination fields (`currentPage`, `totalPages`, `totalItems`, `totalCount`, `hasMorePages`)
- **Generic Validation Function**: Added `validateSchema<T>()` utility that automatically handles both sync and async schemas
  - Auto-detects async validators via `schema._def?.async`
  - Standardizes error format across all validators
  - Reduces boilerplate from ~10 lines per validator to 1 line

### 🔧 Changed
- **Validator Generation**: All generated validators now use the reusable `validateSchema()` function
- **API Response Format**: `sendResponse()` automatically includes pagination fields in responses when present

## [1.4.1] - 2026-04-02

### 🐛 Fixed
- **CORS Configuration**: Moved `ALLOWED_ORIGINS` reading inside the `origin` callback to ensure environment variables are loaded correctly (fixes timing issues where `.env` was not yet loaded)

## [1.4.0] - 2026-04-01

### ✨ Added - New Utilities

#### 📡 Stream Utilities (`stream.utils.ts`)
Generated in every new project at `src/shared/stream.utils.ts`

**Features:**
- **Server-Sent Events (SSE)** with `SSEStream` class
  - Automatic keep-alive (prevents connection timeouts)
  - Event types for client-side filtering
  - Error handling through stream
  - Auto-cleanup on connection close
  
- **Streaming Responses**
  - `streamArray()` - Stream large arrays in chunks
  - `streamAsyncIterator()` - Stream data as it becomes available
  - `sendChunked()` - Chunked Transfer-Encoding support

**Use Cases:**
- Real-time progress tracking
- Live data feeds
- Large dataset pagination
- Server-sent notifications

**Example:**
```typescript
import { SSEStream } from '../shared/stream.utils.js';

export async function streamProgressHandler(req: Request, res: Response) {
  const stream = new SSEStream(res);
  
  for (let i = 0; i <= 100; i += 10) {
    stream.send({ progress: i }, 'update');
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  stream.close();
}
```

#### 🔒 Auth Utilities (`auth.utils.ts`)
Generated when JWT authentication is selected at `src/shared/auth.utils.ts`

**Features:**
- **Password Hashing**
  - `hashPassword()` / `verifyPassword()` - bcrypt (recommended)
  - `hashPasswordArgon2()` / `verifyPasswordArgon2()` - argon2 (high-security)

- **JWT Tokens**
  - `generateToken()` - Create access tokens
  - `generateRefreshToken()` - Create refresh tokens (30d default)
  - `verifyToken()` - Verify and decode tokens
  - `decodeToken()` - Decode without verification (debugging)

- **Crypto Utilities**
  - `generateRandomToken()` - Random hex strings for API keys, reset tokens
  - `generateNumericCode()` - 6-digit OTP codes
  - `sha256()` / `md5()` - Hashing functions
  - `encrypt()` / `decrypt()` - AES-256-GCM encryption
  - `secureCompare()` - Constant-time string comparison (prevents timing attacks)

**Dependencies (optional peer dependencies):**
```bash
npm install bcrypt @types/bcrypt              # Password hashing
npm install argon2                            # Alternative password hashing
npm install jsonwebtoken @types/jsonwebtoken  # JWT tokens
```

**Example:**
```typescript
import { hashPassword, verifyPassword, generateToken } from '../shared/auth.utils.js';

// Registration
const hashedPassword = await hashPassword(req.body.password);
await db.query('INSERT INTO users (email, password) VALUES (?, ?)', 
  [email, hashedPassword]);

// Login
const user = await db.queryOne('SELECT * FROM users WHERE email = ?', [email]);
const isValid = await verifyPassword(req.body.password, user.password);

if (isValid) {
  const token = await generateToken(
    { userId: user.id, email: user.email },
    process.env.JWT_SECRET!
  );
  res.json({ token });
}
```

### 📚 Documentation

- Added `UTILS_GUIDE.md` - Comprehensive guide for all utilities
  - Complete API reference
  - Real-world examples
  - Best practices
  - Installation instructions
  
- Updated `README.md` - Added utilities section

### 🔧 Technical Changes

- Added `stream-utils-template.ts` generator
- Added `auth-utils-template.ts` generator
- Updated `init.ts` command to generate both utilities
- Updated template exports in `templates/index.ts`

### 📦 Generated Files

When running `katax init my-api`, projects now include:

**Always Generated:**
- `src/shared/stream.utils.ts` - SSE and streaming utilities

**Generated with JWT Auth:**
- `src/shared/auth.utils.ts` - Authentication and crypto utilities
- `src/shared/jwt.utils.ts` - (existing) Simplified JWT middleware

### 🎯 Migration Guide

**For Existing Projects:**

1. Copy new utilities from a fresh `katax init` project:
   ```bash
   katax init temp-project
   cp temp-project/src/shared/stream.utils.ts your-project/src/shared/
   cp temp-project/src/shared/auth.utils.ts your-project/src/shared/
   rm -rf temp-project
   ```

2. Install optional dependencies as needed:
   ```bash
   npm install bcrypt @types/bcrypt jsonwebtoken @types/jsonwebtoken
   ```

3. See [UTILS_GUIDE.md](./UTILS_GUIDE.md) for usage examples

### 🚀 Future Enhancements

Planned utilities for future releases:
- Rate limiting utils
- Caching helpers (Redis integration)
- Email sending (with templates)
- File upload/download helpers
- Webhook verification utils
- API client generator (fetch/axios wrappers)

---

## [1.3.3] - Previous Release
(existing changelog continues...)
