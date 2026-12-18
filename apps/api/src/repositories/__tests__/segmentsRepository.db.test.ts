// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { Clause, EnvironmentKey, Operator, RuleConditionType, type SegmentRuleCondition } from 'shared-types';

import createSegmentsRepository from 'repositories/segmentsRepository.js';
import { rules } from 'db/schema/rules.js';
import { segments } from 'db/schema/segments.js';
import { insertApplication, insertFeatureFlag, insertRule, insertSegment, insertTeam } from 'test/db/factories.js';
import { seedFlagWithRollout } from 'test/db/scenarios.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { ConflictError, NotFoundError } from '../../errors/AppError.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** Inserts segments `<prefix>-0`, `<prefix>-1`, … in the application, with `updatedAt` increasing in that order. */
async function insertSegments(applicationId: string, total: number, prefix = 'segment') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(
      await insertSegment(db, {
        id: `${prefix}-${i}`,
        applicationId,
        key: `${prefix}-key-${i}`,
        description: `Segment ${i}`,
        createdAt: new Date(2026, 0, 1 + i),
        updatedAt: new Date(2026, 0, 1 + i),
      }),
    );
  }
  return rows;
}

/** A rule condition that matches members of the segment, as flag rules use to target it. */
function segmentCondition(segmentId: string): SegmentRuleCondition {
  return { clause: Clause.If, operator: Operator.StrictEquals, segmentId, type: RuleConditionType.Segment };
}

