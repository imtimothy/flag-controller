// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { eq } from 'drizzle-orm';
import { ErrorCode, FractionalType, type FractionalWeight } from 'shared-types';
import { describe, expect, it } from 'vitest';

import { fractionals } from 'db/schema/fractionals.js';
import { rules } from 'db/schema/rules.js';
import createFractionalsRepository from 'repositories/fractionalsRepository.js';
import { insertFractional, insertRule } from 'test/db/factories.js';
import { seedFlagWithRollout } from 'test/db/scenarios.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { NotFoundError } from '../../errors/AppError.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

// Unsorted keys, uneven and fractional numbers: jsonb must keep the array order and the values as given.
const WEIGHTS: FractionalWeight[] = [
  ['zeta', 33.3],
  ['alpha', 0],
  ['mid', 66.7],
];

const byId = (rows: { id: string }[]) => rows.map(({ id }) => id).toSorted();

describe('fractionalsRepository', () => {
  describe('create', () => {
    it.each([
      { type: FractionalType.WeightOnly, var: null },
      { type: FractionalType.Contextual, var: 'userId' },
    ])('inserts a $type fractional and returns the row with the weights unchanged', async (payload) => {
      const result = await createFractionalsRepository(db).create({ ...payload, weights: WEIGHTS });

      expect(result).toEqual({
        id: expect.any(String),
        type: payload.type,
        var: payload.var,
        weights: WEIGHTS,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        deletedAt: null,
      });
      expect(await db.select().from(fractionals)).toEqual([result]);
    });

    it('stores an empty weights list', async () => {
      const result = await createFractionalsRepository(db).create({ type: FractionalType.WeightOnly, weights: [] });

      expect(result.weights).toEqual([]);
      expect((await db.select().from(fractionals))[0].weights).toEqual([]);
    });

    it('rejects a type outside the check constraint', async () => {
      const error = await createFractionalsRepository(db)
        .create({ type: 'random' as FractionalType, weights: WEIGHTS })
        .catch((error: unknown) => error);

      expect(error).toMatchObject({ cause: { code: '23514' } });
      expect(await db.select().from(fractionals)).toEqual([]);
    });
  });

  describe('findById', () => {
    it('returns the fractional', async () => {
      const fractional = await insertFractional(db, {
        id: 'fractional-1',
        type: FractionalType.Contextual,
        var: 'userId',
        weights: WEIGHTS,
      });
      await insertFractional(db, { id: 'fractional-2' });

      expect(await createFractionalsRepository(db).findById('fractional-1')).toEqual({
        id: 'fractional-1',
        type: FractionalType.Contextual,
        var: 'userId',
        weights: WEIGHTS,
        createdAt: fractional.createdAt,
        updatedAt: fractional.updatedAt,
        deletedAt: null,
      });
    });

    it('returns null when the fractional does not exist', async () => {
      expect(await createFractionalsRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('getById', () => {
    it('returns the fractional', async () => {
      await insertFractional(db, { id: 'fractional-1', weights: WEIGHTS });

      expect(await createFractionalsRepository(db).getById('fractional-1')).toMatchObject({
        id: 'fractional-1',
        weights: WEIGHTS,
      });
    });

    it('throws NotFoundError when the fractional does not exist', async () => {
      const error = await createFractionalsRepository(db)
        .getById('missing')
        .catch((error: unknown) => error);

      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).toMatchObject({ code: ErrorCode.NotFound, status: 404, detail: 'Fractional not found.' });
    });
  });

  describe('list', () => {
    it('returns every column of the active fractionals', async () => {
      const fractional = await insertFractional(db, {
        id: 'fractional-1',
        type: FractionalType.WeightOnly,
        weights: WEIGHTS,
      });

      expect(await createFractionalsRepository(db).list({ pagination: ALL })).toEqual([
        {
          id: 'fractional-1',
          type: FractionalType.WeightOnly,
          var: null,
          weights: WEIGHTS,
          createdAt: fractional.createdAt,
          updatedAt: fractional.updatedAt,
          deletedAt: null,
        },
      ]);
    });

    it('excludes soft-deleted fractionals unless deleted ones are included', async () => {
      await insertFractional(db, { id: 'active' });
      await insertFractional(db, { id: 'deleted', deletedAt: new Date() });
      const repository = createFractionalsRepository(db);

      expect(byId(await repository.list({ pagination: ALL }))).toEqual(['active']);
      expect(byId(await repository.list({ pagination: ALL, filters: {} }))).toEqual(['active']);
      expect(byId(await repository.list({ pagination: ALL, filters: { include: { deleted: true } } }))).toEqual([
        'active',
        'deleted',
      ]);
    });

    it('filters by fractional ids, ignoring an empty id list', async () => {
      await insertFractional(db, { id: 'fractional-1' });
      await insertFractional(db, { id: 'fractional-2' });
      await insertFractional(db, { id: 'fractional-3' });
      await insertFractional(db, { id: 'fractional-4', deletedAt: new Date() });
      const repository = createFractionalsRepository(db);

      const byIds = await repository.list({
        pagination: ALL,
        filters: { fractionalIds: ['fractional-1', 'fractional-3', 'fractional-4', 'missing'] },
      });
      const withEmptyIds = await repository.list({ pagination: ALL, filters: { fractionalIds: [] } });

      expect(byId(byIds)).toEqual(['fractional-1', 'fractional-3']);
      expect(byId(withEmptyIds)).toEqual(['fractional-1', 'fractional-2', 'fractional-3']);
    });

    // The query has no ORDER BY, so only the page sizes and that pages split the rows are asserted.
    it('applies limit and offset', async () => {
      for (let i = 0; i < 5; i++) {
        await insertFractional(db, { id: `fractional-${i}` });
      }
      const repository = createFractionalsRepository(db);

      const first = await repository.list({ pagination: { limit: 2, offset: 0 } });
      const second = await repository.list({ pagination: { limit: 2, offset: 2 } });
      const last = await repository.list({ pagination: { limit: 2, offset: 4 } });

      expect([first.length, second.length, last.length]).toEqual([2, 2, 1]);
      expect(byId([...first, ...second, ...last])).toEqual([
        'fractional-0',
        'fractional-1',
        'fractional-2',
        'fractional-3',
        'fractional-4',
      ]);
    });

    it('returns the rollouts of seedFlagWithRollout', async () => {
      const { development, production } = await seedFlagWithRollout(db);

      const result = await createFractionalsRepository(db).list({
        pagination: ALL,
        filters: { fractionalIds: [development.rollout.id, production.rollout.id] },
      });

      expect(result.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
        [development.rollout, production.rollout].toSorted((a, b) => a.id.localeCompare(b.id)),
      );
      expect(result.map(({ weights }) => weights)).toEqual([
        [
          ['on', 20],
          ['off', 80],
        ],
        [
          ['on', 20],
          ['off', 80],
        ],
      ]);
    });
  });

  describe('updateById', () => {
    it('updates the fractional, bumps updatedAt and leaves others untouched', async () => {
      const updatedAt = new Date(2020, 0, 1);
      await insertFractional(db, {
        id: 'fractional-1',
        type: FractionalType.WeightOnly,
        var: null,
        weights: [['on', 100]],
        updatedAt,
      });
      await insertFractional(db, { id: 'fractional-2', weights: [['other', 100]] });

      const result = await createFractionalsRepository(db).updateById('fractional-1', {
        type: FractionalType.Contextual,
        var: 'userId',
        weights: WEIGHTS,
      });

      expect(result).toMatchObject({
        id: 'fractional-1',
        type: FractionalType.Contextual,
        var: 'userId',
        weights: WEIGHTS,
      });
      expect(result.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
      const rows = await db.select().from(fractionals).orderBy(fractionals.id);
      expect(rows.map(({ id, weights }) => ({ id, weights }))).toEqual([
        { id: 'fractional-1', weights: WEIGHTS },
        { id: 'fractional-2', weights: [['other', 100]] },
      ]);
    });

    it('changes only the given columns', async () => {
      await insertFractional(db, {
        id: 'fractional-1',
        type: FractionalType.Contextual,
        var: 'userId',
        weights: [['on', 100]],
      });

      await createFractionalsRepository(db).updateById('fractional-1', { weights: WEIGHTS });

      const [row] = await db.select().from(fractionals).where(eq(fractionals.id, 'fractional-1'));
      expect(row).toMatchObject({ type: FractionalType.Contextual, var: 'userId', weights: WEIGHTS });
    });

    it('throws NotFoundError when the fractional does not exist', async () => {
      await expect(createFractionalsRepository(db).updateById('missing', { weights: [['on', 100]] })).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe('softDeleteById', () => {
    it('sets deletedAt on the fractional only and returns the updated row', async () => {
      await insertFractional(db, { id: 'fractional-1', weights: WEIGHTS });
      await insertFractional(db, { id: 'fractional-2' });

      const result = await createFractionalsRepository(db).softDeleteById('fractional-1');

      expect(result).toMatchObject({ id: 'fractional-1', weights: WEIGHTS, deletedAt: expect.any(Date) });
      const rows = await db.select().from(fractionals).orderBy(fractionals.id);
      expect(rows.map(({ id, deletedAt }) => ({ id, deleted: deletedAt !== null }))).toEqual([
        { id: 'fractional-1', deleted: true },
        { id: 'fractional-2', deleted: false },
      ]);
    });

    it('returns null when the fractional does not exist', async () => {
      expect(await createFractionalsRepository(db).softDeleteById('missing')).toBeNull();
    });
  });

  describe('hardDeleteById', () => {
    it('removes the row and returns it', async () => {
      const fractional = await insertFractional(db, { id: 'fractional-1', weights: WEIGHTS });
      await insertFractional(db, { id: 'fractional-2' });

      expect(await createFractionalsRepository(db).hardDeleteById('fractional-1')).toEqual(fractional);
      expect(byId(await db.select().from(fractionals))).toEqual(['fractional-2']);
    });

    it('removes a soft-deleted fractional', async () => {
      await insertFractional(db, { id: 'fractional-1', deletedAt: new Date() });

      expect(await createFractionalsRepository(db).hardDeleteById('fractional-1')).toMatchObject({
        id: 'fractional-1',
      });
      expect(await db.select().from(fractionals)).toEqual([]);
    });

    it('returns null when the fractional does not exist', async () => {
      expect(await createFractionalsRepository(db).hardDeleteById('missing')).toBeNull();
    });

    // rules.serve_fractional_id references fractionals with ON DELETE NO ACTION.
    it('rejects deleting a fractional a rule still serves as a foreign key violation, keeping both rows', async () => {
      const fractional = await insertFractional(db, { id: 'fractional-1' });
      const rule = await insertRule(db, { serveFractionalId: fractional.id });

      const error = await createFractionalsRepository(db)
        .hardDeleteById('fractional-1')
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(byId(await db.select().from(fractionals))).toEqual(['fractional-1']);
      const [row] = await db.select().from(rules).where(eq(rules.id, rule.id));
      expect(row.serveFractionalId).toBe('fractional-1');
    });
  });
});
