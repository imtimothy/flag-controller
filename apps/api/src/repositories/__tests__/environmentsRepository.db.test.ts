// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { EnvironmentKey } from 'shared-types';

import createEnvironmentsRepository from 'repositories/environmentsRepository.js';
import { environments } from 'db/schema/environments.js';
import {
  insertApplication,
  insertEnvironment,
  insertFlagEnvironment,
  insertLog,
  insertRule,
  insertTeam,
} from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { ConflictError, NotFoundError } from '../../errors/AppError.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** Inserts application `<id>` with environments `<id>-dev` (created on `day`) and `<id>-prod` (created the day after). */
async function insertApplicationWithEnvironments(id: string, day: number) {
  const application = await insertApplication(db, { id });
  const development = await insertEnvironment(db, {
    id: `${id}-dev`,
    applicationId: id,
    key: EnvironmentKey.Development,
    createdAt: new Date(Date.UTC(2026, 0, day)),
  });
  const production = await insertEnvironment(db, {
    id: `${id}-prod`,
    applicationId: id,
    key: EnvironmentKey.Production,
    createdAt: new Date(Date.UTC(2026, 0, day + 1)),
  });
  return { application, development, production };
}

describe('environmentsRepository', () => {
  describe('findOwningTeamId', () => {
    it('returns the id of the team that owns the environment application', async () => {
      await insertEnvironment(db);
      const team = await insertTeam(db, { id: 'team-1' });
      const application = await insertApplication(db, { teamId: team.id });
      await insertEnvironment(db, { id: 'env-1', applicationId: application.id });

      expect(await createEnvironmentsRepository(db).findOwningTeamId('env-1')).toBe('team-1');
    });

    it('returns null when the environment does not exist', async () => {
      await insertEnvironment(db);

      expect(await createEnvironmentsRepository(db).findOwningTeamId('missing')).toBeNull();
    });
  });

  describe('create', () => {
    it('inserts the environment and returns the row', async () => {
      const application = await insertApplication(db);

      const result = await createEnvironmentsRepository(db).create({
        applicationId: application.id,
        key: EnvironmentKey.Production,
      });

      expect(result).toEqual({
        id: expect.any(String),
        applicationId: application.id,
        key: EnvironmentKey.Production,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
      });
      expect(await db.select().from(environments)).toEqual([result]);
    });

    it('allows the same key in another application', async () => {
      await insertEnvironment(db, { key: EnvironmentKey.Development });
      const application = await insertApplication(db);

      await createEnvironmentsRepository(db).create({ applicationId: application.id, key: EnvironmentKey.Development });

      expect(await db.select().from(environments).where(eq(environments.key, EnvironmentKey.Development))).toHaveLength(
        2,
      );
    });

    it('throws a ConflictError wrapping the unique violation on a duplicate key in the application', async () => {
      const application = await insertApplication(db);
      await insertEnvironment(db, { id: 'existing', applicationId: application.id, key: EnvironmentKey.Development });

      const error = await createEnvironmentsRepository(db)
        .create({ applicationId: application.id, key: EnvironmentKey.Development })
        .catch((error: unknown) => error);

      expect(error).toBeInstanceOf(ConflictError);
      expect(error).toMatchObject({ status: 409, errors: [{ field: 'key', code: 'DUPLICATE' }] });
      expect(isUniqueViolation(error)).toBe(true);
      expect((await db.select().from(environments)).map(({ id }) => id)).toEqual(['existing']);
    });

    it('rejects a missing application as a foreign key violation', async () => {
      const error = await createEnvironmentsRepository(db)
        .create({ applicationId: 'missing', key: EnvironmentKey.Development })
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
    });
  });

  describe('createMany', () => {
    it('inserts every environment and returns the rows in payload order', async () => {
      const application = await insertApplication(db);

      const result = await createEnvironmentsRepository(db).createMany([
        { applicationId: application.id, key: EnvironmentKey.Development },
        { applicationId: application.id, key: EnvironmentKey.Production },
      ]);

      expect(result.map(({ applicationId, key }) => ({ applicationId, key }))).toEqual([
        { applicationId: application.id, key: EnvironmentKey.Development },
        { applicationId: application.id, key: EnvironmentKey.Production },
      ]);
      expect(await db.select().from(environments).orderBy(environments.key)).toEqual(result);
    });

    it('returns an empty list for no payloads and writes nothing', async () => {
      expect(await createEnvironmentsRepository(db).createMany([])).toEqual([]);
      expect(await db.select().from(environments)).toEqual([]);
    });

    it('rejects a duplicate key in the application as a unique violation', async () => {
      const application = await insertApplication(db);

      const error = await createEnvironmentsRepository(db)
        .createMany([
          { applicationId: application.id, key: EnvironmentKey.Development },
          { applicationId: application.id, key: EnvironmentKey.Development },
        ])
        .catch((error: unknown) => error);

      expect(error).toBeInstanceOf(ConflictError);
      expect(isUniqueViolation(error)).toBe(true);
    });

    it('rejects a missing application as a foreign key violation', async () => {
      const error = await createEnvironmentsRepository(db)
        .createMany([{ applicationId: 'missing', key: EnvironmentKey.Development }])
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
    });
  });

  describe('findById', () => {
    it('returns the environment', async () => {
      await insertEnvironment(db);
      const application = await insertApplication(db);
      const environment = await insertEnvironment(db, {
        id: 'env-1',
        applicationId: application.id,
        key: EnvironmentKey.Production,
      });

      expect(await createEnvironmentsRepository(db).findById('env-1')).toEqual({
        id: 'env-1',
        applicationId: application.id,
        key: EnvironmentKey.Production,
        createdAt: environment.createdAt,
        updatedAt: environment.updatedAt,
      });
    });

    it('returns null when the environment does not exist', async () => {
      await insertEnvironment(db);

      expect(await createEnvironmentsRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('getById', () => {
    it('returns the environment', async () => {
      await insertEnvironment(db, { key: EnvironmentKey.Development });
      await insertEnvironment(db, { id: 'env-1', key: EnvironmentKey.Production });

      expect(await createEnvironmentsRepository(db).getById('env-1')).toMatchObject({
        id: 'env-1',
        key: EnvironmentKey.Production,
      });
    });

    it('throws NotFoundError when the environment does not exist', async () => {
      await insertEnvironment(db);

      await expect(createEnvironmentsRepository(db).getById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('findByKey', () => {
    it('returns the environment with the key in the given application', async () => {
      await insertApplicationWithEnvironments('other', 1);
      const { application, production } = await insertApplicationWithEnvironments('app', 3);

      expect(await createEnvironmentsRepository(db).findByKey(application.id, EnvironmentKey.Production)).toEqual(
        production,
      );
    });

    it('returns null when the application has no environment with the key', async () => {
      const application = await insertApplication(db);
      await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Development });
      await insertEnvironment(db, { key: EnvironmentKey.Production });

      expect(await createEnvironmentsRepository(db).findByKey(application.id, EnvironmentKey.Production)).toBeNull();
    });
  });

  describe('getByKey', () => {
    it('returns the environment', async () => {
      const { application } = await insertApplicationWithEnvironments('app', 1);

      expect(await createEnvironmentsRepository(db).getByKey(application.id, EnvironmentKey.Development)).toMatchObject(
        { id: 'app-dev' },
      );
    });

    it('throws NotFoundError when the application has no environment with the key', async () => {
      const application = await insertApplication(db);

      await expect(
        createEnvironmentsRepository(db).getByKey(application.id, EnvironmentKey.Development),
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('list', () => {
    it('returns environment rows sorted by createdAt ascending by default', async () => {
      const { development, production } = await insertApplicationWithEnvironments('app-b', 3);
      await insertApplicationWithEnvironments('app-a', 1);

      const result = await createEnvironmentsRepository(db).list({ pagination: ALL });

      expect(result.map(({ id }) => id)).toEqual(['app-a-dev', 'app-a-prod', 'app-b-dev', 'app-b-prod']);
      expect(result.slice(2)).toEqual([development, production]);
    });

    it('sorts by the requested field and direction', async () => {
      await insertApplicationWithEnvironments('app-a', 1);
      await insertApplicationWithEnvironments('app-b', 3);

      const result = await createEnvironmentsRepository(db).list({
        pagination: ALL,
        sort: { field: 'createdAt', direction: ColumnSortingDirection.DESC },
      });

      expect(result.map(({ id }) => id)).toEqual(['app-b-prod', 'app-b-dev', 'app-a-prod', 'app-a-dev']);
    });

    it('returns the requested page', async () => {
      await insertApplicationWithEnvironments('app-a', 1);
      await insertApplicationWithEnvironments('app-b', 3);

      const page = await createEnvironmentsRepository(db).list({ pagination: { limit: 2, offset: 1 } });

      expect(page.map(({ id }) => id)).toEqual(['app-a-prod', 'app-b-dev']);
    });

    it('scopes environments to the application', async () => {
      await insertApplicationWithEnvironments('app-a', 1);
      await insertApplicationWithEnvironments('app-b', 3);

      const result = await createEnvironmentsRepository(db).list({
        pagination: ALL,
        filters: { applicationId: 'app-b' },
      });

      expect(result.map(({ id }) => id)).toEqual(['app-b-dev', 'app-b-prod']);
    });

    it('filters by keys, environment ids and case-insensitive key search', async () => {
      await insertApplicationWithEnvironments('app-a', 1);
      await insertApplicationWithEnvironments('app-b', 3);
      const repository = createEnvironmentsRepository(db);

      const byKeys = await repository.list({ pagination: ALL, filters: { keys: [EnvironmentKey.Production] } });
      const byIds = await repository.list({
        pagination: ALL,
        filters: { environmentIds: ['app-b-dev', 'app-a-prod'] },
      });
      const bySearch = await repository.list({ pagination: ALL, filters: { search: 'DEV' } });
      const combined = await repository.list({
        pagination: ALL,
        filters: { applicationId: 'app-a', keys: [EnvironmentKey.Development] },
      });

      expect(byKeys.map(({ id }) => id)).toEqual(['app-a-prod', 'app-b-prod']);
      expect(byIds.map(({ id }) => id)).toEqual(['app-a-prod', 'app-b-dev']);
      expect(bySearch.map(({ id }) => id)).toEqual(['app-a-dev', 'app-b-dev']);
      expect(combined.map(({ id }) => id)).toEqual(['app-a-dev']);
    });

    it('returns an empty list when no environment matches', async () => {
      await insertApplicationWithEnvironments('app-a', 1);

      expect(
        await createEnvironmentsRepository(db).list({ pagination: ALL, filters: { applicationId: 'missing' } }),
      ).toEqual([]);
    });
  });

  describe('count', () => {
    it('counts every environment without filters', async () => {
      await insertApplicationWithEnvironments('app-a', 1);
      await insertApplicationWithEnvironments('app-b', 3);

      expect(await createEnvironmentsRepository(db).count()).toBe(4);
    });

    it('applies the same filters as list', async () => {
      await insertApplicationWithEnvironments('app-a', 1);
      await insertApplicationWithEnvironments('app-b', 3);
      const repository = createEnvironmentsRepository(db);

      expect(await repository.count({ applicationId: 'app-a' })).toBe(2);
      expect(await repository.count({ keys: [EnvironmentKey.Production] })).toBe(2);
      expect(await repository.count({ environmentIds: ['app-a-dev'] })).toBe(1);
      expect(await repository.count({ search: 'prod' })).toBe(2);
      expect(await repository.count({ applicationId: 'missing' })).toBe(0);
    });
  });

  describe('updateById', () => {
    it('updates the environment and returns the updated row', async () => {
      const updatedAt = new Date(Date.UTC(2020, 0, 1));
      const application = await insertApplication(db);
      await insertEnvironment(db, {
        id: 'env-1',
        applicationId: application.id,
        key: EnvironmentKey.Development,
        updatedAt,
      });
      await insertEnvironment(db, { id: 'env-2', key: EnvironmentKey.Development });

      const result = await createEnvironmentsRepository(db).updateById('env-1', { key: EnvironmentKey.Production });

      expect(result).toMatchObject({ id: 'env-1', applicationId: application.id, key: EnvironmentKey.Production });
      expect(result?.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
      const rows = await db.select().from(environments).orderBy(environments.id);
      expect(rows.map(({ id, key }) => ({ id, key }))).toEqual([
        { id: 'env-1', key: EnvironmentKey.Production },
        { id: 'env-2', key: EnvironmentKey.Development },
      ]);
    });

    it('throws a ConflictError wrapping the unique violation when the key is taken in the application', async () => {
      const { application } = await insertApplicationWithEnvironments('app', 1);

      const error = await createEnvironmentsRepository(db)
        .updateById('app-dev', { key: EnvironmentKey.Production })
        .catch((error: unknown) => error);

      expect(error).toBeInstanceOf(ConflictError);
      expect(isUniqueViolation(error)).toBe(true);
      const rows = await db
        .select()
        .from(environments)
        .where(eq(environments.applicationId, application.id))
        .orderBy(environments.id);
      expect(rows.map(({ id, key }) => ({ id, key }))).toEqual([
        { id: 'app-dev', key: EnvironmentKey.Development },
        { id: 'app-prod', key: EnvironmentKey.Production },
      ]);
    });

    it('returns null when the environment does not exist', async () => {
      expect(
        await createEnvironmentsRepository(db).updateById('missing', { key: EnvironmentKey.Production }),
      ).toBeNull();
    });
  });

  describe('hardDeleteById', () => {
    it('deletes the environment and returns the deleted row', async () => {
      const { development, production } = await insertApplicationWithEnvironments('app', 1);

      expect(await createEnvironmentsRepository(db).hardDeleteById('app-dev')).toEqual(development);
      expect(await db.select().from(environments)).toEqual([production]);
    });

    it('returns null when the environment does not exist', async () => {
      await insertEnvironment(db, { id: 'env-1' });

      expect(await createEnvironmentsRepository(db).hardDeleteById('missing')).toBeNull();
      expect(await db.select().from(environments)).toHaveLength(1);
    });

    it.each([
      ['a flag environment', async () => (await insertFlagEnvironment(db)).environmentId],
      ['a rule', async () => (await insertRule(db)).environmentId],
      [
        'a log',
        async () => {
          const environment = await insertEnvironment(db);
          await insertLog(db, { environmentId: environment.id });
          return environment.id;
        },
      ],
    ])('rejects the delete as a foreign key violation when %s references the environment', async (_, seed) => {
      const environmentId = await seed();

      const error = await createEnvironmentsRepository(db)
        .hardDeleteById(environmentId)
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await db.select().from(environments).where(eq(environments.id, environmentId))).toHaveLength(1);
    });
  });

  describe('exists', () => {
    it('is true when the application has an environment with the key', async () => {
      const { application } = await insertApplicationWithEnvironments('app', 1);

      expect(await createEnvironmentsRepository(db).exists(application.id, EnvironmentKey.Production)).toBe(true);
    });

    it('is false when only another application has the key', async () => {
      const application = await insertApplication(db);
      await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Development });
      await insertEnvironment(db, { key: EnvironmentKey.Production });

      expect(await createEnvironmentsRepository(db).exists(application.id, EnvironmentKey.Production)).toBe(false);
    });
  });
});