describe('segmentsRepository', () => {
  describe('findOwningTeamId', () => {
    it('returns the id of the team that owns the segment application', async () => {
      const team = await insertTeam(db, { id: 'team-1' });
      const application = await insertApplication(db, { teamId: team.id });
      await insertSegment(db, { id: 'segment-1', applicationId: application.id });

      expect(await createSegmentsRepository(db).findOwningTeamId('segment-1')).toBe('team-1');
    });

    it('returns null when the segment does not exist', async () => {
      expect(await createSegmentsRepository(db).findOwningTeamId('missing')).toBeNull();
    });
  });

  describe('list', () => {
    it('returns segment columns with the application name, sorted by updatedAt descending by default', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      const [first, second] = await insertSegments(application.id, 2);

      const result = await createSegmentsRepository(db).list({ pagination: ALL });

      expect(result).toEqual([
        {
          applicationId: application.id,
          applicationName: 'checkout',
          createdAt: second.createdAt,
          deletedAt: null,
          description: 'Segment 1',
          id: 'segment-1',
          key: 'segment-key-1',
          updatedAt: second.updatedAt,
        },
        {
          applicationId: application.id,
          applicationName: 'checkout',
          createdAt: first.createdAt,
          deletedAt: null,
          description: 'Segment 0',
          id: 'segment-0',
          key: 'segment-key-0',
          updatedAt: first.updatedAt,
        },
      ]);
    });

    it('sorts by the requested field and direction', async () => {
      const application = await insertApplication(db);
      await insertSegments(application.id, 3);

      const result = await createSegmentsRepository(db).list({
        pagination: ALL,
        sort: { field: 'createdAt', direction: ColumnSortingDirection.ASC },
      });

      expect(result.map(({ id }) => id)).toEqual(['segment-0', 'segment-1', 'segment-2']);
    });

    it('returns the requested page, and count matches the unpaged total', async () => {
      const application = await insertApplication(db);
      await insertSegments(application.id, 5);
      const repository = createSegmentsRepository(db);
      const filters = { applicationIds: [application.id] };

      const page = await repository.list({ filters, pagination: { limit: 2, offset: 2 } });

      expect(page.map(({ id }) => id)).toEqual(['segment-2', 'segment-1']);
      expect(await repository.count({ filters })).toBe(5);
    });

    it('excludes soft-deleted segments unless deleted ones are included', async () => {
      const application = await insertApplication(db);
      await insertSegment(db, { id: 'active', applicationId: application.id, updatedAt: new Date(2026, 0, 2) });
      await insertSegment(db, {
        id: 'deleted',
        applicationId: application.id,
        deletedAt: new Date(),
        updatedAt: new Date(2026, 0, 1),
      });
      const repository = createSegmentsRepository(db);

      expect((await repository.list({ pagination: ALL })).map(({ id }) => id)).toEqual(['active']);
      expect(
        (await repository.list({ pagination: ALL, filters: { include: { deleted: true } } })).map(({ id }) => id),
      ).toEqual(['active', 'deleted']);
    });

    it('filters by application, segment ids and key search', async () => {
      const application = await insertApplication(db);
      const otherApplication = await insertApplication(db);
      await insertSegments(application.id, 3);
      await insertSegments(otherApplication.id, 2, 'other');
      const repository = createSegmentsRepository(db);

      const byApplication = await repository.list({
        pagination: ALL,
        filters: { applicationIds: [otherApplication.id] },
      });
      const byIds = await repository.list({ pagination: ALL, filters: { segmentIds: ['segment-0', 'other-1'] } });
      const bySearch = await repository.list({ pagination: ALL, filters: { search: 'KEY-2' } });

      expect(byApplication.map(({ id }) => id)).toEqual(['other-1', 'other-0']);
      expect(byIds.map(({ id }) => id)).toEqual(['other-1', 'segment-0']);
      expect(bySearch.map(({ id }) => id)).toEqual(['segment-2']);
    });

    describe('with flagTargetCount', () => {
      it('counts distinct flags whose active rules target each segment, across environments', async () => {
        // The scenario's flag targets the segment in both environments; a second flag targets it in one.
        const { flag, segment, development } = await seedFlagWithRollout(db);
        const otherFlag = await insertFeatureFlag(db, { applicationId: flag.applicationId });
        await insertRule(db, {
          environmentId: development.environmentId,
          flagId: otherFlag.id,
          orderPosition: 2,
          conditions: [segmentCondition(segment.id)],
        });
        await insertSegment(db, {
          id: 'untargeted',
          applicationId: flag.applicationId,
          updatedAt: new Date(segment.updatedAt.getTime() - 1000),
        });

        const result = await createSegmentsRepository(db).list({ pagination: ALL, with: { flagTargetCount: true } });

        expect(result).toMatchObject([
          { id: segment.id, flagTargetCount: 2 },
          { id: 'untargeted', flagTargetCount: 0 },
        ]);
        expect(result[0]).toEqual({ ...segment, applicationName: expect.any(String), flagTargetCount: 2 });
      });

      it('ignores soft-deleted rules and excludes soft-deleted segments', async () => {
        const { flag, segment, development, production } = await seedFlagWithRollout(db);
        await db.update(rules).set({ deletedAt: new Date() }).where(eq(rules.id, development.segmentTargetingRule.id));
        await db.update(rules).set({ deletedAt: new Date() }).where(eq(rules.id, production.segmentTargetingRule.id));
        await insertSegment(db, { id: 'deleted', applicationId: flag.applicationId, deletedAt: new Date() });
        await insertRule(db, {
          environmentId: development.environmentId,
          flagId: flag.id,
          orderPosition: 2,
          conditions: [segmentCondition('deleted')],
        });

        const result = await createSegmentsRepository(db).list({ pagination: ALL, with: { flagTargetCount: true } });

        expect(result).toMatchObject([{ id: segment.id, flagTargetCount: 0 }]);
      });

      it('applies filters and pagination', async () => {
        const application = await insertApplication(db);
        const otherApplication = await insertApplication(db);
        await insertSegments(application.id, 5);
        await insertSegments(otherApplication.id, 2, 'other');

        const result = await createSegmentsRepository(db).list({
          filters: { applicationIds: [application.id] },
          pagination: { limit: 2, offset: 1 },
          with: { flagTargetCount: true },
        });

        expect(result.map(({ id }) => id)).toEqual(['segment-3', 'segment-2']);
      });
    });
  });

  describe('count', () => {
    it('counts active segments without filters', async () => {
      const application = await insertApplication(db);
      await insertSegments(application.id, 3);
      await insertSegment(db, { applicationId: application.id, deletedAt: new Date() });

      expect(await createSegmentsRepository(db).count()).toBe(3);
    });

    it('applies the same filters as list', async () => {
      const application = await insertApplication(db);
      const otherApplication = await insertApplication(db);
      await insertSegments(application.id, 3);
      await insertSegments(otherApplication.id, 2, 'other');
      await insertSegment(db, { applicationId: application.id, key: 'segment-key-deleted', deletedAt: new Date() });
      const repository = createSegmentsRepository(db);

      expect(await repository.count({ filters: { applicationIds: [application.id] } })).toBe(3);
      expect(
        await repository.count({ filters: { applicationIds: [application.id], include: { deleted: true } } }),
      ).toBe(4);
      expect(await repository.count({ filters: { segmentIds: ['segment-0', 'other-1'] } })).toBe(2);
      expect(await repository.count({ filters: { search: 'other' } })).toBe(2);
    });

    it('returns 0 when no segment matches', async () => {
      expect(await createSegmentsRepository(db).count({ filters: { segmentIds: ['missing'] } })).toBe(0);
    });
  });

  describe('countFlagTargetsPerEnvironment', () => {
    it('counts distinct flags per environment whose active rules target the segment', async () => {
      const { flag, segment, development } = await seedFlagWithRollout(db);
      const otherFlag = await insertFeatureFlag(db, { applicationId: flag.applicationId });
      await insertRule(db, {
        environmentId: development.environmentId,
        flagId: otherFlag.id,
        orderPosition: 2,
        conditions: [segmentCondition(segment.id)],
      });
      await insertRule(db, {
        environmentId: development.environmentId,
        flagId: otherFlag.id,
        orderPosition: 3,
        conditions: [segmentCondition(segment.id)],
      });
      await insertRule(db, {
        environmentId: development.environmentId,
        flagId: (await insertFeatureFlag(db, { applicationId: flag.applicationId })).id,
        orderPosition: 4,
        deletedAt: new Date(),
        conditions: [segmentCondition(segment.id)],
      });

      const result = await createSegmentsRepository(db).countFlagTargetsPerEnvironment(segment.id);

      expect(result.toSorted((a, b) => a.environmentKey.localeCompare(b.environmentKey))).toEqual([
        { count: 2, environmentKey: EnvironmentKey.Development },
        { count: 1, environmentKey: EnvironmentKey.Production },
      ]);
    });

    it('returns no rows when no rule targets the segment', async () => {
      const segment = await insertSegment(db);

      expect(await createSegmentsRepository(db).countFlagTargetsPerEnvironment(segment.id)).toEqual([]);
    });
  });

  describe('findById', () => {
    it('returns the segment with its application name', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      const segment = await insertSegment(db, {
        id: 'segment-1',
        applicationId: application.id,
        key: 'beta-users',
        description: 'Beta users',
      });

      expect(await createSegmentsRepository(db).findById('segment-1')).toEqual({
        applicationId: application.id,
        applicationName: 'checkout',
        createdAt: segment.createdAt,
        deletedAt: null,
        description: 'Beta users',
        id: 'segment-1',
        key: 'beta-users',
        updatedAt: segment.updatedAt,
      });
    });

    it('returns null when the segment does not exist', async () => {
      expect(await createSegmentsRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('getById', () => {
    it('returns the segment', async () => {
      await insertSegment(db, { id: 'segment-1', key: 'beta-users' });

      expect(await createSegmentsRepository(db).getById('segment-1')).toMatchObject({
        id: 'segment-1',
        key: 'beta-users',
      });
    });

    it('throws NotFoundError when the segment does not exist', async () => {
      await expect(createSegmentsRepository(db).getById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('findByKey', () => {
    it('returns the segment with the key in the given application', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      const otherApplication = await insertApplication(db);
      await insertSegment(db, { id: 'other-segment', applicationId: otherApplication.id, key: 'beta-users' });
      await insertSegment(db, { id: 'segment-1', applicationId: application.id, key: 'beta-users' });

      expect(await createSegmentsRepository(db).findByKey(application.id, 'beta-users')).toMatchObject({
        id: 'segment-1',
        applicationId: application.id,
        applicationName: 'checkout',
        key: 'beta-users',
      });
    });

    it('returns null when the application has no segment with the key', async () => {
      const application = await insertApplication(db);
      await insertSegment(db, { key: 'beta-users' });

      expect(await createSegmentsRepository(db).findByKey(application.id, 'beta-users')).toBeNull();
    });
  });

  describe('findByApplicationNameAndKey', () => {
    it('returns the segment with the key in the named application', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      await insertSegment(db, { id: 'other-segment', key: 'beta-users' });
      await insertSegment(db, { id: 'segment-1', applicationId: application.id, key: 'beta-users' });

      expect(await createSegmentsRepository(db).findByApplicationNameAndKey('checkout', 'beta-users')).toMatchObject({
        id: 'segment-1',
        applicationId: application.id,
        applicationName: 'checkout',
        key: 'beta-users',
      });
    });

    it('returns null when the named application has no segment with the key', async () => {
      await insertApplication(db, { name: 'checkout' });
      await insertSegment(db, { key: 'beta-users' });

      expect(await createSegmentsRepository(db).findByApplicationNameAndKey('checkout', 'beta-users')).toBeNull();
    });
  });

  describe('getByApplicationNameAndKey', () => {
    it('returns the segment', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      await insertSegment(db, { id: 'segment-1', applicationId: application.id, key: 'beta-users' });

      expect(await createSegmentsRepository(db).getByApplicationNameAndKey('checkout', 'beta-users')).toMatchObject({
        id: 'segment-1',
      });
    });

    it('throws NotFoundError when the segment does not exist', async () => {
      await insertApplication(db, { name: 'checkout' });

      await expect(createSegmentsRepository(db).getByApplicationNameAndKey('checkout', 'missing')).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe('create', () => {
    it('inserts the segment and returns the row', async () => {
      const application = await insertApplication(db);

      const result = await createSegmentsRepository(db).create({
        applicationId: application.id,
        key: 'beta-users',
        description: 'Beta users',
      });

      expect(result).toMatchObject({
        applicationId: application.id,
        deletedAt: null,
        description: 'Beta users',
        key: 'beta-users',
      });
      expect(await db.select().from(segments)).toEqual([result]);
    });

    it('rejects a duplicate key in the same application as a unique violation', async () => {
      const application = await insertApplication(db);
      await insertSegment(db, { applicationId: application.id, key: 'beta-users' });

      const error = await createSegmentsRepository(db)
        .create({ applicationId: application.id, key: 'beta-users', description: 'Beta users' })
        .catch((error: unknown) => error);

      expect(isUniqueViolation(error)).toBe(true);
    });

    it('allows the same key in another application', async () => {
      await insertSegment(db, { key: 'beta-users' });
      const application = await insertApplication(db);

      await createSegmentsRepository(db).create({
        applicationId: application.id,
        key: 'beta-users',
        description: 'Beta users',
      });

      expect(await db.select().from(segments).where(eq(segments.key, 'beta-users'))).toHaveLength(2);
    });

    it('rejects a missing application as a foreign key violation', async () => {
      const error = await createSegmentsRepository(db)
        .create({ applicationId: 'missing', key: 'beta-users', description: 'Beta users' })
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
    });
  });

  describe('createMany', () => {
    it('inserts every segment and returns the rows', async () => {
      const application = await insertApplication(db);

      const result = await createSegmentsRepository(db).createMany([
        { applicationId: application.id, key: 'beta-users', description: 'Beta users' },
        { applicationId: application.id, key: 'staff', description: 'Staff' },
      ]);

      expect(result.map(({ key, description }) => ({ key, description }))).toEqual([
        { key: 'beta-users', description: 'Beta users' },
        { key: 'staff', description: 'Staff' },
      ]);
      expect(await db.select().from(segments).orderBy(segments.key)).toEqual(
        result.toSorted((a, b) => a.key.localeCompare(b.key)),
      );
    });

    it('returns an empty list for no payloads', async () => {
      expect(await createSegmentsRepository(db).createMany([])).toEqual([]);
    });

    it('throws a ConflictError wrapping the unique violation on a duplicate key, inserting nothing', async () => {
      const application = await insertApplication(db);
      await insertSegment(db, { id: 'existing', applicationId: application.id, key: 'beta-users' });

      const error = await createSegmentsRepository(db)
        .createMany([
          { applicationId: application.id, key: 'staff', description: 'Staff' },
          { applicationId: application.id, key: 'beta-users', description: 'Beta users' },
        ])
        .catch((error: unknown) => error);

      expect(error).toBeInstanceOf(ConflictError);
      expect(error).toMatchObject({ status: 409, errors: [{ field: 'key', code: 'DUPLICATE' }] });
      expect(isUniqueViolation(error)).toBe(true);
      expect((await db.select().from(segments)).map(({ id }) => id)).toEqual(['existing']);
    });

    it('rejects a missing application as a foreign key violation', async () => {
      const error = await createSegmentsRepository(db)
        .createMany([{ applicationId: 'missing', key: 'beta-users', description: 'Beta users' }])
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
    });
  });

  describe('exists', () => {
    it('is true when an active segment matches every filter', async () => {
      const application = await insertApplication(db);
      await insertSegment(db, { id: 'segment-1', applicationId: application.id, key: 'beta-users' });

      expect(
        await createSegmentsRepository(db).exists({
          applicationIds: [application.id],
          segmentIds: ['segment-1'],
          search: 'beta',
        }),
      ).toBe(true);
    });

    it('is false when the segment belongs to another application', async () => {
      const application = await insertApplication(db);
      await insertSegment(db, { id: 'segment-1' });

      expect(
        await createSegmentsRepository(db).exists({ applicationIds: [application.id], segmentIds: ['segment-1'] }),
      ).toBe(false);
    });

    it('ignores soft-deleted segments unless deleted ones are included', async () => {
      await insertSegment(db, { id: 'segment-1', deletedAt: new Date() });
      const repository = createSegmentsRepository(db);

      expect(await repository.exists({ segmentIds: ['segment-1'] })).toBe(false);
      expect(await repository.exists({ segmentIds: ['segment-1'], include: { deleted: true } })).toBe(true);
    });

    it('is false when there are no segments', async () => {
      expect(await createSegmentsRepository(db).exists({})).toBe(false);
    });
  });

  describe('updateById', () => {
    it('updates the segment and returns the updated row', async () => {
      const updatedAt = new Date(2020, 0, 1);
      await insertSegment(db, { id: 'segment-1', key: 'beta-users', description: 'Old', updatedAt });
      await insertSegment(db, { id: 'segment-2', description: 'Untouched' });

      const result = await createSegmentsRepository(db).updateById('segment-1', { description: 'New' });

      expect(result).toMatchObject({ id: 'segment-1', key: 'beta-users', description: 'New' });
      expect(result?.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
      const rows = await db.select().from(segments).orderBy(segments.id);
      expect(rows.map(({ id, description }) => ({ id, description }))).toEqual([
        { id: 'segment-1', description: 'New' },
        { id: 'segment-2', description: 'Untouched' },
      ]);
    });

    it('returns null when the segment does not exist', async () => {
      expect(await createSegmentsRepository(db).updateById('missing', { description: 'New' })).toBeNull();
    });
  });

  describe('softDeleteMany', () => {
    it('soft deletes the given segments and returns them', async () => {
      const application = await insertApplication(db, { name: 'checkout' });
      await insertSegments(application.id, 3);

      const result = await createSegmentsRepository(db).softDeleteMany(['segment-0', 'segment-2', 'missing']);

      expect(
        result.map(({ id, applicationName }) => ({ id, applicationName })).toSorted((a, b) => a.id.localeCompare(b.id)),
      ).toEqual([
        { id: 'segment-0', applicationName: 'checkout' },
        { id: 'segment-2', applicationName: 'checkout' },
      ]);
      const rows = await db.select().from(segments).orderBy(segments.id);
      expect(rows.map(({ id, deletedAt }) => ({ id, deleted: deletedAt !== null }))).toEqual([
        { id: 'segment-0', deleted: true },
        { id: 'segment-1', deleted: false },
        { id: 'segment-2', deleted: true },
      ]);
    });

    it('returns an empty list for no ids', async () => {
      await insertSegment(db, { id: 'segment-1' });

      expect(await createSegmentsRepository(db).softDeleteMany([])).toEqual([]);
      expect((await db.select().from(segments))[0].deletedAt).toBeNull();
    });
  });
});
