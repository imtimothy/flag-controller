# Test Utilities

This directory defines the standard way to write tests in the API project.

## Test layers

| Layer | File name | Vitest project | Database | What the test proves |
|---|---|---|---|---|
| Route | `*.test.ts` | `unit` | None. Services are mocked. | The HTTP contract: status, body, and which service was called |
| Service | `*.test.ts` | `unit` | None. Repositories are mocked. | Branch logic, validation, and the errors a service throws |
| Repository | `*.db.test.ts` | `db` | PGlite | The SQL: the rows returned, filters, order, pages and constraints |
| Service integration | `*.db.test.ts` | `db` | PGlite | That a write with many steps commits or rolls back as one |

## Testing Rules

1. Route tests

- Use the test build function: `build()` from `test/app.js`.
- Services are already mocked for you through `mockServices`.
- Assert route behavior by:
  - checking response status/body
  - checking service calls with arguments (`toHaveBeenCalledExactlyOnceWith`, etc.)
- Do not mock repositories in route tests unless there is an edge case where a route intentionally bypasses services.

2. Service tests

- Build real service instances with `createServiceWithMocks` from `test/testUtils.js`.
- Mock repository behavior through `mockRepositories`.
- Mock other services through `mockServices`.
- `withTransaction` is a passthrough that runs the callback with `mockRepositories`. No transaction is opened.
- Mock repository calls inside `withTransaction` like any other.
- Assert:
  - service return values/errors
  - repository and dependent-service method calls and arguments
- When the behaviour depends on a commit, a rollback or a database constraint, write a service integration test instead (rule 4).

3. Repository tests

