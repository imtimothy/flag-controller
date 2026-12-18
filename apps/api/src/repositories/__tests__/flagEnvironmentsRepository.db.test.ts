// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { eq } from 'drizzle-orm';
import { EnvironmentKey } from 'shared-types';
import { describe, expect, it } from 'vitest';

import { environments } from 'db/schema/environments.js';
import { flagEnvironments } from 'db/schema/flagEnvironments.js';
import createFlagEnvironmentsRepository from 'repositories/flagEnvironmentsRepository.js';
import { insertFeatureFlag, insertFlagEnvironment, insertFlagVariation } from 'test/db/factories.js';
import { seedFlagWithRollout } from 'test/db/scenarios.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { ConflictError, NotFoundError } from '../../errors/AppError.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** A flag `checkout` with `on` and `off` variations, and the development and production environments of its application. */
async function seedFlag() {
  const flag = await insertFeatureFlag(db, { key: 'checkout' });
  const [development, production] = await db
    .select()
    .from(environments)
    .where(eq(environments.applicationId, flag.applicationId))
    .orderBy(environments.key);
  const on = await insertFlagVariation(db, { flagId: flag.id, key: 'on', value: true });
  const off = await insertFlagVariation(db, { flagId: flag.id, key: 'off', value: false });

  return { flag, development, production, on, off };
}

/** Provisions flags `flag-0`, `flag-1`, … in one environment, updated on day index + 1 of 2024, in reverse order. */
async function insertFlagEnvironments(total: number, environment: { id: string; applicationId: string }) {
  for (let i = total - 1; i >= 0; i--) {
    const flag = await insertFeatureFlag(db, {
      id: `flag-${i}`,
      key: `key-${i}`,
      applicationId: environment.applicationId,
    });
    await insertFlagEnvironment(db, {
      flagId: flag.id,
      environmentId: environment.id,
      updatedAt: new Date(Date.UTC(2024, 0, i + 1)),
    });
  }
}

const allFlagEnvironments = () => db.select().from(flagEnvironments);
const keys = (rows: { flagId: string; environmentId: string }[]) =>
  rows.map(({ flagId, environmentId }) => `${flagId}/${environmentId}`).sort();

