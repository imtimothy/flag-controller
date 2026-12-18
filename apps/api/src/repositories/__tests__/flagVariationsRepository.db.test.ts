// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';

import createFlagVariationsRepository from 'repositories/flagVariationsRepository.js';
import { flagEnvironments } from 'db/schema/flagEnvironments.js';
import { flagVariations } from 'db/schema/flagVariations.js';
import { rules } from 'db/schema/rules.js';
import { insertApplication, insertFeatureFlag, insertFlagVariation, insertTeam } from 'test/db/factories.js';
import { seedFlagWithRollout } from 'test/db/scenarios.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { NotFoundError } from '../../errors/AppError.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** Inserts variations `<prefix>-0`, `<prefix>-1`, … on the flag, with keys and `createdAt` increasing in that order. */
async function insertVariations(flagId: string, total: number, prefix = 'variation') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(
      await insertFlagVariation(db, {
        id: `${prefix}-${i}`,
        flagId,
        key: `${prefix}-key-${i}`,
        value: i,
        createdAt: new Date(2026, 0, 1 + i),
        updatedAt: new Date(2026, 0, 1 + i),
      }),
    );
  }
  return rows;
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

describe('flagVariationsRepository', () => {
  describe('findOwningTeamId', () => {
    it('returns the id of the team that owns the variation flag application', async () => {
      const team = await insertTeam(db, { id: 'team-1' });
      const application = await insertApplication(db, { teamId: team.id });
      const flag = await insertFeatureFlag(db, { applicationId: application.id });
      await insertFlagVariation(db, { id: 'variation-1', flagId: flag.id });

      expect(await createFlagVariationsRepository(db).findOwningTeamId('variation-1')).toBe('team-1');
    });

    it('still resolves the team of a soft-deleted variation', async () => {
      const team = await insertTeam(db, { id: 'team-1' });
      const application = await insertApplication(db, { teamId: team.id });
      const flag = await insertFeatureFlag(db, { applicationId: application.id });
      await insertFlagVariation(db, { id: 'variation-1', flagId: flag.id, deletedAt: new Date() });

      expect(await createFlagVariationsRepository(db).findOwningTeamId('variation-1')).toBe('team-1');
    });

    it('returns null when the variation does not exist', async () => {
      expect(await createFlagVariationsRepository(db).findOwningTeamId('missing')).toBeNull();
    });
  });

  describe('create', () => {
    it('inserts the variation and returns the row', async () => {
      const flag = await insertFeatureFlag(db);

      const result = await createFlagVariationsRepository(db).create({ flagId: flag.id, key: 'on', value: true });

      expect(result).toEqual({
        createdAt: expect.any(Date),
        deletedAt: null,
        flagId: flag.id,
        id: expect.any(String),
        key: 'on',
        updatedAt: expect.any(Date),
        value: true,
      });
      expect(await db.select().from(flagVariations)).toEqual([result]);
    });

    it.each([
      ['boolean', false],
      ['number', 42.5],
      ['string', 'blue'],
      ['object', { theme: 'dark', sizes: [1, 2, 3], nested: { enabled: true, label: null } }],
    ])('round-trips a %s value unchanged, stored as that JSON type', async (type, value) => {
      const flag = await insertFeatureFlag(db);

      const result = await createFlagVariationsRepository(db).create({ flagId: flag.id, key: 'variant', value });

      expect(result.value).toEqual(value);
      const [row] = await db
        .select({ value: flagVariations.value, jsonType: sql<string>`jsonb_typeof(${flagVariations.value})` })
        .from(flagVariations)
        .where(eq(flagVariations.id, result.id));
      expect(row).toEqual({ value, jsonType: type });
    });

    it('rejects a duplicate key on the same flag as a unique violation', async () => {
      const flag = await insertFeatureFlag(db);
      await insertFlagVariation(db, { flagId: flag.id, key: 'on' });

      const error = await createFlagVariationsRepository(db)
        .create({ flagId: flag.id, key: 'on', value: false })
        .catch((error: unknown) => error);

      expect(isUniqueViolation(error)).toBe(true);
    });

    it('rejects a duplicate key even when the existing variation is soft-deleted', async () => {
      const flag = await insertFeatureFlag(db);
      await insertFlagVariation(db, { flagId: flag.id, key: 'on', deletedAt: new Date() });

      const error = await createFlagVariationsRepository(db)
        .create({ flagId: flag.id, key: 'on', value: true })
        .catch((error: unknown) => error);

      expect(isUniqueViolation(error)).toBe(true);
    });

    it('allows the same key on another flag', async () => {
      await insertFlagVariation(db, { key: 'on' });
      const flag = await insertFeatureFlag(db);

      await createFlagVariationsRepository(db).create({ flagId: flag.id, key: 'on', value: true });

      expect(await db.select().from(flagVariations).where(eq(flagVariations.key, 'on'))).toHaveLength(2);
    });

    it('rejects a missing flag as a foreign key violation', async () => {
      const error = await createFlagVariationsRepository(db)
        .create({ flagId: 'missing', key: 'on', value: true })
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
    });
  });

  describe('findById', () => {
    it('returns the variation', async () => {
      const flag = await insertFeatureFlag(db);
      const variation = await insertFlagVariation(db, {
        id: 'variation-1',
        flagId: flag.id,
        key: 'on',
        value: { color: 'blue' },
      });
      await insertFlagVariation(db, { flagId: flag.id, key: 'off' });

      expect(await createFlagVariationsRepository(db).findById('variation-1')).toEqual({
        createdAt: variation.createdAt,
        deletedAt: null,
        flagId: flag.id,
        id: 'variation-1',
        key: 'on',
        updatedAt: variation.updatedAt,
        value: { color: 'blue' },
      });
    });

    it('returns a soft-deleted variation', async () => {
      const deletedAt = new Date(2026, 0, 1);
      await insertFlagVariation(db, { id: 'variation-1', deletedAt });

      expect(await createFlagVariationsRepository(db).findById('variation-1')).toMatchObject({
        id: 'variation-1',
        deletedAt,
      });
    });

    it('returns null when the variation does not exist', async () => {
      expect(await createFlagVariationsRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('getById', () => {
    it('returns the variation', async () => {
      await insertFlagVariation(db, { id: 'variation-1', key: 'on', value: true });

      expect(await createFlagVariationsRepository(db).getById('variation-1')).toMatchObject({
        id: 'variation-1',
        key: 'on',
        value: true,
      });
    });

    it('returns a soft-deleted variation', async () => {
      await insertFlagVariation(db, { id: 'variation-1', deletedAt: new Date() });

      expect(await createFlagVariationsRepository(db).getById('variation-1')).toMatchObject({ id: 'variation-1' });
    });

    it('throws NotFoundError when the variation does not exist', async () => {
      await expect(createFlagVariationsRepository(db).getById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('updateById', () => {
    it('updates the key and value and returns the updated row', async () => {
      const flag = await insertFeatureFlag(db);
      const updatedAt = new Date(2020, 0, 1);
      const variation = await insertFlagVariation(db, {
        id: 'variation-1',
        flagId: flag.id,
        key: 'on',
        value: true,
        updatedAt,
      });
      await insertFlagVariation(db, { id: 'variation-2', flagId: flag.id, key: 'off', value: false });

      const result = await createFlagVariationsRepository(db).updateById('variation-1', {
        key: 'enabled',
        value: { level: 2 },
      });

      expect(result).toEqual({
        createdAt: variation.createdAt,
        deletedAt: null,
        flagId: flag.id,
        id: 'variation-1',
        key: 'enabled',
        updatedAt: expect.any(Date),
        value: { level: 2 },
      });
      expect(result.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
      const rows = await db.select().from(flagVariations).orderBy(flagVariations.id);
      expect(rows.map(({ id, key, value }) => ({ id, key, value }))).toEqual([
        { id: 'variation-1', key: 'enabled', value: { level: 2 } },
        { id: 'variation-2', key: 'off', value: false },
      ]);
    });

    it('updates only the given field', async () => {
      await insertFlagVariation(db, { id: 'variation-1', key: 'on', value: 'blue' });

      const result = await createFlagVariationsRepository(db).updateById('variation-1', { value: 'green' });

      expect(result).toMatchObject({ key: 'on', value: 'green' });
    });

    it('updates a soft-deleted variation', async () => {
      await insertFlagVariation(db, { id: 'variation-1', key: 'on', deletedAt: new Date() });

      const result = await createFlagVariationsRepository(db).updateById('variation-1', { key: 'renamed' });

      expect(result).toMatchObject({ key: 'renamed', deletedAt: expect.any(Date) });
    });

    it('rejects renaming to a key another variation of the flag uses as a unique violation', async () => {
      const flag = await insertFeatureFlag(db);
      await insertFlagVariation(db, { id: 'variation-1', flagId: flag.id, key: 'on' });
      await insertFlagVariation(db, { flagId: flag.id, key: 'off' });

      const error = await createFlagVariationsRepository(db)
        .updateById('variation-1', { key: 'off' })
        .catch((error: unknown) => error);

      expect(isUniqueViolation(error)).toBe(true);
      const [row] = await db.select().from(flagVariations).where(eq(flagVariations.id, 'variation-1'));
      expect(row.key).toBe('on');
    });

    it('throws NotFoundError when the variation does not exist', async () => {
      await expect(createFlagVariationsRepository(db).updateById('missing', { key: 'off' })).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe('softDeleteById', () => {
    it('soft deletes the variation and returns the deleted row', async () => {
      const flag = await insertFeatureFlag(db);
      await insertFlagVariation(db, { id: 'variation-1', flagId: flag.id, key: 'on', value: true });
      await insertFlagVariation(db, { id: 'variation-2', flagId: flag.id, key: 'off' });

      const result = await createFlagVariationsRepository(db).softDeleteById('variation-1');

      expect(result).toMatchObject({ id: 'variation-1', key: 'on', value: true, deletedAt: expect.any(Date) });
      const rows = await db.select().from(flagVariations).orderBy(flagVariations.id);
      expect(rows.map(({ id, deletedAt }) => ({ id, deleted: deletedAt !== null }))).toEqual([
        { id: 'variation-1', deleted: true },
        { id: 'variation-2', deleted: false },
      ]);
    });

    it('succeeds again on an already soft-deleted variation, overwriting deletedAt', async () => {
      const deletedAt = new Date(Date.UTC(2020, 0, 1));
      await insertFlagVariation(db, { id: 'variation-1', deletedAt });

      const result = await createFlagVariationsRepository(db).softDeleteById('variation-1');

      expect(result.deletedAt?.getTime()).toBeGreaterThan(deletedAt.getTime());
      const [row] = await db.select().from(flagVariations).where(eq(flagVariations.id, 'variation-1'));
      expect(row.deletedAt?.getTime()).toBeGreaterThan(deletedAt.getTime());
    });

    it('soft deletes a variation still served by flag environments and rules, leaving the references in place', async () => {
      const { development, production, variations } = await seedFlagWithRollout(db);

      await createFlagVariationsRepository(db).softDeleteById(variations.off.id);
      await createFlagVariationsRepository(db).softDeleteById(variations.on.id);

      const deleted = await db
        .select({ deletedAt: flagVariations.deletedAt })
        .from(flagVariations)
        .where(inArray(flagVariations.id, [variations.off.id, variations.on.id]));
      expect(deleted.map(({ deletedAt }) => deletedAt !== null)).toEqual([true, true]);
      const defaultServeIds = await db
        .select({ defaultServeId: flagEnvironments.defaultServeId })
        .from(flagEnvironments)
        .where(eq(flagEnvironments.defaultServeId, variations.off.id));
      expect(defaultServeIds).toHaveLength(2);
      const servingRules = await db
        .select({ id: rules.id, deletedAt: rules.deletedAt })
        .from(rules)
        .where(eq(rules.serveVariationId, variations.on.id));
      expect(servingRules).toHaveLength(2);
      expect(servingRules).toEqual(
        expect.arrayContaining([
          { id: development.segmentTargetingRule.id, deletedAt: null },
          { id: production.segmentTargetingRule.id, deletedAt: null },
        ]),
      );
    });

    it('throws NotFoundError when the variation does not exist', async () => {
      await expect(createFlagVariationsRepository(db).softDeleteById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('list', () => {
    it('returns variation columns, sorted by key ascending by default', async () => {
      const flag = await insertFeatureFlag(db);
      const off = await insertFlagVariation(db, { id: 'variation-off', flagId: flag.id, key: 'off', value: false });
      const on = await insertFlagVariation(db, { id: 'variation-on', flagId: flag.id, key: 'on', value: true });
      const blue = await insertFlagVariation(db, { id: 'variation-blue', flagId: flag.id, key: 'blue', value: 'b' });

      const result = await createFlagVariationsRepository(db).list({ pagination: ALL });

      expect(result).toEqual([blue, off, on]);
    });

    it('sorts by the requested field and direction', async () => {
      const flag = await insertFeatureFlag(db);
      const day = (n: number) => new Date(Date.UTC(2026, 0, n));
      await insertFlagVariation(db, {
        id: 'variation-a',
        flagId: flag.id,
        key: 'a',
        createdAt: day(2),
        updatedAt: day(1),
      });
      await insertFlagVariation(db, {
        id: 'variation-b',
        flagId: flag.id,
        key: 'b',
        createdAt: day(3),
        updatedAt: day(2),
      });
      await insertFlagVariation(db, {
        id: 'variation-c',
        flagId: flag.id,
        key: 'c',
        createdAt: day(1),
        updatedAt: day(3),
      });

      const result = await createFlagVariationsRepository(db).list({
        pagination: ALL,
        sort: { field: 'createdAt', direction: ColumnSortingDirection.DESC },
      });

      expect(ids(result)).toEqual(['variation-b', 'variation-a', 'variation-c']);
    });

    it('returns the requested page, and count matches the unpaged total', async () => {
      const flag = await insertFeatureFlag(db);
      await insertVariations(flag.id, 5);
      const repository = createFlagVariationsRepository(db);
      const filters = { flagIds: [flag.id] };

      const page = await repository.list({ filters, pagination: { limit: 2, offset: 2 } });

      expect(ids(page)).toEqual(['variation-2', 'variation-3']);
      expect(await repository.count(filters)).toBe(5);
    });

    it('defaults the offset to 0 when only a limit is given', async () => {
      const flag = await insertFeatureFlag(db);
      await insertVariations(flag.id, 3);

      const page = await createFlagVariationsRepository(db).list({ pagination: { limit: 2 } });

      expect(ids(page)).toEqual(['variation-0', 'variation-1']);
    });

    it('excludes soft-deleted variations unless deleted ones are included', async () => {
      const flag = await insertFeatureFlag(db);
      await insertFlagVariation(db, { id: 'active', flagId: flag.id, key: 'a' });
      await insertFlagVariation(db, { id: 'deleted', flagId: flag.id, key: 'b', deletedAt: new Date() });
      const repository = createFlagVariationsRepository(db);

      expect(ids(await repository.list({ pagination: ALL }))).toEqual(['active']);
      expect(ids(await repository.list({ pagination: ALL, filters: {} }))).toEqual(['active']);
      expect(ids(await repository.list({ pagination: ALL, filters: { include: { deleted: true } } }))).toEqual([
        'active',
        'deleted',
      ]);
    });

    it('filters by flag, variation ids and keys, combined', async () => {
      const flag = await insertFeatureFlag(db);
      const otherFlag = await insertFeatureFlag(db);
      await insertVariations(flag.id, 3);
      await insertVariations(otherFlag.id, 2, 'other');
      const repository = createFlagVariationsRepository(db);

      const byFlag = await repository.list({ pagination: ALL, filters: { flagIds: [otherFlag.id] } });
      const byIds = await repository.list({ pagination: ALL, filters: { ids: ['variation-0', 'other-1'] } });
      const byKeys = await repository.list({ pagination: ALL, filters: { keys: ['variation-key-2', 'other-key-0'] } });
      const combined = await repository.list({
        pagination: ALL,
        filters: { flagIds: [flag.id], ids: ['variation-0', 'variation-1', 'other-0'], keys: ['variation-key-1'] },
      });

      expect(ids(byFlag)).toEqual(['other-0', 'other-1']);
      expect(ids(byIds)).toEqual(['other-1', 'variation-0']);
      expect(ids(byKeys)).toEqual(['other-0', 'variation-2']);
      expect(ids(combined)).toEqual(['variation-1']);
    });
  });

  describe('count', () => {
    it('counts active variations without filters', async () => {
      const flag = await insertFeatureFlag(db);
      await insertVariations(flag.id, 3);
      await insertFlagVariation(db, { flagId: flag.id, key: 'deleted', deletedAt: new Date() });

      expect(await createFlagVariationsRepository(db).count()).toBe(3);
    });

    it('applies the same filters as list', async () => {
      const flag = await insertFeatureFlag(db);
      const otherFlag = await insertFeatureFlag(db);
      await insertVariations(flag.id, 3);
      await insertVariations(otherFlag.id, 2, 'other');
      await insertFlagVariation(db, { flagId: flag.id, key: 'deleted', deletedAt: new Date() });
      const repository = createFlagVariationsRepository(db);

      expect(await repository.count({ flagIds: [flag.id] })).toBe(3);
      expect(await repository.count({ flagIds: [flag.id], include: { deleted: true } })).toBe(4);
      expect(await repository.count({ ids: ['variation-0', 'other-1'] })).toBe(2);
      expect(await repository.count({ keys: ['other-key-0'] })).toBe(1);
    });

    it('returns 0 when no variation matches', async () => {
      await insertFlagVariation(db, { id: 'variation-1' });

      expect(await createFlagVariationsRepository(db).count({ ids: ['missing'] })).toBe(0);
    });
  });

  describe('exists', () => {
    it('is true when an active variation matches every filter', async () => {
      const flag = await insertFeatureFlag(db);
      await insertFlagVariation(db, { id: 'variation-1', flagId: flag.id, key: 'on' });

      expect(
        await createFlagVariationsRepository(db).exists({ flagIds: [flag.id], ids: ['variation-1'], keys: ['on'] }),
      ).toBe(true);
    });

    it('is false when the variation belongs to another flag', async () => {
      const flag = await insertFeatureFlag(db);
      await insertFlagVariation(db, { id: 'variation-1', key: 'on' });

      expect(await createFlagVariationsRepository(db).exists({ flagIds: [flag.id], keys: ['on'] })).toBe(false);
    });

    it('ignores soft-deleted variations unless deleted ones are included', async () => {
      await insertFlagVariation(db, { id: 'variation-1', deletedAt: new Date() });
      const repository = createFlagVariationsRepository(db);

      expect(await repository.exists({ ids: ['variation-1'] })).toBe(false);
      expect(await repository.exists({ ids: ['variation-1'], include: { deleted: true } })).toBe(true);
    });

    it('is false when there are no variations', async () => {
      expect(await createFlagVariationsRepository(db).exists({})).toBe(false);
    });
  });
});