- Run against a real, migrated Postgres (PGlite). Name the file `*.db.test.ts` and import `db` from `test/db/testDb.js`.
- Do not register database hooks. Each test file gets its own database, each test starts with empty tables, and faker is seeded with a fixed value before each test.
- Seed data with the [factories and scenarios](#factories) in `test/db/`, never through the repository under test.
- Never assert on query-builder calls. A query rewrite that keeps behaviour must not break the test.

Each repository test covers every public method with:

- the returned shape for a happy path, using seeded rows;
- filters: soft-deleted (and, where relevant, archived) rows are excluded, and results are scoped by team, application or environment;
- order and pagination against more rows than one page, where the method sorts or pages;
- `get*` methods throw the not-found application error when the row is missing, and `find*` methods return null or empty;
- unique and foreign-key violations reach the caller and are recognised by the Postgres error helpers in `utils/pgErrors.js`.

Seed so a wrong query fails. A sort or filter test needs rows where the column under test orders or matches differently from the id, the other columns and the default sort. A lookup or count test needs at least one row that must not match. Otherwise a query that ignores its sort field or `where` clause still passes.

4. Service integration tests

- Write them as `*.db.test.ts` files, only for flows where transactions and constraints matter.
- Build the real service graph on the test database: real repositories, real `withTransaction` and real peer services. Only Better Auth (mocked in `setup.ts`) and network calls are mocked.
- Keep them few. Branch logic stays in the mocked service tests.

PGlite is a single-connection Postgres 17. These tests cannot prove:

- concurrency and row locks (`FOR UPDATE` blocking, races);
- connection pool behaviour;
- features specific to Postgres 18, which we run in production.

## Commands

- `pnpm test` runs the `unit` and `db` Vitest projects. `pnpm test:ci` does the same with merged coverage.
- `pnpm test:db` runs only the `db` project (`*.db.test.ts`). The unit project never starts PGlite.
- `pnpm vitest --project db <file>` runs one database test file in watch mode.

## Standard Setup

No explicit setup helper is required in tests.

- Vitest `mockReset: true` resets mock state automatically between tests.
- Import the helpers you need directly from `test/testUtils.js`.

## Route Test Pattern

```ts
import build from 'test/app.js';
import { mockServices } from 'test/testUtils.js';
describe('GET /feature-flags', () => {
  it('returns feature flags', async () => {
    vi.mocked(mockServices.featureFlagsService.getFeatureFlags).mockResolvedValue([{ key: 'flag-1' }]);

    const app = build();

    const response = await app.inject({
      method: 'GET',
      url: '/feature-flags',
    });

    expect(response.statusCode).toEqual(200);
    expect(mockServices.featureFlagsService.getFeatureFlags).toHaveBeenCalledExactlyOnceWith();
  });
});
```

## Service Test Pattern

```ts
import { createServiceWithMocks, mockRepositories } from 'test/testUtils.js';
describe('featureFlagService', () => {
  describe('createFlag', () => {
    it('creates a flag', async () => {
      vi.mocked(mockRepositories.featureFlags.findByKey).mockResolvedValue(null);

      const service = createServiceWithMocks.featureFlag;
      await service.createFlag({ key: 'flag-1' });

      expect(mockRepositories.featureFlags.findByKey).toHaveBeenCalledExactlyOnceWith('flag-1');
    });
  });
});
```

For a service that calls another service, mock the called service. Mock methods return `undefined` unless you provide a mock return value.

## The test database

The `db` project manages the database for you:

1. **Once per run** (`db/globalSetup.ts`): start one PGlite, apply the real migrations from `apps/api/drizzle`, and save a snapshot of the data directory.
2. **Once per file** (`db/testDb.ts`): start a new PGlite from the snapshot. Each file has its own database, so parallel workers never share state.
3. **Before each test**: seed faker with a fixed value, and set its reference date to `2026-01-01`.
4. **After each test**: truncate every application table.
5. **After the file**: close PGlite.

`db` is assigned in a `beforeAll` hook. Use it inside `it` or `beforeEach`, never at the top level of a `describe` block, where it is still `undefined`:

```ts
// Wrong: runs when the file loads, before the database exists.
const repository = createFeatureFlagsRepository(db);

// Right: runs inside the test.
it('...', async () => {
  const repository = createFeatureFlagsRepository(db);
});
```

## Factories

`test/db/factories.ts` has one factory for each table: `insert<Entity>(db, overrides?)`. A factory inserts one valid row with raw Drizzle and returns it.

```ts
import { insertApplication, insertFeatureFlag } from 'test/db/factories.js';

// Creates the organization, team, application and both environments, then the flag.
const flag = await insertFeatureFlag(db);

// Shares one application between two flags, and sets the values the test asserts on.
const application = await insertApplication(db, { name: 'checkout' });
await insertFeatureFlag(db, { applicationId: application.id, key: 'new-cart' });
await insertFeatureFlag(db, { applicationId: application.id, key: 'old-cart', archived: true });
```

- **Missing parents are created.** If you do not pass a required parent id, the factory creates the parent row. Pass the parent id when rows must share a parent.
- **Overrides win.** Faker fills the data columns that you do not pass. State columns (`deletedAt`, `archived`, `enabled`) keep their schema defaults, and nullable foreign keys stay null.
- **Fake data repeats.** The fixed seed gives the same values on every run, so a failing test fails the same way when you run it again. Await factories one after the other. With `Promise.all`, the order of faker calls can change between runs.
- **Pass every value you assert on.** Never assert on a value that faker chose. If a value is in an `expect`, it is in an override.

| Factory | Parents it creates when missing |
|---|---|
| `insertOrganization`, `insertUser`, `insertVerification`, `insertSsoProvider`, `insertFractional`, `insertLog` | None |
| `insertSession`, `insertAccount` | User |
| `insertTeam` | Organization |
| `insertMember` | Organization, user |
| `insertTeamMember` | Team, user |
| `insertInvitation` | Organization, inviting user |
| `insertApplication` | Team |
| `insertEnvironment` | Application. The key is `development` unless you pass one. |
| `insertContext`, `insertSegment` | Application |
| `insertFeatureFlag` | Application, with its development and production environments |
| `insertFlagVariation` | Feature flag |
| `insertFlagEnvironment` | Feature flag, an environment of the flag's application, default variation |
| `insertRule` | Environment. `flagId`, `segmentId` and the serve targets stay null unless you pass them. |

## Scenarios

`test/db/scenarios.ts` builds graphs of rows that many tests need. A scenario is made from factories and returns every row by name.

```ts
import { seedFlagWithRollout } from 'test/db/scenarios.js';

// A boolean flag with `on` and `off` variations. In each environment it serves `off` by default,
// `on` to a segment, and a 20/80 rollout to everyone else.
const { flag, segment, variations, development, production } = await seedFlagWithRollout(db);

development.flagEnvironment; // the flag in development
development.segmentTargetingRule; // serves variations.on to the segment
development.rolloutRule; // serves development.rollout
```

- Use a scenario when the shape of the graph is the point, not the values.
- Add a scenario when three or more tests build the same graph.
- Keep scenarios small. A scenario that grows a field for every caller is hard to read.
- Assert on rows from the returned graph (`flag.id`, `production.environmentId`), not on faker values.

## Repository Test Pattern

```ts
// featureFlagsRepository.db.test.ts
import createFeatureFlagsRepository from 'repositories/featureFlagsRepository.js';
import { insertApplication, insertFeatureFlag } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';

describe('featureFlagsRepository', () => {
  describe('list', () => {
    it('leaves out archived and soft-deleted flags', async () => {
      const application = await insertApplication(db);
      await insertFeatureFlag(db, { applicationId: application.id, key: 'live' });
      await insertFeatureFlag(db, { applicationId: application.id, key: 'archived', archived: true });
      await insertFeatureFlag(db, { applicationId: application.id, key: 'deleted', deletedAt: new Date() });

      const rows = await createFeatureFlagsRepository(db).list({ pagination: { limit: 10 } });

      expect(rows.map((row) => row.key)).toEqual(['live']);
    });
  });
});
```

### Common cases

**Order and pagination.** Insert rows out of order, and insert more rows than one page:

```ts
it('pages in key order, and count matches the unpaged total', async () => {
  const application = await insertApplication(db);
  for (const key of ['e', 'a', 'd', 'b', 'c']) {
    await insertFeatureFlag(db, { applicationId: application.id, key });
  }
  const repository = createFeatureFlagsRepository(db);

  const page = await repository.list({ pagination: { limit: 2, offset: 2 } });

  expect(page.map((row) => row.key)).toEqual(['c', 'd']);
  expect(await repository.count()).toBe(5);
});
```

**Missing rows.**

```ts
it('throws NotFoundError from getById, and findById returns null', async () => {
  const repository = createFeatureFlagsRepository(db);

  await expect(repository.getById('missing')).rejects.toBeInstanceOf(NotFoundError);
  expect(await repository.findById('missing')).toBeNull();
});
```

**Constraints.** Let the real constraint fire, then check the error that reaches the caller:

```ts
it('rejects a duplicate key in the same application', async () => {
  const flag = await insertFeatureFlag(db, { key: 'new-cart' });

  const error = await createFeatureFlagsRepository(db)
    .create({ applicationId: flag.applicationId, key: 'new-cart', description: 'Duplicate' })
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(ConflictError);
  expect(isUniqueViolation(error)).toBe(true);
});
```

**State after a write.** Read the table with Drizzle directly, not with the repository under test:

```ts
it('soft-deletes the flag', async () => {
  const flag = await insertFeatureFlag(db);

  await createFeatureFlagsRepository(db).softDeleteMany([flag.id]);

  const [row] = await db.select().from(featureFlags).where(eq(featureFlags.id, flag.id));
  expect(row?.deletedAt).toBeInstanceOf(Date);
});
```

## Service Integration Test Pattern

Build the real graph with `createDbServices` from `test/db/services.js`. It wires the same functions that production uses:

```ts
const services = createDbServices(db);
```

Seed the actor as a member of the team that owns the data, because the services check write access:

```ts
it('stores the flag with its variations, flag environments and log rows', async () => {
  const user = await insertUser(db);
  const team = await insertTeam(db);
  await insertTeamMember(db, { teamId: team.id, userId: user.id });
  const application = await insertApplication(db, { teamId: team.id });
  await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Development });
  await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Production });
  const { featureFlagService } = createDbServices(db);

  const flag = await featureFlagService.createFeatureFlag({
    actor: { id: user.id, email: user.email },
    applicationId: application.id,
    defaultVariationKey: 'off',
    description: 'New cart',
    enabled: false,
    key: 'new-cart',
    type: FeatureFlagType.Boolean,
    variations: { on: true, off: false },
  });

  expect(await db.select().from(flagVariations).where(eq(flagVariations.flagId, flag.id))).toHaveLength(2);
  expect(await db.select().from(flagEnvironments).where(eq(flagEnvironments.flagId, flag.id))).toHaveLength(2);
  expect(await db.select().from(logs).where(eq(logs.subjectId, flag.id))).toContainEqual(
    expect.objectContaining({ action: ActionType.Create, subjectType: SubjectType.FeatureFlag }),
  );
});
```

To prove a rollback, make a later step fail and check that no row from the call is left:

```ts
it('stores nothing when a later step fails', async () => {
  const application = await insertApplication(db);

  await expect(
    createWithTransaction(db)(async (repositories) => {
      await repositories.featureFlagsRepository.create({
        applicationId: application.id,
        key: 'half',
        description: 'x',
      });
      throw new Error('step 2 failed');
    }),
  ).rejects.toThrow('step 2 failed');

  expect(await db.select().from(featureFlags)).toEqual([]);
});
```

## Pitfalls

- **Rows have no order without `ORDER BY`.** If a method does not sort, compare with `expect.arrayContaining`, or sort the result in the test.
- **Factory timestamps are random.** Factories set `createdAt` and `updatedAt` to a recent faker date. To test sorting or filtering by time, pass explicit dates.
- **Whole-row `toEqual` is brittle.** Rows have generated ids and timestamps. Use `toMatchObject` with the values you passed, or compare ids.
- **Do not use the repository to seed or verify itself.** A bug in the repository then hides in both the setup and the check.
- **Inside a transaction, use only the transaction's handle.** PGlite has one connection. A query on `db` while a transaction is open waits for the transaction to end, and the test hangs until it times out. Use the repositories that `withTransaction` passes to the callback, and check the result with `db` after the callback returns.
