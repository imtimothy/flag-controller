# Feature Flag API

## Getting started

The API requires Node.js (according to the `.nvmrc` file at the root of the repository) and pnpm (version pinned in the root `package.json`). Install workspace dependencies from the repository root, then run API commands from `apps/api`.

1. Install the workspace dependencies:
   ```bash
   pnpm install
   ```

2. Navigate to the API app directory:
    ```bash
    cd apps/api
    ```

3. Ensure PostgreSQL is running and create a database that matches the `DATABASE_URL` in your environment. See [Database](#database) below.

4. Create the API environment file and update the database connection details:
    ```bash
    cp .env.example .env
    ```

5. Build the shared libraries (`libs/shared-*`), which the API imports at runtime:
    ```bash
    pnpm --filter 'flag-controller-api^...' build
    ```

The API runs database migrations automatically when it starts. To start it:

1. Start the server from the `apps/api` directory:
   ```bash
   pnpm start
   ```

`pnpm start` builds the API and starts the compiled server. It listens on `HOST` (default `127.0.0.1`) and `PORT` (default `8080`); set `HOST=0.0.0.0` when running inside a container. The API will be available at [http://localhost:8080](http://localhost:8080), and the Swagger documentation is available at [http://localhost:8080/documentation](http://localhost:8080/documentation).

## Environment Variables

From the `apps/api` directory, copy the example file and fill in the required values:

```bash
cp .env.example .env
```

Each variable is documented inline in `.env.example`. If you're running via Docker Compose, the `environment:` block in `docker-compose.yml` documents which variables need Docker-specific values. Anything not listed there flows through from your `.env` as-is.

### Required variables

This is the one list of what the API needs to start. Everything else has a working default.

| Variable | Required |
| --- | --- |
| `DATABASE_URL` | Always, unless you set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` instead. |
| `BETTER_AUTH_SECRET` | When `NODE_ENV=production`. Generate one with `openssl rand -base64 32`. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | When `AUTH_PROVIDER=github`, which is the default. |
| `SSO_ISSUER`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET` | When `AUTH_PROVIDER=sso`. See [Setting up OpenID Connect (SSO)](#setting-up-openid-connect-sso). |

Each sign-in provider adds its own row here as it is added.

### OpenTelemetry

The API is instrumented with the OpenTelemetry Node SDK (`src/otel.setup.ts`), which traces
incoming HTTP requests, PostgreSQL queries and GraphQL operations.

`.env.example` ships it turned off (`OTEL_SDK_DISABLED=true`, both exporters `none`). The repo
runs no collector — there is no collector service in `docker-compose.yml` — so leaving the
exporters pointed at one means every export fails and the console fills with retry errors. It is
opt-in instead.

To see telemetry in your terminal without running anything else, enable the SDK and print it:

```
OTEL_SDK_DISABLED=false
OTEL_TRACES_EXPORTER=console
OTEL_METRICS_EXPORTER=console
```

To export to a real collector, enable the SDK, set both exporters to `otlp`, and point them at it.
Each exporter falls back to `OTEL_EXPORTER_OTLP_ENDPOINT`, then to `http://localhost:4318`:

```
OTEL_SDK_DISABLED=false
OTEL_TRACES_EXPORTER=otlp
OTEL_METRICS_EXPORTER=otlp
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:4318/v1/traces
OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=http://localhost:4318/v1/metrics
```

Restart the API after changing any of these. Note that `OTEL_SDK_DISABLED` is the SDK-wide kill
switch: while it is `true`, the exporter variables are ignored and no instrumentation is
registered at all.

## Available Scripts

Available scripts in package.json:

### `pnpm build`
Builds the application for production deployment

### `pnpm generate:migration`
Generates a new database migration file based on schema changes

### `pnpm migrate`
Runs pending database migrations

### `pnpm run:migration`
Generates a new migration and runs all pending database migrations. Use this after changing a Drizzle schema; for an existing checkout, use `pnpm migrate` to apply pending migrations without generating a new file.

### `pnpm start`
Builds the API and starts the compiled server

### `pnpm test`
Runs the test suite: the `unit` and `db` Vitest projects

### `pnpm test:db`
Runs only the database tests (`*.db.test.ts`) against an in-process PGlite. No Postgres install is needed

### `pnpm update:schemas`
Runs the repo-level flagd schema sync command for the local API package


## Learn More

To learn Fastify, check out the [Fastify documentation](https://www.fastify.io/docs/latest/).


### Database

We use Postgres for our database.

In order to use the database for local development:

1. Ensure [Postgres](https://www.postgresql.org/) is downloaded for local development.
2. Create a local database, for example:
   ```bash
   createdb feature-flag-db
   ```
   Or skip steps 1 and 2 and run `docker compose up -d db` from the repo root, which creates the same database.
3. Copy `.env.example` to `.env`. Its `DATABASE_URL` already matches the `db` service in `docker-compose.yml`. If you use your own Postgres, change the user and password in the URL to match it.
4. From the `apps/api` directory, apply the committed migrations with `pnpm migrate`. This updates the database with the existing Drizzle migrations in `drizzle`.

#### Migrations

If the database schemas in `src/db/schema` change, we will need to generate a migration.

We generate migrations from the `apps/api` directory with `pnpm generate:migration` ([Drizzle migration documentation](https://orm.drizzle.team/docs/migrations)). The generated SQL file is written to `drizzle`.

To apply pending migrations from the `apps/api` directory: `pnpm migrate`

To generate a migration from the `apps/api` directory: `pnpm generate:migration`.

To generate and apply a migration from the `apps/api` directory: `pnpm run:migration`

##### Automatic database migrations with `RUN_MIGRATIONS_ON_START`

The application runs migrations before starting by default and shuts down if migration fails. Set `RUN_MIGRATIONS_ON_START=false` to skip startup migrations.

`pnpm migrate` applies the committed migrations in `drizzle` without starting the server.

### CORS

The API requires credentials for CORS requests (`credentials: true`), which means wildcard (`*`) origins are not supported. You must specify explicit origins via the `CORS_ORIGIN` environment variable. By default, the API allows `http://localhost:3000`.

| Value | Behaviour |
|---|---|
| `http://localhost:3000` (default) | Allow the local development UI |
| `https://my-ui.example.com` | Allow a single origin |
| `http://localhost:3000,https://my-ui.example.com` | Allow multiple origins (comma-separated) |

#### Example `.env` entries

```
# Allow the local development UI (default)
CORS_ORIGIN=http://localhost:3000

# Restrict to a single origin
CORS_ORIGIN=https://my-ui.example.com

# Restrict to multiple origins (comma-separated)
CORS_ORIGIN=http://localhost:3000,https://my-ui.example.com
```

### Authentication (better-auth)

The API uses [better-auth](https://www.better-auth.com/) for server-side authentication.

> `BETTER_AUTH_URL` must point at this API and match the UI's value. See `.env.example` for details, and [Required variables](#required-variables) for what must be set.

The implementation is split across several files:

#### Auth instance configuration

In `src/auth.ts`, a `betterAuth` instance is created using the `better-auth/minimal` import with:

- **Database**: A Drizzle adapter backed by a PostgreSQL connection pool, using a dedicated auth schema defined in `src/db/schema/auth.ts`. The option `usePlural: true` maps to plural table names (`users`, `sessions`, `accounts`, etc.). Native transactions are on, which the SSO plugin requires. Database `after` hooks still run once the transaction commits.
- **Plugins**: The `organization` plugin (with teams enabled) adds multi-tenancy support (organizations, teams, members, invitations). With `AUTH_PROVIDER=sso`, the `sso` plugin is added as well.
- **Sign-in provider**: The provider comes from `AUTH_PROVIDER` (default `github`), read once at startup by `src/utils/getAuthConfig.ts`. The variables each provider needs are listed under [Required variables](#required-variables). OpenID Connect is described in [Setting up OpenID Connect (SSO)](#setting-up-openid-connect-sso). An unknown `AUTH_PROVIDER`, or a missing variable the provider needs, stops startup with a message naming the variable.
- **Trusted Origins**: The UI origin (`http://localhost:3000`) is explicitly trusted. With SSO, the issuer's origin is trusted too, so the API can reach an IdP on a private network.

#### Public configuration endpoint

`GET /api/config` needs no session. It tells the UI which sign-in method the API uses, so the login page starts the right flow without its own configuration:

```json
{
  "authProviders": [{ "id": "github", "label": "GitHub", "kind": "social" }],
  "features": {},
  "modes": {}
}
```

`kind` is `social` for GitHub and `oidc` for SSO, where `id` is `sso`. The response never includes client ids, secrets or the issuer.

#### Setting up the GitHub OAuth App

`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` come from a GitHub OAuth App you create yourself. Set its authorization callback URL to this API's callback, e.g. `http://localhost:8080/api/auth/callback/github`.

- [Creating an OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
- [Authorizing OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- [Scopes for OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)
- [Best practices for creating an OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/best-practices-for-creating-an-oauth-app)
- [better-auth GitHub provider](https://www.better-auth.com/docs/authentication/github)

#### Setting up OpenID Connect (SSO)

`AUTH_PROVIDER=sso` signs users in with any OpenID Connect identity provider, so no IdP needs its own code. Register a confidential web client in the IdP, then set:

```bash
AUTH_PROVIDER=sso
SSO_ISSUER=https://login.microsoftonline.com/<tenant>/v2.0
SSO_CLIENT_ID=...
SSO_CLIENT_SECRET=...
```

The client's redirect URI is `<BETTER_AUTH_URL>/api/auth/sso/callback/sso`, for example `http://localhost:8080/api/auth/sso/callback/sso`. The optional variables are described in `.env.example`.

At startup the API fetches `<SSO_ISSUER>/.well-known/openid-configuration`. If that fails, startup stops with the IdP's error. Endpoints in that document may live on other public HTTPS hosts than the issuer (Google uses `oauth2.googleapis.com`, `www.googleapis.com` and `openidconnect.googleapis.com`); they are accepted without further configuration. Only an IdP on a private network or plain `http` (a local Keycloak) must keep all of its endpoints on the `SSO_ISSUER` origin. Don't add IdP hosts to better-auth's `trustedOrigins`: a trusted origin is exempt from its SSRF checks.

**Behind a corporate proxy.** Some networks (for example Cisco Secure Access, Zscaler or Netskope) answer DNS lookups for IdP hosts with private addresses. Sign-in then fails with `resolves to a non-publicly-routable address`. better-auth blocks those addresses to prevent SSRF attacks. For local testing only, add the hosts named in the error to `trustedOrigins` in `src/auth.ts`.

| IdP | `SSO_ISSUER` |
| --- | --- |
| Entra ID | `https://login.microsoftonline.com/<tenant>/v2.0` |
| Okta | `https://<org>.okta.com` |
| Google | `https://accounts.google.com` |
| Keycloak | `https://<host>/realms/<realm>` |

**How users are identified.** A user is matched by the IdP's stable subject, stored in `users.external_id`, and never by email. The subject is the `oid` claim, falling back to `sub` when the IdP sends no `oid`. Set `SSO_CLAIM_EXTERNAL_ID` to use a different claim. If an email address already belongs to another user, sign-in fails instead of merging the two. Name, email and picture are refreshed from the IdP at every sign-in.

**Restricting sign-in.** `SSO_ALLOWED_EMAIL_DOMAINS` limits sign-in to exact email domains, and rejects an email the IdP marks as unverified. `SSO_ALLOWED_CLAIM` with `SSO_ALLOWED_CLAIM_VALUES` requires an ID token claim to hold one of the values, for example `hd` for a Google Workspace domain or `tid` for an Entra ID tenant. A rejected user is sent back to the login page with an error.

The logic lives in `src/utils/getAuthConfig.ts` (configuration and discovery) and `src/utils/ssoUser.ts` (subject resolution and restrictions). Providers come only from the environment, and registering one through the API is disabled.

- [better-auth SSO plugin](https://www.better-auth.com/docs/plugins/sso)
- [OpenID Connect Discovery](https://openid.net/specs/openid-connect-discovery-1_0.html)

#### Identity ownership modes

`IDENTITY_TEAMS_MODE` and `IDENTITY_APPLICATIONS_MODE` say whether Flag Controller (`local`, the default) or the identity provider (`external`) owns each entity. The teams mode covers team memberships too.

With an external mode, writes to that entity return `403` with the problem code `IDENTITY_MANAGED`, and the UI disables the matching create buttons and row actions. The team and application services call `assertLocallyManaged` from `src/utils/identityModes.ts` before every write. `GET /api/config` returns the modes to the UI.

| Set to `external` | API refuses | UI disables |
| --- | --- | --- |
| `IDENTITY_TEAMS_MODE` | Adding and removing team members, deleting a team | Create team, Add members, Remove member, Remove team |
| `IDENTITY_APPLICATIONS_MODE` | Creating, editing, moving and deleting an application | Create application, Remove application |

#### Auth route handler (passthrough to better-auth)

`src/utils/authHandler.ts` acts as a bridge between Fastify and better-auth's web-standard `Request`/`Response` API:

1. Constructs a standard `Request` object from the Fastify request (URL, method, headers via `fromNodeHeaders`, and body).
2. Delegates to `auth.handler(req)` — better-auth's built-in handler that manages all `/api/auth/*` sub-routes (sign-in, sign-up, callback, session, sign-out, etc.).
3. Maps the web-standard `Response` back onto the Fastify `reply` (status, headers, body).

This handler is registered as a catch-all on both GET and POST:
- `GET /api/auth/*` — `src/routes/get/api/auth.ts`
- `POST /api/auth/*` — `src/routes/post/api/auth.ts`

#### Session validation hook (pre-validation)

`src/hooks/checkSession.ts` is registered as a `preValidation` hook in `src/utils/setup.ts`, meaning it runs before every route handler:

1. **Whitelisted routes** (defined in `src/utils/routeWhitelisted.ts`) skip session checks entirely — these include `/flagd`, `/documentation`, `/healthz`, and `/api/auth/*` paths.
2. For all other routes, it calls `auth.api.getSession()` with the request headers (converted via `fromNodeHeaders`). This is better-auth's server-side session introspection — it reads the session cookie/token and validates it against the database.
3. If a valid session exists, user details (`id`, `email`, `name`) and the active organization ID are extracted from the session and attached to `request.user` as `organizationId`.
4. If no valid session is found, the hook short-circuits with a **401 Unauthorized** response.

#### Request flow

```
Incoming Request
       │
       ▼
  Is /api/auth/* ?  ──Yes──▶  authHandler  ──▶  auth.handler(req)  ──▶  better-auth handles
       │                                         (login, callback, session mgmt)
       No
       │
       ▼
  Is whitelisted? ──Yes──▶  Skip auth, proceed to route handler
       │
       No
       │
       ▼
  checkSession hook
       │
       ├─ auth.api.getSession() ──▶ valid session ──▶ attach request.user ──▶ route handler
       │
       └─ no session ──▶ 401 Unauthorized
```

#### Key design decisions

- **Minimal import** (`better-auth/minimal`) keeps the server-side bundle lean.
- **Web-standard bridge**: Since better-auth uses the Fetch API `Request`/`Response`, `authHandler` manually converts between Fastify's Node.js-style request and the web-standard API. `fromNodeHeaders` from `better-auth/node` handles header conversion.
- **Cookie-based sessions**: The UI client uses `createAuthClient` pointed at the API, and the API's CORS config sets `credentials: true` so direct browser→API auth requests can carry cookies. This permits the exchange but does not widen cookie scope. See "Known limitation: cross-origin cookie sharing" below for deployment implications.
- **Session over JWT for route protection**: Rather than decoding JWTs directly, protected routes rely on `auth.api.getSession()` which does a server-side database lookup — providing revocable sessions rather than stateless JWT validation.

#### Default organization creation

Since the platform does not yet support user-facing organization management, every new user is automatically placed into a **default organization** so they can immediately access the system's multi-tenant features (teams, applications, feature flags, etc.).

When a new user is created, the API automatically checks whether a default organization already exists. If it does, the user is added with the `owner` role. If it does not, the organization is created with the user as its owner. New sessions also set that organization's ID as the active organization.

#### Known limitation: cross-origin cookie sharing

The session cookie is issued by this API. If the UI is served from a different
origin than the API, the browser scopes the cookie to the API's hostname only.

Deployment topologies:

- **Same origin** (path-based routing, e.g. `example.com/api` and `example.com`): works out of the box.
- **Sibling subdomains** (e.g. `api.example.com` and `app.example.com`): set `AUTH_COOKIE_DOMAIN=example.com` in the API's environment. Better Auth will broaden the cookie's `Domain` attribute to the shared parent so both subdomains receive it. See `.env.example` for details.
- **Separate top-level domains** (e.g. `api.acme.com` and `app.other.io`): **not currently supported**. The `Domain` cookie attribute cannot span unrelated registrable domains regardless of configuration.

### flagd schemas

The flagd schemas are relied upon for routes which need to return data that is flagd compliant. The flagd schemas may need to be updated from time to time in the case that they may change.

The API package wrapper updates both committed schema JSON files and the generated shared TypeScript types. Run it from the `apps/api` directory:
`pnpm update:schemas`

CI runs the same sync flow and fails if it regenerates changes, so committed schema and type artifacts cannot silently drift.

#### Understanding how our database schema aligns with the flagd schema

Our `segments` align with the `$evaluators` object and therefore each `$evaluator` is a `segment` where each `flag`references a `segment` or `$evaluator` via a reference.

The following is an example of the flagd schema and how it references evaluators. Note that evaluators can be shared across feature flags.

```
{
  "$schema": "https://flagd.dev/schema/v0/flags.json",
  "flags": {
    "feature-1": {
      "state": "ENABLED",
      "defaultVariant": "false",
      "variants": {
        "true": true,
        "false": false
      },
      "targeting": {
        "if": [
          {
            "$ref": "emailWithFaas"
          },
          "true"
        ]
      }
    },
    "feature-2": {
      "state": "ENABLED",
      "defaultVariant": "false",
      "variants": {
        "true": true,
        "false": false
      },
      "targeting": {
        "if": [
          {
            "$ref": "emailWithFaas"
          },
          "true"
        ]
      }
    }
  },
  "$evaluators": {
    "emailWithFaas": {
      "ends_with": [
        {
          "var": "email"
        },
        "@faas.com"
      ]
    }
  }
}
```

#### Context evaluation
When mapping our DB schema to flagd, we may run into a case where a rule's condition needs to point to a subproperty of a context, for example `user.country` where `user` is the context and `country` is the attribute. To map this to the flagd schema, we can use simple dot notation to convey this as our `var`:

```
...
"targeting": {
  "if": [
    {
      "in": [
        {
          "var": "user.country" <-- Points to an object of user and the property of country
        },
        [
          "us",
          "ca"
        ]
      ]
    },
    "true"
  ]
}
...
```

`and`scenarios take in an array of conditions with the last value being the variation

`if` allows you to write if else statements by following a `[condition, variation match, else condition, else condition's variation match]`

`sem_ver` allows you to declare the context, operator, and version via this pattern
```
"sem_ver": [
  {
    "var": "version" <- context
  },
  ">=", <- operator
  "1.7.0" <- version
]
```


Fractional operations (rollouts) also have a distinct pattern in their definition. For example, a fractional rule which serves a variant of `red` or a variant of `green` based on a context value of `email` would look like this:
```
"fractional": [
  // Note using `cat` and `$flagd.flagKey` is the suggested default to seed your hash value and prevent bucketing collisions
  {
    "cat": [
      { "var": "$flagd.flagKey" },
      { "var": "email" } <- the context
    ]
  },
  // Split definitions contain an array with a variant and weight
  // Weights are relative — [50, 50] is equivalent to [1, 1]
  [
    "red", <- variant
    50 <- weight
  ],
  [
    "green", <- variant
    50 <- weight
  ]
]
```

For our usage, our rules will have some conditions that live as part of the rule definition. That would look more like this where the `fractional` variation serving is the `variant` argument:
```
"if": [
  {
    "==": [
      {
        "var": "user.language"
      },
      "english"
    ]
  },
  {
  "fractional": [
    {
      "cat": [
        { "var": "$flagd.flagKey" },
        { "var": "email" }
      ]
    },
    [
      "red",
      50
    ],
    [
      "green",
      50
    ]
  ]
  }
]
```

#### Fractionals and their relationship to rules

A **fractional** represents a weight-based rollout strategy served by a rule. The `rules` table owns the relationship: a rule points at what it serves through `serve_fractional_id` (a `fractionals` row) or `serve_variation_id` (a `flag_variations` row). The `rule_serve_target_at_most_one_check` constraint ensures a rule never sets both at once.

##### Condition-less rules

A rule's `conditions` column defaults to an empty array, so a rule can serve a fractional or variation without any conditions attached.

##### Fractional types

The `type` column on the `fractionals` table is constrained to one of two values:

| Type | `var` value | Description |
|---|---|---|
| `contextual` | A context attribute string (e.g. `email`, `user.id`) | The attribute referenced by `var` is concatenated with the flag key to seed the hashing algorithm. This ensures deterministic bucketing — the same context value always resolves to the same variant. |
| `weight-only` | `null` | No context attribute is used. Traffic is split purely by the defined weights without deterministic bucketing tied to a specific attribute. |

##### Weights

The `weights` column stores an array of `[variationId, weight]` tuples. Weights are **relative**, not absolute — for example, `[50, 50]` produces the same distribution as `[1, 1]`. Each tuple maps a variant to its proportional share of traffic.

## Architecture: Repository & Service Layer

The API follows a **Route → Service → Repository** pattern with predictable, low-surprise method contracts. This ensures that callers can reason about method behavior without reading implementation details.

### Core Principles

- **Predictable naming**: Use a small set of verbs with stable meanings (find, get, list, create, update, softDelete, hardDelete, restore, count, exists)
- **Explicit pagination**: Collections must be bounded by pagination or an explicit limit; no unbounded reads, a limit of -1 means no limit is applied
- **Soft-delete by default**: Soft-deleted rows are excluded unless explicitly requested via `include.deleted: true`
- **Opt-in relationships**: Related data is included through explicit `with` options
- **Clear responsibility**: Repositories handle persistence; Services orchestrate business logic, authorization, and mapping

### Method Naming Contract

| Verb | Return | Null Behavior | Usage |
|------|--------|---------------|-------|
| `findById` | Single record | Returns `null` | Optional reads |
| `getById` | Single record | Throws error | Required reads |
| `list` | Collection | Paginated | Many records (always paginated) |
| `count` | Number | N/A | Record counts |
| `exists` | Boolean | N/A | Existence checks |
| `create`, `update`, `softDelete`, `hardDelete`, `restore` | Mutation result | Varies | CRUD operations |

**Hard rule**: The same verb must mean the same thing across all entities. If `findById` returns null for teams, it returns null for applications too.

### Layer Responsibilities

**Repository Layer** (`repositories/`):
- Focus on database operations and query construction
- Join tables when necessary for efficiency
- Exclude soft-deleted rows by default
- Return nullable or thrown errors based on verb
- Keep method names short; type context is clear

**Service Layer** (`services/`):
- Add entity name to methods for clarity (e.g., `getTeamById`, `listApplications`)
- Orchestrate across repositories
- Apply business rules
- Call other services for meaningful orchestration
- Own transaction boundaries: wrap multi-step writes in `withTransaction` (see [Transactions](#transactions))

**Route Layer** (`routes/`):
- Delegate to services
- Map HTTP requests to service call parameters
- Handle HTTP-level concerns (status codes, headers)

### Transactions

Only services should start and end transactions. Repositories never create one.

Services get `withTransaction` (`utils/withTransaction.ts`), which runs the callback with repositories bound to a transaction. Throwing rolls back; returning commits.

```ts
return withTransaction(async (repos) => {
  const rules = await repos.rulesRepository.hardDeleteMany(ids);
  await repos.logsRepository.createMany(rules.map((rule) => toDeleteLog(rule, actorId)));
  return rules;
});
```

- Use the callback's `repos`, not the service's outer `repositories`.
- Repository methods that lock rows (`SELECT ... FOR UPDATE`) rely on the caller's transaction, so always call them through `withTransaction`.

#### Calling services inside a transaction

The `withTransaction` callback gets `services` bound to the transaction. Call other services through them, not the ones in your closure, which open a new transaction. An error inside a transaction fails all of it, so don't catch it and continue.

### Filter Groups

Repositories can use the generic `FilterGroup<T>` type to express explicit AND and OR conditions:

Fields within each filter object are combined with AND. For example, logs can select entries matching a search term that are either associated with one of the team's applications or are team-specific entries for that team:

```ts
const filters: FilterGroup<LogsFilterFields> = {
  and: { search: 'checkout' },
  or: [
    { applicationIds: ['app-1'] },
    {
      subjectTypes: [SubjectType.Team],
      subjectIds: ['team-1'],
    },
  ],
};
```

### Examples

```typescript
// Repository: predictable, compact names
const team = await teamsRepository.findById(teamId, {
  with: { applications: true }
});

const result = await teamsRepository.list({
  filters: { search: 'platform' },
  with: { applications: true },
  sort: { field: 'name', direction: ColumnSortingDirection.ASC },
  pagination: { offset: 10, limit: 25 }
});

// Service: entity name included for readability
const team = await teamsService.getTeamById(teamId, {
  with: { applications: true }
});

const teams = await teamsService.listTeams({
  filters: { search: 'platform' },
  pagination: { page: 1, rows: 25 }
});
```

### Soft-Delete Contract

- Soft-deleted records are **excluded by default** in all reads
- Use `filters: { include: { deleted: true }}` to include soft-deleted rows
- Use `softDeleteById(id)` for reversible deletion
- Use `restoreById(id)` to restore soft-deleted records
- Reserve `hardDeleteById(id)` for compliance or maintenance only

### Best Practices Checklist

- [ ] Does the verb clearly signal one vs. many and null vs. throw behavior?
- [ ] Are collections paginated or explicitly limited?
- [ ] Are soft-deleted rows excluded by default?
- [ ] Are related records included only via explicit `with` options?
- [ ] Are filters grouped under `filters` rather than spread across many overloads?
- [ ] Does the service expose a controller-friendly shape?
- [ ] Would a caller guess the behavior from the method name alone?


### Testing

The **canonical test patterns** are documented in [src/test/README.md](./src/test/README.md). Follow those guidelines for route, service, and repository tests.

#### Route Tests (Most Common)

Use the bare `build()` function and mock services via `mockServices` from `test/testUtils.js`:

```ts
import build from 'test/app.js';
import { mockServices } from 'test/testUtils.js';

describe('POST /feature-flag', () => {
  it('creates a feature flag', async () => {
    vi.mocked(mockServices.featureFlagService.createFeatureFlag)
      .mockResolvedValue({ id: 'flag-1', key: 'my-flag' });

    const app = build();
    const response = await app.inject({
      method: 'POST',
      url: '/application/test/feature-flag',
      body: { key: 'my-flag' },
    });

    expect(response.statusCode).toEqual(200);
    expect(mockServices.featureFlagService.createFeatureFlag).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: 'my-flag' })
    );
  });
});
```

For a complete example, see [feature-flag.test.ts](./src/routes/post/application/[applicationId]/__tests__/feature-flag.test.ts).

#### Service Tests

Build real service instances with `createServiceWithMocks` and mock repositories. When a service calls another service, configure and assert that dependency through `mockServices` rather than mocking the dependency's repositories. See the [service test pattern](./src/test/README.md#service-test-pattern).

```ts
import { createServiceWithMocks, mockRepositories } from 'test/testUtils.js';

describe('featureFlagService', () => {
  it('creates a flag', async () => {
    vi.mocked(mockRepositories.featureFlags.findByKey).mockResolvedValue(null);

    const service = createServiceWithMocks.featureFlag;
    const result = await service.createFlag({ key: 'my-flag' });

    expect(result.key).toEqual('my-flag');
  });
});
```

#### Repository Tests

Repository tests run against a real, migrated Postgres (PGlite) in `*.db.test.ts` files. Seed rows with the factories in `test/db/factories.ts`. See the [repository test rules](./src/test/README.md) for the checklist, the factories and scenarios, and the known gaps.

```ts
import { insertOrganization } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';

describe('organizationsRepository', () => {
  it('finds an organization by slug', async () => {
    const organization = await insertOrganization(db, { name: 'Org 1', slug: 'org-1' });

    const result = await createOrganizationsRepository(db).getBySlug('org-1');

    expect(result).toEqual({ id: organization.id, name: 'Org 1' });
  });
});
```


### On data creation for the benefit of the user

#### Why do we create two records - one for development and one for production?
You may notice that items like feature flags through `POST /application/:applicationName/feature-flag` and segments through `POST /application/:applicationName/segment` are automatically created for the user twice - one for development and one for production. This is because instead of creating an interface where the user needs to hit the api twice, we go with the current default of there being only two environments and create the items for them through our initial `POST` request.

We will need to account for more environments in the future post-MLP, but it is important to understand why the code is creating two of these items and two entries for the audit logs as well - to create a more seamless, hands-off approach in the creation of records.


#### Audit log entries
Every CUD operation *must* write to the `logs` table. We need to ensure each route writes to the `logs` table so that every action has a recorded event.

## FAQ / Troubleshooting
1. Issue: When starting the API with `pnpm start`, you encounter `Module not found`.
- Solution: The shared libraries haven't been built yet. Build them as described in step 5 of [Getting started](#getting-started).

2. Failure to update schemas when running `pnpm update:schemas`
- This is common behind corporate proxies or networks that use TLS-intercepting certificates not trusted by Node.js.
- Recommended solution: Point Node.js at your corporate CA certificate so TLS verification remains intact:
  ```bash
  NODE_EXTRA_CA_CERTS=/path/to/corporate-ca.pem pnpm update:schemas
  ```
- Last resort (**local development only**): Disable certificate verification entirely:
  ```bash
  NODE_TLS_REJECT_UNAUTHORIZED=0 pnpm update:schemas
  ```
  ⚠️ **Never use `NODE_TLS_REJECT_UNAUTHORIZED=0` in production or CI** — it disables all TLS verification and exposes you to man-in-the-middle attacks.

3. Issue: The API console keeps logging `Export retry time ... exceeds remaining timeout` and `PeriodicExportingMetricReader: metrics export failed`.
- Cause: OpenTelemetry is enabled with an `otlp` exporter, so the API sends telemetry to a collector (`http://localhost:4318` unless you configure an endpoint), and no collector is listening. Every export fails. The API keeps working; only the telemetry is dropped.
- `.env.example` ships OpenTelemetry turned off, so you are seeing this either because you turned it on, or because your `.env` predates that change and still sets the exporters to `otlp`.
- Solution: In the OpenTelemetry section of `apps/api/.env`, turn it off the way `.env.example` does, then restart the API:
  ```
  OTEL_SDK_DISABLED=true
  OTEL_TRACES_EXPORTER=none
  OTEL_METRICS_EXPORTER=none
  ```
- To keep the telemetry but stop the failures, set the exporters to `console` instead and they print to the terminal. See [OpenTelemetry](#opentelemetry) for exporting to a real collector.