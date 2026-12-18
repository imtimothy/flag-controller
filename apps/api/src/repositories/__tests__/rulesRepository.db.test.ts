// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { eq, isNull } from 'drizzle-orm';
import { Clause, FractionalType, Operator, RuleConditionType, RuleConditionValueType } from 'shared-types';
import { describe, expect, it } from 'vitest';

import { environments } from 'db/schema/environments.js';
import { rules } from 'db/schema/rules.js';
import createRulesRepository from 'repositories/rulesRepository.js';
import {
  insertApplication,
  insertEnvironment,
  insertFeatureFlag,
  insertFlagVariation,
  insertFractional,
  insertRule,
  insertSegment,
  insertTeam,
} from 'test/db/factories.js';
import { seedFlagWithRollout } from 'test/db/scenarios.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { NotFoundError } from '../../errors/AppError.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

const EMAIL_CONDITION = {
  clause: Clause.If,
  context: 'email',
  operator: Operator.EndsWith,
  type: RuleConditionType.Context as const,
  values: '@example.com',
  valuesType: RuleConditionValueType.String,
};

/** A flag `checkout` with an `on` variation, and the development and production environments of its application. */
async function seedFlag() {
  const flag = await insertFeatureFlag(db, { key: 'checkout' });
  const [development, production] = await db
    .select()
    .from(environments)
    .where(eq(environments.applicationId, flag.applicationId))
    .orderBy(environments.key);
  const variation = await insertFlagVariation(db, { flagId: flag.id, key: 'on', value: true });

  return { flag, development, production, variation };
}

/** Inserts rules `rule-0`, `rule-1`, … with `orderPosition` equal to the index, in reverse order. */
async function insertRules(total: number, overrides: Parameters<typeof insertRule>[1]) {
  for (let i = total - 1; i >= 0; i--) {
    await insertRule(db, { id: `rule-${i}`, key: `key-${i}`, orderPosition: i, ...overrides });
  }
}

const allRules = () => db.select().from(rules);
const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort();

