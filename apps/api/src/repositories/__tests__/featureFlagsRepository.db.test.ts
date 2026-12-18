// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { FeatureFlagType } from 'shared-types';

import createFeatureFlagsRepository from 'repositories/featureFlagsRepository.js';
import { featureFlags } from 'db/schema/featureFlags.js';
import { insertApplication, insertFeatureFlag, insertTeam } from 'test/db/factories.js';
import { seedFlagWithRollout } from 'test/db/scenarios.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { ConflictError, NotFoundError } from '../../errors/AppError.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** Inserts flags `<prefix>-0`, `<prefix>-1`, … in the application, with keys and dates increasing in that order. */
async function insertFlags(applicationId: string, total: number, prefix = 'flag') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(
      await insertFeatureFlag(db, {
        id: `${prefix}-${i}`,
        applicationId,
        key: `${prefix}-key-${i}`,
        description: `Flag ${i}`,
        createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
        updatedAt: new Date(Date.UTC(2026, 0, 1 + i)),
      }),
    );
  }
  return rows;
}

/** One active, one archived and one soft-deleted flag in the application. */
async function insertFlagsInEveryState(applicationId: string) {
  await insertFeatureFlag(db, { id: 'active', applicationId, key: 'a-active' });
  await insertFeatureFlag(db, { id: 'archived', applicationId, key: 'b-archived', archived: true });
  await insertFeatureFlag(db, { id: 'deleted', applicationId, key: 'c-deleted', deletedAt: new Date() });
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

describe('featureFlagsRepository', () => {
  describe('findOwningTeamId', () => {
    it('returns the id of the team that owns the flag application', async () => {
      const team = await insertTeam(db, { id: 'team-1' });
      const application = await insertApplication(db, { teamId: team.id });
      await insertFeatureFlag(db, { id: 'flag-1', applicationId: application.id });

      expect(await createFeatureFlagsRepository(db).findOwningTeamId('flag-1')).toBe('team-1');
    });

    it('returns null when the flag does not exist', async () => {
      expect(await createFeatureFlagsRepository(db).findOwningTeamId('missing')).toBeNull();
    });
  });

  describe('findById', () => {
    it('returns the flag with its application name', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      const flag = await insertFeatureFlag(db, {
        id: 'flag-1',
        applicationId: application.id,
        key: 'new-checkout',
        description: 'New checkout',
        type: FeatureFlagType.String,
      });

      expect(await createFeatureFlagsRepository(db).findById('flag-1')).toEqual({
        applicationId: application.id,
        applicationName: 'checkout',
        archived: false,
        createdAt: flag.createdAt,
        deletedAt: null,
        description: 'New checkout',
        id: 'flag-1',
        key: 'new-checkout',
        type: FeatureFlagType.String,
        updatedAt: flag.updatedAt,
      });
    });

    it('returns the flag of a seeded rollout scenario', async () => {
      const { flag } = await seedFlagWithRollout(db);

      expect(await createFeatureFlagsRepository(db).findById(flag.id)).toEqual({
        ...flag,
        applicationName: expect.any(String),
      });
    });

    it('returns null when the flag does not exist', async () => {
      expect(await createFeatureFlagsRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('findByKey', () => {
    it('returns the flag with the key in the given application', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      await insertFeatureFlag(db, { id: 'other-flag', key: 'new-checkout' });
      await insertFeatureFlag(db, { id: 'flag-1', applicationId: application.id, key: 'new-checkout' });

      expect(await createFeatureFlagsRepository(db).findByKey(application.id, 'new-checkout')).toMatchObject({
        id: 'flag-1',
        applicationId: application.id,
        applicationName: 'checkout',
        key: 'new-checkout',
      });
    });

    it('returns null when the application has no flag with the key', async () => {
      const application = await insertApplication(db);
      await insertFeatureFlag(db, { key: 'new-checkout' });

      expect(await createFeatureFlagsRepository(db).findByKey(application.id, 'new-checkout')).toBeNull();
    });
  });

  describe('findByApplicationNameAndKey', () => {
    it('returns the flag with the key in the named application', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      await insertFeatureFlag(db, { id: 'other-flag', key: 'new-checkout' });
      await insertFeatureFlag(db, { id: 'flag-1', applicationId: application.id, key: 'new-checkout' });

      expect(
        await createFeatureFlagsRepository(db).findByApplicationNameAndKey('checkout', 'new-checkout'),
      ).toMatchObject({ id: 'flag-1', applicationId: application.id, applicationName: 'checkout' });
    });

    it('returns null when the named application has no flag with the key', async () => {
      await insertApplication(db, { name: 'checkout' });
      await insertFeatureFlag(db, { key: 'new-checkout' });

      expect(await createFeatureFlagsRepository(db).findByApplicationNameAndKey('checkout', 'new-checkout')).toBeNull();
    });
  });

  describe('getById', () => {
    it('returns the flag', async () => {
      await insertFeatureFlag(db, { id: 'flag-1', key: 'new-checkout' });

      expect(await createFeatureFlagsRepository(db).getById('flag-1')).toMatchObject({
        id: 'flag-1',
        key: 'new-checkout',
      });
    });

    it('throws NotFoundError when the flag does not exist', async () => {
      await expect(createFeatureFlagsRepository(db).getById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getByApplicationNameAndKey', () => {
    it('returns the flag', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      await insertFeatureFlag(db, { id: 'flag-1', applicationId: application.id, key: 'new-checkout' });

      expect(
        await createFeatureFlagsRepository(db).getByApplicationNameAndKey('checkout', 'new-checkout'),
      ).toMatchObject({ id: 'flag-1' });
    });

    it('throws NotFoundError when the flag does not exist', async () => {
      await insertApplication(db, { name: 'checkout' });

      await expect(createFeatureFlagsRepository(db).getByApplicationNameAndKey('checkout', 'missing')).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe('list', () => {
    it('returns flag columns with the application name, sorted by key ascending by default', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      await insertFeatureFlag(db, { id: 'flag-b', applicationId: application.id, key: 'b-flag', description: 'B' });
      const first = await insertFeatureFlag(db, {
        id: 'flag-a',
        applicationId: application.id,
        key: 'a-flag',
        description: 'A',
      });

      const result = await createFeatureFlagsRepository(db).list({ pagination: ALL });

      expect(ids(result)).toEqual(['flag-a', 'flag-b']);
      expect(result[0]).toEqual({
        applicationId: application.id,
        applicationName: 'checkout',
        archived: false,
        createdAt: first.createdAt,
        deletedAt: null,
        description: 'A',
        id: 'flag-a',
        key: 'a-flag',
        type: FeatureFlagType.Boolean,
        updatedAt: first.updatedAt,
      });
    });

    it('sorts by the requested field and direction', async () => {
      const application = await insertApplication(db);
      const day = (n: number) => new Date(Date.UTC(2026, 0, n));
      await insertFeatureFlag(db, {
        id: 'flag-a',
        applicationId: application.id,
        key: 'a-flag',
        createdAt: day(2),
        updatedAt: day(1),
      });
      await insertFeatureFlag(db, {
        id: 'flag-b',
        applicationId: application.id,
        key: 'b-flag',
        createdAt: day(3),
        updatedAt: day(2),
      });
      await insertFeatureFlag(db, {
        id: 'flag-c',
        applicationId: application.id,
        key: 'c-flag',
        createdAt: day(1),
        updatedAt: day(3),
      });

      const result = await createFeatureFlagsRepository(db).list({
        pagination: ALL,
        sort: { field: 'createdAt', direction: ColumnSortingDirection.DESC },
      });

      expect(ids(result)).toEqual(['flag-b', 'flag-a', 'flag-c']);
    });

    it('sorts by the joined application name', async () => {
      const zeta = await insertApplication(db, { name: 'zeta' });
      const alpha = await insertApplication(db, { name: 'alpha' });
      await insertFeatureFlag(db, { id: 'zeta-flag', applicationId: zeta.id, key: 'a-flag' });
      await insertFeatureFlag(db, { id: 'alpha-flag', applicationId: alpha.id, key: 'b-flag' });

      const result = await createFeatureFlagsRepository(db).list({
        pagination: ALL,
        sort: { field: 'applicationName', direction: ColumnSortingDirection.ASC },
      });

      expect(ids(result)).toEqual(['alpha-flag', 'zeta-flag']);
    });

    it('returns the requested page, and count matches the unpaged total', async () => {
      const application = await insertApplication(db);
      await insertFlags(application.id, 5);
      await insertFlags((await insertApplication(db)).id, 2, 'other');
      const repository = createFeatureFlagsRepository(db);
      const filters = { applicationIds: [application.id] };

      const page = await repository.list({ filters, pagination: { limit: 2, offset: 2 } });
      const lastPage = await repository.list({ filters, pagination: { limit: 2, offset: 4 } });

      expect(ids(page)).toEqual(['flag-2', 'flag-3']);
      expect(ids(lastPage)).toEqual(['flag-4']);
      expect(await repository.count(filters)).toBe((await repository.list({ filters, pagination: ALL })).length);
      expect(await repository.count(filters)).toBe(5);
    });

    it('excludes soft-deleted and archived flags by default', async () => {
      const application = await insertApplication(db);
      await insertFlagsInEveryState(application.id);
      const repository = createFeatureFlagsRepository(db);

      expect(ids(await repository.list({ pagination: ALL }))).toEqual(['active']);
      expect(ids(await repository.list({ pagination: ALL, filters: {} }))).toEqual(['active']);
    });

    it('filters by archived state', async () => {
      const application = await insertApplication(db);
      await insertFlagsInEveryState(application.id);
      const repository = createFeatureFlagsRepository(db);
      const list = async (filters: Parameters<typeof repository.list>[0]['filters']) =>
        ids(await repository.list({ pagination: ALL, filters }));

      expect(await list({ archived: true })).toEqual(['archived']);
      expect(await list({ archived: false })).toEqual(['active']);
      expect(await list({ include: { archived: true } })).toEqual(['active', 'archived']);
      expect(await list({ include: { archived: true, deleted: true } })).toEqual(['active', 'archived', 'deleted']);
      expect(await list({ include: { deleted: true } })).toEqual(['active', 'deleted']);
    });

    it('filters by application, flag ids, keys, type and key search', async () => {
      const application = await insertApplication(db);
      const otherApplication = await insertApplication(db);
      await insertFlags(application.id, 3);
      await insertFlags(otherApplication.id, 2, 'other');
      await insertFeatureFlag(db, {
        id: 'string-flag',
        applicationId: application.id,
        key: 'string-key',
        type: FeatureFlagType.String,
      });
      const repository = createFeatureFlagsRepository(db);
      const list = async (filters: Parameters<typeof repository.list>[0]['filters']) =>
        ids(await repository.list({ pagination: ALL, filters }));

      expect(await list({ applicationIds: [otherApplication.id] })).toEqual(['other-0', 'other-1']);
      expect(await list({ flagIds: ['flag-0', 'other-1'] })).toEqual(['flag-0', 'other-1']);
      expect(await list({ keys: ['flag-key-1', 'other-key-0'] })).toEqual(['flag-1', 'other-0']);
      expect(await list({ featureFlagTypes: [FeatureFlagType.String] })).toEqual(['string-flag']);
      expect(await list({ search: 'KEY-2' })).toEqual(['flag-2']);
    });

    it('filters by created and updated date ranges, inclusive', async () => {
      const application = await insertApplication(db);
      // updatedAt is 10 days after createdAt, so filtering on the wrong column gives a different result
      for (let i = 0; i < 4; i++) {
        await insertFeatureFlag(db, {
          id: `flag-${i}`,
          applicationId: application.id,
          key: `flag-key-${i}`,
          createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
          updatedAt: new Date(Date.UTC(2026, 0, 11 + i)),
        });
      }
      const repository = createFeatureFlagsRepository(db);
      const list = async (filters: Parameters<typeof repository.list>[0]['filters']) =>
        ids(await repository.list({ pagination: ALL, filters }));

      expect(
        await list({ createdAtStartDate: '2026-01-02T00:00:00.000Z', createdAtEndDate: '2026-01-03T00:00:00.000Z' }),
      ).toEqual(['flag-1', 'flag-2']);
      expect(await list({ updatedAtStartDate: '2026-01-13T00:00:00.000Z' })).toEqual(['flag-2', 'flag-3']);
      expect(await list({ updatedAtEndDate: '2026-01-11T00:00:00.000Z' })).toEqual(['flag-0']);
    });
  });

  describe('count', () => {
    it('counts active, unarchived flags without filters', async () => {
      const application = await insertApplication(db);
      await insertFlags(application.id, 3);
      await insertFlagsInEveryState(application.id);

      expect(await createFeatureFlagsRepository(db).count()).toBe(4);
    });

    it('counts archived, unarchived and all flags', async () => {
      const application = await insertApplication(db);
      await insertFlagsInEveryState(application.id);
      await insertFeatureFlag(db, { applicationId: application.id, archived: true });
      const repository = createFeatureFlagsRepository(db);

      expect(await repository.count({ archived: true })).toBe(2);
      expect(await repository.count({ archived: false })).toBe(1);
      expect(await repository.count({ include: { archived: true } })).toBe(3);
      expect(await repository.count({ include: { archived: true, deleted: true } })).toBe(4);
    });

    it('applies the same filters as list', async () => {
      const application = await insertApplication(db);
      const otherApplication = await insertApplication(db);
      await insertFlags(application.id, 3);
      await insertFlags(otherApplication.id, 2, 'other');
      const repository = createFeatureFlagsRepository(db);

      expect(await repository.count({ applicationIds: [application.id] })).toBe(3);
      expect(await repository.count({ flagIds: ['flag-0', 'other-1'] })).toBe(2);
      expect(await repository.count({ keys: ['flag-key-0'] })).toBe(1);
      expect(await repository.count({ search: 'other' })).toBe(2);
      expect(await repository.count({ createdAtStartDate: '2026-01-02T00:00:00.000Z' })).toBe(3);
    });

    it('returns 0 when no flag matches', async () => {
      await insertFeatureFlag(db, { id: 'flag-1' });

      expect(await createFeatureFlagsRepository(db).count({ flagIds: ['missing'] })).toBe(0);
    });
  });

  describe('create', () => {
    it('inserts the flag with schema defaults and returns the row', async () => {
      const application = await insertApplication(db);

      const result = await createFeatureFlagsRepository(db).create({
        applicationId: application.id,
        key: 'new-checkout',
        description: 'New checkout',
      });

      expect(result).toMatchObject({
        applicationId: application.id,
        archived: false,
        deletedAt: null,
        description: 'New checkout',
        key: 'new-checkout',
        type: FeatureFlagType.Boolean,
      });
      expect(await db.select().from(featureFlags)).toEqual([result]);
    });

    it('throws a ConflictError wrapping the unique violation on a duplicate key in the same application', async () => {
      const application = await insertApplication(db);
      await insertFeatureFlag(db, { id: 'existing', applicationId: application.id, key: 'new-checkout' });

      const error = await createFeatureFlagsRepository(db)
        .create({ applicationId: application.id, key: 'new-checkout', description: 'New checkout' })
        .catch((error: unknown) => error);

      expect(error).toBeInstanceOf(ConflictError);
      expect(error).toMatchObject({ status: 409, errors: [{ field: 'key', code: 'DUPLICATE' }] });
      expect(isUniqueViolation(error)).toBe(true);
      expect(ids(await db.select().from(featureFlags))).toEqual(['existing']);
    });

    it('allows the same key in another application', async () => {
      await insertFeatureFlag(db, { key: 'new-checkout' });
      const application = await insertApplication(db);

      await createFeatureFlagsRepository(db).create({
        applicationId: application.id,
        key: 'new-checkout',
        description: 'New checkout',
      });

      expect(await db.select().from(featureFlags).where(eq(featureFlags.key, 'new-checkout'))).toHaveLength(2);
    });

    it('rejects a missing application as a foreign key violation', async () => {
      const error = await createFeatureFlagsRepository(db)
        .create({ applicationId: 'missing', key: 'new-checkout', description: 'New checkout' })
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
    });
  });

  describe('updateById', () => {
    it('updates the flag and returns it with its application name', async () => {
      const updatedAt = new Date(Date.UTC(2020, 0, 1));
      const application = await insertApplication(db, { name: 'checkout' });
      await insertFeatureFlag(db, {
        id: 'flag-1',
        applicationId: application.id,
        key: 'new-checkout',
        description: 'Old',
        updatedAt,
      });
      await insertFeatureFlag(db, { id: 'flag-2', applicationId: application.id, description: 'Untouched' });

      const result = await createFeatureFlagsRepository(db).updateById('flag-1', {
        description: 'New',
        archived: true,
      });

      expect(result).toMatchObject({
        id: 'flag-1',
        applicationName: 'checkout',
        key: 'new-checkout',
        description: 'New',
        archived: true,
      });
      expect(result.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
      const rows = await db.select().from(featureFlags).orderBy(featureFlags.id);
      expect(rows.map(({ id, description, archived }) => ({ id, description, archived }))).toEqual([
        { id: 'flag-1', description: 'New', archived: true },
        { id: 'flag-2', description: 'Untouched', archived: false },
      ]);
    });

    it('throws NotFoundError when the flag does not exist', async () => {
      await expect(createFeatureFlagsRepository(db).updateById('missing', { description: 'New' })).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe('softDeleteMany', () => {
    it('soft deletes the given flags and returns them', async () => {
      const application = await insertApplication(db);
      await insertFlags(application.id, 3);

      const result = await createFeatureFlagsRepository(db).softDeleteMany(['flag-0', 'flag-2', 'missing']);

      expect(ids(result).toSorted()).toEqual(['flag-0', 'flag-2']);
      const rows = await db.select().from(featureFlags).orderBy(featureFlags.id);
      expect(rows.map(({ id, deletedAt }) => ({ id, deleted: deletedAt !== null }))).toEqual([
        { id: 'flag-0', deleted: true },
        { id: 'flag-1', deleted: false },
        { id: 'flag-2', deleted: true },
      ]);
    });

    it('excludes the deleted flags from list and count', async () => {
      const application = await insertApplication(db);
      await insertFlags(application.id, 3);
      const repository = createFeatureFlagsRepository(db);

      await repository.softDeleteMany(['flag-0', 'flag-2']);

      expect(ids(await repository.list({ pagination: ALL }))).toEqual(['flag-1']);
      expect(await repository.count()).toBe(1);
    });

    it('returns an empty list for no ids and writes nothing', async () => {
      await insertFeatureFlag(db, { id: 'flag-1' });

      expect(await createFeatureFlagsRepository(db).softDeleteMany([])).toEqual([]);
      expect((await db.select().from(featureFlags))[0].deletedAt).toBeNull();
    });
  });
});
