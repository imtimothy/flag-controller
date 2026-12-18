# Test Utilities

This directory defines the standard way to write tests in the API project.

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

3. Repository tests

- Run against a real, migrated Postgres (PGlite). Name the file `*.db.test.ts` and import `db` from `test/db/testDb.js`.
- Do not register database hooks. Each test file gets its own database, each test starts with empty tables, and faker is seeded with a fixed value before each test.
- Seed data with raw Drizzle, never through the repository under test.
- Never assert on query-builder calls. A query rewrite that keeps behaviour must not break the test.
- Some repositories still have mock-based tests that use `mockDb()`. Do not add new ones. Move a repository to the database when you change it, and delete its mock-based test.

Each repository test covers every public method with:

- the returned shape for a happy path, using seeded rows;
- filters: soft-deleted (and, where relevant, archived) rows are excluded, and results are scoped by team, application or environment;
- order and pagination against more rows than one page, where the method sorts or pages;
- `get*` methods throw the not-found application error when the row is missing, and `find*` methods return null or empty;
- unique and foreign-key violations reach the caller and are recognised by the Postgres error helpers in `utils/pgErrors.js`.

PGlite is a single-connection Postgres 17. These tests cannot prove:

- concurrency and row locks (`FOR UPDATE` blocking, races);
- connection pool behaviour;
- features specific to Postgres 18, which we run in production.

## Commands

- `pnpm test` runs the `unit` and `db` Vitest projects. `pnpm test:ci` does the same with merged coverage.
- `pnpm test:db` runs only the `db` project (`*.db.test.ts`). The unit project never starts PGlite.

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

## Repository Test Pattern

```ts
// organizationsRepository.db.test.ts
import { organizations } from 'db/schema/auth.js';
import createOrganizationsRepository from 'repositories/organizationsRepository.js';
import { db } from 'test/db/testDb.js';

describe('organizationsRepository', () => {
  describe('getBySlug', () => {
    it('returns the organization with the slug', async () => {
      await db.insert(organizations).values({ id: 'org-1', name: 'Org 1', slug: 'org-1', createdAt: new Date() });

      const result = await createOrganizationsRepository(db).getBySlug('org-1');

      expect(result).toEqual({ id: 'org-1', name: 'Org 1' });
    });
  });
});
```