describe('rulesRepository', () => {
  describe('findOwningTeamId', () => {
    it('returns the team that owns the application of the rule environment', async () => {
      const team = await insertTeam(db, { id: 'team-1' });
      const application = await insertApplication(db, { teamId: team.id });
      const environment = await insertEnvironment(db, { applicationId: application.id });
      await insertRule(db, { id: 'rule-1', environmentId: environment.id });

      expect(await createRulesRepository(db).findOwningTeamId('rule-1')).toBe('team-1');
    });

    it('returns null when the rule does not exist', async () => {
      expect(await createRulesRepository(db).findOwningTeamId('missing')).toBeNull();
    });
  });

  describe('create', () => {
    it('inserts a flag rule and returns it joined with the flag and variation keys', async () => {
      const { flag, development, variation } = await seedFlag();

      const result = await createRulesRepository(db).create({
        conditions: [EMAIL_CONDITION],
        environmentId: development.id,
        flagId: flag.id,
        key: 'internal-users',
        orderPosition: 3,
        serveFractionalId: null,
        serveVariationId: variation.id,
      });

      expect(result).toEqual({
        conditions: [EMAIL_CONDITION],
        createdAt: expect.any(Date),
        deletedAt: null,
        environmentId: development.id,
        flagId: flag.id,
        flagKey: 'checkout',
        id: expect.any(String),
        key: 'internal-users',
        orderPosition: 3,
        segmentId: null,
        segmentKey: null,
        serveFractional: null,
        serveFractionalId: null,
        serveVariationId: variation.id,
        serveVariationKey: 'on',
        updatedAt: expect.any(Date),
      });
      expect(await allRules()).toEqual([
        expect.objectContaining({ id: result.id, key: 'internal-users', flagId: flag.id }),
      ]);
    });

    it('returns the served fractional of a flag rule', async () => {
      const { flag, development } = await seedFlag();
      const weights: [string, number][] = [
        ['on', 20],
        ['off', 80],
      ];
      const fractional = await insertFractional(db, { id: 'fractional-1', type: FractionalType.WeightOnly, weights });

      const result = await createRulesRepository(db).create({
        conditions: [],
        environmentId: development.id,
        flagId: flag.id,
        key: 'rollout',
        orderPosition: 0,
        serveFractionalId: fractional.id,
        serveVariationId: null,
      });

      expect(result).toMatchObject({
        serveFractionalId: 'fractional-1',
        serveFractional: { id: 'fractional-1', type: FractionalType.WeightOnly, var: null, weights },
        serveVariationKey: null,
      });
    });

    it('inserts a segment rule and returns it joined with the segment key', async () => {
      const environment = await insertEnvironment(db);
      const segment = await insertSegment(db, { applicationId: environment.applicationId, key: 'beta-users' });

      const result = await createRulesRepository(db).create({
        conditions: [EMAIL_CONDITION],
        environmentId: environment.id,
        key: 'default',
        orderPosition: 0,
        segmentId: segment.id,
      });

      expect(result).toMatchObject({
        environmentId: environment.id,
        flagId: null,
        flagKey: null,
        segmentId: segment.id,
        segmentKey: 'beta-users',
        serveFractional: null,
        serveVariationKey: null,
      });
    });

    it('rejects a rule in a missing environment with a foreign-key violation', async () => {
      const { flag } = await seedFlag();

      const error = await createRulesRepository(db)
        .create({
          conditions: [],
          environmentId: 'missing',
          flagId: flag.id,
          key: 'default',
          orderPosition: 0,
          serveFractionalId: null,
          serveVariationId: null,
        })
        .catch((err: unknown) => err);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await allRules()).toEqual([]);
    });

    it('rejects a second live rule for the same segment and environment with a unique violation', async () => {
      const environment = await insertEnvironment(db);
      const segment = await insertSegment(db, { applicationId: environment.applicationId });
      await insertRule(db, { id: 'existing', environmentId: environment.id, segmentId: segment.id });

      const error = await createRulesRepository(db)
        .create({
          conditions: [],
          environmentId: environment.id,
          key: 'default',
          orderPosition: 0,
          segmentId: segment.id,
        })
        .catch((err: unknown) => err);

      expect(isUniqueViolation(error)).toBe(true);
      expect(ids(await allRules())).toEqual(['existing']);
    });

    it('allows a segment rule when the previous one is soft-deleted or in another environment', async () => {
      const { development, production } = await seedFlag();
      const segment = await insertSegment(db, { applicationId: development.applicationId });
      await insertRule(db, { environmentId: development.id, segmentId: segment.id, deletedAt: new Date() });
      await insertRule(db, { environmentId: production.id, segmentId: segment.id });

      const result = await createRulesRepository(db).create({
        conditions: [],
        environmentId: development.id,
        key: 'default',
        orderPosition: 0,
        segmentId: segment.id,
      });

      expect(result).toMatchObject({ environmentId: development.id, segmentId: segment.id, deletedAt: null });
    });
  });

  describe('createMany', () => {
    it('returns an empty list and writes nothing for an empty batch', async () => {
      expect(await createRulesRepository(db).createMany([])).toEqual([]);
      expect(await allRules()).toEqual([]);
    });

    it('inserts every rule and returns them joined, in input order', async () => {
      const { flag, development, production, variation } = await seedFlag();
      const rule = { conditions: [], flagId: flag.id, serveFractionalId: null, serveVariationId: variation.id };

      const result = await createRulesRepository(db).createMany([
        { ...rule, environmentId: development.id, key: 'first', orderPosition: 0 },
        { ...rule, environmentId: production.id, key: 'second', orderPosition: 1 },
      ]);

      expect(result).toEqual([
        expect.objectContaining({ environmentId: development.id, key: 'first', flagKey: 'checkout' }),
        expect.objectContaining({ environmentId: production.id, key: 'second', serveVariationKey: 'on' }),
      ]);
      expect(ids(await allRules())).toEqual(ids(result));
    });

    it('rejects with a unique violation when two segment rules share an environment', async () => {
      const environment = await insertEnvironment(db);
      const segment = await insertSegment(db, { applicationId: environment.applicationId });
      const rule = { conditions: [], environmentId: environment.id, key: 'default', segmentId: segment.id };

      const error = await createRulesRepository(db)
        .createMany([
          { ...rule, orderPosition: 0 },
          { ...rule, orderPosition: 1 },
        ])
        .catch((err: unknown) => err);

      expect(isUniqueViolation(error)).toBe(true);
    });
  });

  describe('updateById', () => {
    it('updates the rule and returns it joined', async () => {
      const { flag, development, variation } = await seedFlag();
      await insertRule(db, {
        id: 'rule-1',
        environmentId: development.id,
        flagId: flag.id,
        serveVariationId: variation.id,
        conditions: [],
        orderPosition: 0,
        updatedAt: new Date('2020-01-01'),
      });

      const result = await createRulesRepository(db).updateById('rule-1', {
        conditions: [EMAIL_CONDITION],
        orderPosition: 5,
      });

      expect(result).toMatchObject({
        id: 'rule-1',
        conditions: [EMAIL_CONDITION],
        orderPosition: 5,
        flagKey: 'checkout',
        serveVariationKey: 'on',
      });
      const [stored] = await allRules();
      expect(stored).toMatchObject({ conditions: [EMAIL_CONDITION], orderPosition: 5 });
      expect(stored.updatedAt.getTime()).toBeGreaterThan(new Date('2020-01-01').getTime());
    });

    it('throws NotFoundError when the rule does not exist', async () => {
      await expect(createRulesRepository(db).updateById('missing', { orderPosition: 1 })).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe('updateMany', () => {
    it('returns an empty list and writes nothing for an empty batch', async () => {
      await insertRule(db, { id: 'rule-1', orderPosition: 0 });

      expect(await createRulesRepository(db).updateMany([])).toEqual([]);
      expect(await allRules()).toEqual([expect.objectContaining({ id: 'rule-1', orderPosition: 0 })]);
    });

    it('updates each rule by id and returns the updated rows in input order', async () => {
      const { flag, development, variation } = await seedFlag();
      const rule = { environmentId: development.id, flagId: flag.id };
      await insertRule(db, { ...rule, id: 'rule-1', orderPosition: 0 });
      await insertRule(db, { ...rule, id: 'rule-2', orderPosition: 1 });
      await insertRule(db, { ...rule, id: 'untouched', orderPosition: 2 });

      const result = await createRulesRepository(db).updateMany([
        { id: 'rule-2', orderPosition: 0 },
        { id: 'rule-1', orderPosition: 1, serveVariationId: variation.id },
      ]);

      expect(result).toEqual([
        expect.objectContaining({ id: 'rule-2', orderPosition: 0 }),
        expect.objectContaining({ id: 'rule-1', orderPosition: 1, serveVariationId: variation.id }),
      ]);
      const stored = await db.select().from(rules).orderBy(rules.id);
      expect(stored.map(({ id, orderPosition }) => [id, orderPosition])).toEqual([
        ['rule-1', 1],
        ['rule-2', 0],
        ['untouched', 2],
      ]);
    });

    it('skips ids that match no rule', async () => {
      await insertRule(db, { id: 'rule-1', orderPosition: 0 });

      const result = await createRulesRepository(db).updateMany([
        { id: 'rule-1', orderPosition: 4 },
        { id: 'missing', orderPosition: 5 },
      ]);

      expect(ids(result)).toEqual(['rule-1']);
    });

    it('rejects a missing variation with a foreign-key violation', async () => {
      await insertRule(db, { id: 'rule-1' });

      const error = await createRulesRepository(db)
        .updateMany([{ id: 'rule-1', serveVariationId: 'missing' }])
        .catch((err: unknown) => err);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await allRules()).toEqual([expect.objectContaining({ id: 'rule-1', serveVariationId: null })]);
    });
  });

  describe('findById', () => {
    it('returns the rule joined with its flag, variation and fractional', async () => {
      const { flag, development, variation } = await seedFlag();
      const rule = await insertRule(db, {
        id: 'rule-1',
        conditions: [],
        environmentId: development.id,
        flagId: flag.id,
        key: 'internal-users',
        orderPosition: 2,
        serveVariationId: variation.id,
      });

      expect(await createRulesRepository(db).findById('rule-1')).toEqual({
        conditions: [],
        createdAt: rule.createdAt,
        deletedAt: null,
        environmentId: development.id,
        flagId: flag.id,
        flagKey: 'checkout',
        id: 'rule-1',
        key: 'internal-users',
        orderPosition: 2,
        segmentId: null,
        segmentKey: null,
        serveFractional: null,
        serveFractionalId: null,
        serveVariationId: variation.id,
        serveVariationKey: 'on',
        updatedAt: rule.updatedAt,
      });
    });

    it('leaves out a soft-deleted served fractional', async () => {
      const fractional = await insertFractional(db, { id: 'fractional-1', deletedAt: new Date() });
      await insertRule(db, { id: 'rule-1', serveFractionalId: fractional.id });

      expect(await createRulesRepository(db).findById('rule-1')).toMatchObject({
        serveFractionalId: 'fractional-1',
        serveFractional: null,
      });
    });

    it('returns null when the rule does not exist', async () => {
      expect(await createRulesRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('getById', () => {
    it('returns the rule', async () => {
      await insertRule(db, { id: 'rule-1', key: 'internal-users' });

      expect(await createRulesRepository(db).getById('rule-1')).toMatchObject({ id: 'rule-1', key: 'internal-users' });
    });

    it('throws NotFoundError when the rule does not exist', async () => {
      await expect(createRulesRepository(db).getById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('list', () => {
    it('returns live rules joined, sorted by orderPosition ascending by default', async () => {
      const { flag, development, variation } = await seedFlag();
      await insertRules(3, { environmentId: development.id, flagId: flag.id, serveVariationId: variation.id });
      await insertRule(db, { id: 'deleted', environmentId: development.id, orderPosition: 1, deletedAt: new Date() });

      const result = await createRulesRepository(db).list({ pagination: ALL });

      expect(result.map(({ id }) => id)).toEqual(['rule-0', 'rule-1', 'rule-2']);
      expect(result[0]).toMatchObject({ key: 'key-0', flagKey: 'checkout', serveVariationKey: 'on', segmentKey: null });
    });

    it('sorts by the requested field and direction', async () => {
      await insertRules(3, {});

      const result = await createRulesRepository(db).list({
        pagination: ALL,
        sort: { field: 'key', direction: ColumnSortingDirection.DESC },
      });

      expect(result.map(({ id }) => id)).toEqual(['rule-2', 'rule-1', 'rule-0']);
    });

    it('returns the requested page, and count matches the unpaged total', async () => {
      const environment = await insertEnvironment(db);
      await insertRules(5, { environmentId: environment.id });
      const repository = createRulesRepository(db);

      const page = await repository.list({ pagination: { limit: 2, offset: 2 } });

      expect(page.map(({ id }) => id)).toEqual(['rule-2', 'rule-3']);
      expect(await repository.count()).toBe(5);
    });

    it('scopes by flag and environment', async () => {
      const seed = await seedFlagWithRollout(db);
      await insertRule(db, { environmentId: seed.development.environmentId, flagId: (await insertFeatureFlag(db)).id });

      const result = await createRulesRepository(db).list({
        pagination: ALL,
        filters: { flagIds: [seed.flag.id], environmentIds: [seed.development.environmentId] },
      });

      expect(ids(result)).toEqual(ids([seed.development.segmentTargetingRule, seed.development.rolloutRule]));
    });

    it('scopes by segment', async () => {
      const seed = await seedFlagWithRollout(db);

      const result = await createRulesRepository(db).list({
        pagination: ALL,
        filters: { segmentIds: [seed.segment.id] },
      });

      expect(ids(result)).toEqual(ids([seed.development.segmentRule, seed.production.segmentRule]));
      expect(result[0]).toMatchObject({ flagId: null, flagKey: null, segmentKey: seed.segment.key });
    });

    it('filters by keys', async () => {
      await insertRules(3, {});

      const result = await createRulesRepository(db).list({ pagination: ALL, filters: { keys: ['key-0', 'key-2'] } });

      expect(result.map(({ id }) => id)).toEqual(['rule-0', 'rule-2']);
    });

    it('filters serveIds across variations and fractionals', async () => {
      const seed = await seedFlagWithRollout(db);

      const result = await createRulesRepository(db).list({
        pagination: ALL,
        filters: { serveIds: [seed.variations.on.id, seed.production.rollout.id] },
      });

      expect(ids(result)).toEqual(
        ids([seed.development.segmentTargetingRule, seed.production.segmentTargetingRule, seed.production.rolloutRule]),
      );
    });

    it('filters by served fractional', async () => {
      const seed = await seedFlagWithRollout(db);

      const result = await createRulesRepository(db).list({
        pagination: ALL,
        filters: { serveFractionalIds: [seed.development.rollout.id] },
      });

      expect(result).toEqual([
        expect.objectContaining({
          id: seed.development.rolloutRule.id,
          serveFractional: expect.objectContaining({ id: seed.development.rollout.id }),
        }),
      ]);
    });

    it('includes soft-deleted rules when asked', async () => {
      await insertRule(db, { id: 'live', orderPosition: 0 });
      await insertRule(db, { id: 'deleted', orderPosition: 1, deletedAt: new Date() });

      const result = await createRulesRepository(db).list({ pagination: ALL, filters: { include: { deleted: true } } });

      expect(result.map(({ id }) => id)).toEqual(['live', 'deleted']);
    });

    it('keeps a rule whose fractional is soft-deleted, without the fractional', async () => {
      const fractional = await insertFractional(db, { deletedAt: new Date() });
      await insertRule(db, { id: 'rule-1', serveFractionalId: fractional.id });

      const result = await createRulesRepository(db).list({ pagination: ALL });

      expect(result).toEqual([expect.objectContaining({ id: 'rule-1', serveFractional: null })]);
    });
  });

  describe('count', () => {
    it('counts live rules without filters', async () => {
      await insertRules(3, {});
      await insertRule(db, { deletedAt: new Date() });

      expect(await createRulesRepository(db).count()).toBe(3);
    });

    it('counts rules matching the filters, including soft-deleted ones when asked', async () => {
      const seed = await seedFlagWithRollout(db);
      await db.update(rules).set({ deletedAt: new Date() }).where(eq(rules.id, seed.development.rolloutRule.id));
      const repository = createRulesRepository(db);

      expect(await repository.count({ flagIds: [seed.flag.id] })).toBe(3);
      expect(await repository.count({ flagIds: [seed.flag.id], include: { deleted: true } })).toBe(4);
    });

    it('returns 0 when no rule matches', async () => {
      await insertRule(db);

      expect(await createRulesRepository(db).count({ keys: ['missing'] })).toBe(0);
    });
  });

  describe('exists', () => {
    it('is true when a live rule matches', async () => {
      const seed = await seedFlagWithRollout(db);

      expect(
        await createRulesRepository(db).exists({
          segmentIds: [seed.segment.id],
          environmentIds: [seed.production.environmentId],
        }),
      ).toBe(true);
    });

    it('is false when only a soft-deleted rule matches, unless deleted rules are included', async () => {
      const segment = await insertSegment(db);
      await insertRule(db, { segmentId: segment.id, deletedAt: new Date() });
      const repository = createRulesRepository(db);

      expect(await repository.exists({ segmentIds: [segment.id] })).toBe(false);
      expect(await repository.exists({ segmentIds: [segment.id], include: { deleted: true } })).toBe(true);
    });

    it('is false when there are no rules', async () => {
      expect(await createRulesRepository(db).exists({})).toBe(false);
    });
  });

  describe('softDeleteMany', () => {
    it('returns an empty list and writes nothing for an empty batch', async () => {
      await insertRule(db, { id: 'rule-1' });

      expect(await createRulesRepository(db).softDeleteMany([])).toEqual([]);
      expect(await db.select().from(rules).where(isNull(rules.deletedAt))).toHaveLength(1);
    });

    it('soft-deletes the given rules and returns them joined', async () => {
      const { flag, development, variation } = await seedFlag();
      const rule = { environmentId: development.id, flagId: flag.id, serveVariationId: variation.id };
      await insertRule(db, { ...rule, id: 'rule-1' });
      await insertRule(db, { ...rule, id: 'rule-2' });
      await insertRule(db, { ...rule, id: 'kept' });

      const result = await createRulesRepository(db).softDeleteMany(['rule-1', 'rule-2', 'missing']);

      expect(ids(result)).toEqual(['rule-1', 'rule-2']);
      expect(result[0]).toMatchObject({ flagKey: 'checkout', serveVariationKey: 'on' });
      const live = await db.select().from(rules).where(isNull(rules.deletedAt));
      expect(ids(live)).toEqual(['kept']);
      expect(await allRules()).toHaveLength(3);
    });
  });

  describe('hardDeleteMany', () => {
    it('returns an empty list and writes nothing for an empty batch', async () => {
      await insertRule(db, { id: 'rule-1' });

      expect(await createRulesRepository(db).hardDeleteMany([])).toEqual([]);
      expect(await allRules()).toHaveLength(1);
    });

    it('deletes the given rules and returns them joined as they were', async () => {
      const environment = await insertEnvironment(db);
      const segment = await insertSegment(db, { applicationId: environment.applicationId, key: 'beta-users' });
      await insertRule(db, { id: 'rule-1', environmentId: environment.id, segmentId: segment.id });
      await insertRule(db, { id: 'rule-2', deletedAt: new Date() });
      await insertRule(db, { id: 'kept' });

      const result = await createRulesRepository(db).hardDeleteMany(['rule-1', 'rule-2', 'missing']);

      expect(ids(result)).toEqual(['rule-1', 'rule-2']);
      expect(result.find(({ id }) => id === 'rule-1')).toMatchObject({ segmentKey: 'beta-users' });
      expect(ids(await allRules())).toEqual(['kept']);
    });
  });
});