describe('flagEnvironmentsRepository', () => {
  describe('create', () => {
    it('inserts the row and returns it joined with the flag, environment and default serve keys', async () => {
      const { flag, development, on } = await seedFlag();

      const result = await createFlagEnvironmentsRepository(db).create({
        flagId: flag.id,
        environmentId: development.id,
        defaultServeId: on.id,
        enabled: true,
      });

      expect(result).toEqual({
        createdAt: expect.any(Date),
        defaultServeId: on.id,
        defaultServeKey: 'on',
        enabled: true,
        environmentId: development.id,
        environmentKey: EnvironmentKey.Development,
        flag: { applicationId: flag.applicationId, key: 'checkout' },
        flagId: flag.id,
        updatedAt: expect.any(Date),
      });
      expect(await allFlagEnvironments()).toEqual([
        expect.objectContaining({
          flagId: flag.id,
          environmentId: development.id,
          defaultServeId: on.id,
          enabled: true,
        }),
      ]);
    });

    it('rejects a second row for the same flag and environment with a ConflictError from a unique violation', async () => {
      const { flag, development, on, off } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id, defaultServeId: off.id });

      const error = await createFlagEnvironmentsRepository(db)
        .create({ flagId: flag.id, environmentId: development.id, defaultServeId: on.id })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictError);
      expect(isUniqueViolation(error)).toBe(true);
      expect(await allFlagEnvironments()).toEqual([expect.objectContaining({ defaultServeId: off.id })]);
    });

    it('rejects a default serve that points to a missing variation with a foreign-key violation', async () => {
      const { flag, development } = await seedFlag();

      const error = await createFlagEnvironmentsRepository(db)
        .create({ flagId: flag.id, environmentId: development.id, defaultServeId: 'missing' })
        .catch((err: unknown) => err);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await allFlagEnvironments()).toEqual([]);
    });
  });

  describe('createMany', () => {
    it('returns an empty list and writes nothing for an empty batch', async () => {
      expect(await createFlagEnvironmentsRepository(db).createMany([])).toEqual([]);
      expect(await allFlagEnvironments()).toEqual([]);
    });

    it('inserts every row and returns them joined, in input order', async () => {
      const { flag, development, production, on, off } = await seedFlag();

      const result = await createFlagEnvironmentsRepository(db).createMany([
        { flagId: flag.id, environmentId: production.id, defaultServeId: off.id },
        { flagId: flag.id, environmentId: development.id, defaultServeId: on.id, enabled: true },
      ]);

      expect(result).toEqual([
        expect.objectContaining({
          environmentId: production.id,
          environmentKey: EnvironmentKey.Production,
          defaultServeKey: 'off',
          enabled: false,
        }),
        expect.objectContaining({
          environmentId: development.id,
          environmentKey: EnvironmentKey.Development,
          defaultServeKey: 'on',
          enabled: true,
        }),
      ]);
      expect(keys(await allFlagEnvironments())).toEqual(keys(result));
    });

    it('rejects a batch with the same flag and environment twice with a unique violation', async () => {
      const { flag, development, on } = await seedFlag();
      const payload = { flagId: flag.id, environmentId: development.id, defaultServeId: on.id };

      const error = await createFlagEnvironmentsRepository(db)
        .createMany([payload, payload])
        .catch((err: unknown) => err);

      expect(isUniqueViolation(error)).toBe(true);
    });
  });

  describe('findByFlagIdAndEnvironmentId', () => {
    it('returns the row of that environment, joined', async () => {
      const seed = await seedFlagWithRollout(db);

      const result = await createFlagEnvironmentsRepository(db).findByFlagIdAndEnvironmentId(
        seed.flag.id,
        seed.production.environmentId,
      );

      expect(result).toEqual({
        ...seed.production.flagEnvironment,
        defaultServeKey: 'off',
        environmentKey: EnvironmentKey.Production,
        flag: { applicationId: seed.flag.applicationId, key: seed.flag.key },
      });
    });

    it('returns null when the flag is not provisioned in the environment', async () => {
      const { flag, development, production } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id });

      expect(
        await createFlagEnvironmentsRepository(db).findByFlagIdAndEnvironmentId(flag.id, production.id),
      ).toBeNull();
    });
  });

  describe('getByFlagIdAndEnvironmentId', () => {
    it('returns the row', async () => {
      const { flag, development, on } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id, defaultServeId: on.id });

      expect(
        await createFlagEnvironmentsRepository(db).getByFlagIdAndEnvironmentId(flag.id, development.id),
      ).toMatchObject({ flagId: flag.id, environmentId: development.id, defaultServeKey: 'on' });
    });

    it('throws NotFoundError when the flag is not provisioned in the environment', async () => {
      const { flag, development } = await seedFlag();

      await expect(
        createFlagEnvironmentsRepository(db).getByFlagIdAndEnvironmentId(flag.id, development.id),
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('list', () => {
    it('returns rows joined, sorted by updatedAt ascending by default', async () => {
      const { development } = await seedFlag();
      // updatedAt days run against the id, key and createdAt order
      for (const [i, updatedDay] of [3, 1, 2].entries()) {
        const flag = await insertFeatureFlag(db, {
          id: `flag-${i}`,
          key: `key-${i}`,
          applicationId: development.applicationId,
        });
        await insertFlagEnvironment(db, {
          flagId: flag.id,
          environmentId: development.id,
          createdAt: new Date(Date.UTC(2024, 0, i + 1)),
          updatedAt: new Date(Date.UTC(2024, 0, updatedDay)),
        });
      }

      const result = await createFlagEnvironmentsRepository(db).list({ pagination: ALL });

      expect(result.map(({ flagId }) => flagId)).toEqual(['flag-1', 'flag-2', 'flag-0']);
      expect(result[0]).toMatchObject({
        environmentKey: EnvironmentKey.Development,
        flag: { applicationId: development.applicationId, key: 'key-1' },
      });
    });

    it('sorts by the joined environment key', async () => {
      const { flag, development, production } = await seedFlag();
      await insertFlagEnvironment(db, {
        flagId: flag.id,
        environmentId: production.id,
        updatedAt: new Date(Date.UTC(2024, 0, 1)),
      });
      await insertFlagEnvironment(db, {
        flagId: flag.id,
        environmentId: development.id,
        updatedAt: new Date(Date.UTC(2024, 0, 2)),
      });

      const result = await createFlagEnvironmentsRepository(db).list({
        pagination: ALL,
        sort: { field: 'environmentKey', direction: ColumnSortingDirection.DESC },
      });

      expect(result.map(({ environmentId }) => environmentId)).toEqual([production.id, development.id]);
    });

    it('returns the requested page, and count matches the unpaged total', async () => {
      const { development } = await seedFlag();
      await insertFlagEnvironments(5, development);
      const repository = createFlagEnvironmentsRepository(db);

      const page = await repository.list({ pagination: { limit: 2, offset: 2 } });

      expect(page.map(({ flagId }) => flagId)).toEqual(['flag-2', 'flag-3']);
      expect(await repository.count()).toBe(5);
    });

    it('scopes by flag and environment', async () => {
      const seed = await seedFlagWithRollout(db);
      await insertFlagEnvironment(db, {
        flagId: (await insertFeatureFlag(db, { applicationId: seed.flag.applicationId })).id,
        environmentId: seed.development.environmentId,
      });

      const result = await createFlagEnvironmentsRepository(db).list({
        pagination: ALL,
        filters: { flagIds: [seed.flag.id], environmentIds: [seed.development.environmentId] },
      });

      expect(keys(result)).toEqual(keys([seed.development.flagEnvironment]));
    });

    it('filters by environment key, enabled and default serve', async () => {
      const { flag, development, production, on, off } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id, defaultServeId: on.id });
      await insertFlagEnvironment(db, {
        flagId: flag.id,
        environmentId: production.id,
        defaultServeId: off.id,
        enabled: true,
      });
      const repository = createFlagEnvironmentsRepository(db);
      const environmentIdsOf = async (filters: Parameters<typeof repository.list>[0]['filters']) =>
        (await repository.list({ pagination: ALL, filters })).map(({ environmentId }) => environmentId);

      expect(await environmentIdsOf({ environmentKeys: [EnvironmentKey.Production] })).toEqual([production.id]);
      expect(await environmentIdsOf({ enabled: false })).toEqual([development.id]);
      expect(await environmentIdsOf({ defaultServeIds: [off.id] })).toEqual([production.id]);
    });
  });

  describe('count', () => {
    it('counts rows matching the filters', async () => {
      const seed = await seedFlagWithRollout(db);
      await insertFlagEnvironment(db, {
        flagId: (await insertFeatureFlag(db, { applicationId: seed.flag.applicationId })).id,
        environmentId: seed.production.environmentId,
      });
      const repository = createFlagEnvironmentsRepository(db);

      expect(await repository.count({ flagIds: [seed.flag.id] })).toBe(2);
      expect(await repository.count({ environmentKeys: [EnvironmentKey.Production] })).toBe(2);
    });

    it('returns 0 when no row matches', async () => {
      await seedFlagWithRollout(db);

      expect(await createFlagEnvironmentsRepository(db).count({ enabled: true })).toBe(0);
    });
  });

  describe('exists', () => {
    it('is true when a row matches', async () => {
      const seed = await seedFlagWithRollout(db);

      expect(
        await createFlagEnvironmentsRepository(db).exists({
          flagIds: [seed.flag.id],
          environmentIds: [seed.production.environmentId],
          defaultServeIds: [seed.variations.off.id],
          enabled: false,
        }),
      ).toBe(true);
    });

    it('is false when no row matches', async () => {
      const seed = await seedFlagWithRollout(db);

      expect(await createFlagEnvironmentsRepository(db).exists({ defaultServeIds: [seed.variations.on.id] })).toBe(
        false,
      );
    });

    it('is false when there are no rows', async () => {
      expect(await createFlagEnvironmentsRepository(db).exists({})).toBe(false);
    });
  });

  describe('updateByFlagIdAndEnvironmentId', () => {
    it('updates only the row of that environment and returns it joined', async () => {
      const { flag, development, production, on, off } = await seedFlag();
      const old = new Date('2020-01-01');
      const row = { flagId: flag.id, defaultServeId: off.id, updatedAt: old };
      await insertFlagEnvironment(db, { ...row, environmentId: development.id });
      await insertFlagEnvironment(db, { ...row, environmentId: production.id });

      const result = await createFlagEnvironmentsRepository(db).updateByFlagIdAndEnvironmentId(
        flag.id,
        development.id,
        { enabled: true, defaultServeId: on.id },
      );

      expect(result).toMatchObject({
        environmentId: development.id,
        enabled: true,
        defaultServeId: on.id,
        defaultServeKey: 'on',
        environmentKey: EnvironmentKey.Development,
      });
      const byEnvironment = Object.fromEntries((await allFlagEnvironments()).map((r) => [r.environmentId, r]));
      expect(byEnvironment[development.id]).toMatchObject({ enabled: true, defaultServeId: on.id });
      expect(byEnvironment[development.id].updatedAt.getTime()).toBeGreaterThan(old.getTime());
      expect(byEnvironment[production.id]).toMatchObject({ enabled: false, defaultServeId: off.id, updatedAt: old });
    });

    it('throws NotFoundError when the flag is not provisioned in the environment', async () => {
      const { flag, development, production } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id });

      await expect(
        createFlagEnvironmentsRepository(db).updateByFlagIdAndEnvironmentId(flag.id, production.id, { enabled: true }),
      ).rejects.toThrow(NotFoundError);
      expect(await allFlagEnvironments()).toEqual([expect.objectContaining({ enabled: false })]);
    });

    it('rejects a default serve that points to a missing variation with a foreign-key violation', async () => {
      const { flag, development, on } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id, defaultServeId: on.id });

      const error = await createFlagEnvironmentsRepository(db)
        .updateByFlagIdAndEnvironmentId(flag.id, development.id, { defaultServeId: 'missing' })
        .catch((err: unknown) => err);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await allFlagEnvironments()).toEqual([expect.objectContaining({ defaultServeId: on.id })]);
    });
  });

  describe('updateMany', () => {
    it('returns an empty list and writes nothing for an empty batch', async () => {
      const { flag, development } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id, enabled: false });

      expect(await createFlagEnvironmentsRepository(db).updateMany([])).toEqual([]);
      expect(await allFlagEnvironments()).toEqual([expect.objectContaining({ enabled: false })]);
    });

    it('updates each row by its composite key and returns the updated rows in input order', async () => {
      const seed = await seedFlagWithRollout(db);
      const other = await insertFlagEnvironment(db, {
        flagId: (await insertFeatureFlag(db, { applicationId: seed.flag.applicationId })).id,
        environmentId: seed.development.environmentId,
        enabled: false,
      });

      const result = await createFlagEnvironmentsRepository(db).updateMany([
        { flagId: seed.flag.id, environmentId: seed.production.environmentId, enabled: true },
        {
          flagId: seed.flag.id,
          environmentId: seed.development.environmentId,
          defaultServeId: seed.variations.on.id,
        },
      ]);

      expect(result).toEqual([
        expect.objectContaining({ environmentId: seed.production.environmentId, enabled: true }),
        expect.objectContaining({
          environmentId: seed.development.environmentId,
          enabled: false,
          defaultServeId: seed.variations.on.id,
        }),
      ]);
      const [untouched] = await db.select().from(flagEnvironments).where(eq(flagEnvironments.flagId, other.flagId));
      expect(untouched).toEqual(other);
    });

    it('skips composite keys that match no row', async () => {
      const { flag, development, production } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id });

      const result = await createFlagEnvironmentsRepository(db).updateMany([
        { flagId: flag.id, environmentId: development.id, enabled: true },
        { flagId: flag.id, environmentId: production.id, enabled: true },
      ]);

      expect(keys(result)).toEqual([`${flag.id}/${development.id}`]);
    });

    it('rejects a default serve that points to a missing variation with a foreign-key violation', async () => {
      const { flag, development, on } = await seedFlag();
      await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id, defaultServeId: on.id });

      const error = await createFlagEnvironmentsRepository(db)
        .updateMany([{ flagId: flag.id, environmentId: development.id, defaultServeId: 'missing' }])
        .catch((err: unknown) => err);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await allFlagEnvironments()).toEqual([expect.objectContaining({ defaultServeId: on.id })]);
    });
  });
});
