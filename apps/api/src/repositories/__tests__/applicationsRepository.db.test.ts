// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { FieldErrorCode } from 'shared-types';

import createApplicationsRepository from 'repositories/applicationsRepository.js';
import { applications } from 'db/schema/applications.js';
import {
  insertApplication,
  insertContext,
  insertEnvironment,
  insertFeatureFlag,
  insertLog,
  insertSegment,
  insertTeam,
} from 'test/db/factories.js';
import { seedFlagWithRollout } from 'test/db/scenarios.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { ConflictError, NotFoundError } from '../../errors/AppError.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** Inserts applications `<prefix>-0`, `<prefix>-1`, … owned by the team. */
async function insertApplications(teamId: string, total: number, prefix = 'app') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(await insertApplication(db, { id: `${prefix}-${i}`, teamId, name: `${prefix}-name-${i}` }));
  }
  return rows;
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).toSorted();

describe('applicationsRepository', () => {
  describe('findOwningTeamId', () => {
    it('returns the id of the team that owns the application', async () => {
      const team = await insertTeam(db, { id: 'team-1' });
      await insertApplication(db, { id: 'app-1', teamId: team.id });

      expect(await createApplicationsRepository(db).findOwningTeamId('app-1')).toBe('team-1');
    });

    it('returns null when the application does not exist', async () => {
      await insertApplication(db);

      expect(await createApplicationsRepository(db).findOwningTeamId('missing')).toBeNull();
    });
  });

  describe('findById', () => {
    it('returns the application columns with the team name', async () => {
      const team = await insertTeam(db, { name: 'payments' });
      const application = await insertApplication(db, {
        id: 'app-1',
        teamId: team.id,
        name: 'checkout',
        description: 'Checkout app',
        createdAt: new Date(2026, 0, 1),
        updatedAt: new Date(2026, 0, 2),
      });

      expect(await createApplicationsRepository(db).findById('app-1')).toEqual({
        createdAt: application.createdAt,
        deletedAt: null,
        description: 'Checkout app',
        id: 'app-1',
        name: 'checkout',
        teamId: team.id,
        teamName: 'payments',
        updatedAt: application.updatedAt,
      });
    });

    it('returns null when the application does not exist', async () => {
      await insertApplication(db);

      expect(await createApplicationsRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('findByName', () => {
    it('returns the application with the name and its team name', async () => {
      const team = await insertTeam(db, { name: 'payments' });
      await insertApplication(db, { name: 'other' });
      await insertApplication(db, { id: 'app-1', teamId: team.id, name: 'checkout' });

      expect(await createApplicationsRepository(db).findByName('checkout')).toMatchObject({
        id: 'app-1',
        name: 'checkout',
        teamId: team.id,
        teamName: 'payments',
      });
    });

    it('returns null when no application has the name', async () => {
      await insertApplication(db, { name: 'other' });

      expect(await createApplicationsRepository(db).findByName('checkout')).toBeNull();
    });
  });

  describe('getById', () => {
    it('returns the application', async () => {
      await insertApplication(db, { id: 'app-1', name: 'checkout' });

      expect(await createApplicationsRepository(db).getById('app-1')).toMatchObject({ id: 'app-1', name: 'checkout' });
    });

    it('throws NotFoundError when the application does not exist', async () => {
      await expect(createApplicationsRepository(db).getById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getByName', () => {
    it('returns the application with its team name', async () => {
      const team = await insertTeam(db, { name: 'payments' });
      await insertApplication(db, { id: 'app-1', teamId: team.id, name: 'checkout' });

      expect(await createApplicationsRepository(db).getByName('checkout')).toMatchObject({
        id: 'app-1',
        name: 'checkout',
        teamName: 'payments',
      });
    });

    it('throws NotFoundError when no application has the name', async () => {
      await insertApplication(db, { name: 'other' });

      await expect(createApplicationsRepository(db).getByName('checkout')).rejects.toThrow(NotFoundError);
    });
  });

  describe('list', () => {
    it('returns application columns with the team name', async () => {
      const team = await insertTeam(db, { name: 'payments' });
      const application = await insertApplication(db, {
        id: 'app-1',
        teamId: team.id,
        name: 'checkout',
        description: 'Checkout app',
      });

      expect(await createApplicationsRepository(db).list({ pagination: ALL })).toEqual([
        {
          createdAt: application.createdAt,
          deletedAt: null,
          description: 'Checkout app',
          id: 'app-1',
          name: 'checkout',
          teamId: team.id,
          teamName: 'payments',
          updatedAt: application.updatedAt,
        },
      ]);
    });

    it('excludes soft-deleted applications unless deleted ones are included', async () => {
      await insertApplication(db, { id: 'active' });
      await insertApplication(db, { id: 'deleted', deletedAt: new Date() });
      const repository = createApplicationsRepository(db);

      expect(ids(await repository.list({ pagination: ALL }))).toEqual(['active']);
      expect(ids(await repository.list({ pagination: ALL, filters: {} }))).toEqual(['active']);
      expect(ids(await repository.list({ pagination: ALL, filters: { include: { deleted: true } } }))).toEqual([
        'active',
        'deleted',
      ]);
    });

    it('filters by team, names and case-insensitive name search', async () => {
      const team = await insertTeam(db);
      const otherTeam = await insertTeam(db);
      await insertApplications(team.id, 3);
      await insertApplications(otherTeam.id, 2, 'other');
      const repository = createApplicationsRepository(db);

      const byTeam = await repository.list({ pagination: ALL, filters: { teamIds: [otherTeam.id] } });
      const byNames = await repository.list({ pagination: ALL, filters: { names: ['app-name-0', 'other-name-1'] } });
      const bySearch = await repository.list({ pagination: ALL, filters: { search: 'NAME-2' } });
      const combined = await repository.list({
        pagination: ALL,
        filters: { teamIds: [team.id], names: ['app-name-1', 'other-name-1'] },
      });

      expect(ids(byTeam)).toEqual(['other-0', 'other-1']);
      expect(ids(byNames)).toEqual(['app-0', 'other-1']);
      expect(ids(bySearch)).toEqual(['app-2']);
      expect(ids(combined)).toEqual(['app-1']);
    });

    it('returns pages of the requested size within the filters, and count matches the unpaged total', async () => {
      const team = await insertTeam(db);
      const otherTeam = await insertTeam(db);
      const teamApplications = await insertApplications(team.id, 5);
      await insertApplications(otherTeam.id, 2, 'other');
      const repository = createApplicationsRepository(db);
      const filters = { teamIds: [team.id] };

      const pages = [
        await repository.list({ filters, pagination: { limit: 2, offset: 0 } }),
        await repository.list({ filters, pagination: { limit: 2, offset: 2 } }),
        await repository.list({ filters, pagination: { limit: 2, offset: 4 } }),
      ];

      // list has no ORDER BY, so only page sizes and membership are defined.
      expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
      for (const page of pages) {
        expect(ids(teamApplications)).toEqual(expect.arrayContaining(ids(page)));
      }
      expect(await repository.count(filters)).toBe(5);
    });
  });

  describe('count', () => {
    it('counts active applications without filters', async () => {
      const team = await insertTeam(db);
      await insertApplications(team.id, 3);
      await insertApplication(db, { teamId: team.id, deletedAt: new Date() });

      expect(await createApplicationsRepository(db).count()).toBe(3);
    });

    it('applies the same filters as list', async () => {
      const team = await insertTeam(db);
      const otherTeam = await insertTeam(db);
      await insertApplications(team.id, 3);
      await insertApplications(otherTeam.id, 2, 'other');
      await insertApplication(db, { teamId: team.id, name: 'app-name-deleted', deletedAt: new Date() });
      const repository = createApplicationsRepository(db);

      expect(await repository.count({ teamIds: [team.id] })).toBe(3);
      expect(await repository.count({ teamIds: [team.id], include: { deleted: true } })).toBe(4);
      expect(await repository.count({ names: ['app-name-0', 'other-name-1'] })).toBe(2);
      expect(await repository.count({ search: 'OTHER' })).toBe(2);
    });

    it('returns 0 when no application matches', async () => {
      await insertApplication(db);

      expect(await createApplicationsRepository(db).count({ names: ['missing'] })).toBe(0);
    });
  });

  describe('create', () => {
    it('inserts the application and returns the row', async () => {
      const team = await insertTeam(db);

      const result = await createApplicationsRepository(db).create({
        name: 'checkout',
        description: 'Checkout app',
        teamId: team.id,
      });

      expect(result).toEqual({
        createdAt: expect.any(Date),
        deletedAt: null,
        description: 'Checkout app',
        id: expect.any(String),
        name: 'checkout',
        teamId: team.id,
        updatedAt: expect.any(Date),
      });
      expect(await db.select().from(applications)).toEqual([result]);
    });

    it('throws a ConflictError wrapping the unique violation on a duplicate name', async () => {
      await insertApplication(db, { id: 'existing', name: 'checkout' });
      const team = await insertTeam(db);

      const error = await createApplicationsRepository(db)
        .create({ name: 'checkout', teamId: team.id })
        .catch((error: unknown) => error);

      expect(error).toBeInstanceOf(ConflictError);
      expect(error).toMatchObject({ status: 409, errors: [{ field: 'name', code: FieldErrorCode.Duplicate }] });
      expect(isUniqueViolation(error)).toBe(true);
      expect(ids(await db.select().from(applications))).toEqual(['existing']);
    });

    it('rejects a missing team as a foreign key violation', async () => {
      const error = await createApplicationsRepository(db)
        .create({ name: 'checkout', teamId: 'missing' })
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await db.select().from(applications)).toEqual([]);
    });
  });

  describe('updateById', () => {
    it('updates the application and returns the updated row', async () => {
      const updatedAt = new Date(2020, 0, 1);
      await insertApplication(db, { id: 'app-1', name: 'checkout', description: 'Old', updatedAt });
      await insertApplication(db, { id: 'app-2', description: 'Untouched' });

      const result = await createApplicationsRepository(db).updateById('app-1', { description: 'New' });

      expect(result).toMatchObject({ id: 'app-1', name: 'checkout', description: 'New' });
      expect(result?.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
      const rows = await db.select().from(applications).orderBy(applications.id);
      expect(rows.map(({ id, description }) => ({ id, description }))).toEqual([
        { id: 'app-1', description: 'New' },
        { id: 'app-2', description: 'Untouched' },
      ]);
    });

    it('returns null when the application does not exist', async () => {
      expect(await createApplicationsRepository(db).updateById('missing', { description: 'New' })).toBeNull();
    });

    it('rejects a rename to an existing name as a unique violation', async () => {
      await insertApplication(db, { id: 'app-1', name: 'checkout' });
      await insertApplication(db, { id: 'app-2', name: 'billing' });

      const error = await createApplicationsRepository(db)
        .updateById('app-2', { name: 'checkout' })
        .catch((error: unknown) => error);

      expect(isUniqueViolation(error)).toBe(true);
      const [row] = await db.select().from(applications).where(eq(applications.id, 'app-2'));
      expect(row.name).toBe('billing');
    });

    it('rejects a move to a missing team as a foreign key violation', async () => {
      await insertApplication(db, { id: 'app-1' });

      const error = await createApplicationsRepository(db)
        .updateById('app-1', { teamId: 'missing' })
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
    });
  });

  describe('softDeleteById', () => {
    it('sets deletedAt on the application and returns the updated row', async () => {
      await insertApplication(db, { id: 'app-1' });
      await insertApplication(db, { id: 'app-2' });

      const result = await createApplicationsRepository(db).softDeleteById('app-1');

      expect(result).toMatchObject({ id: 'app-1', deletedAt: expect.any(Date) });
      const rows = await db.select().from(applications).orderBy(applications.id);
      expect(rows.map(({ id, deletedAt }) => ({ id, deleted: deletedAt !== null }))).toEqual([
        { id: 'app-1', deleted: true },
        { id: 'app-2', deleted: false },
      ]);
    });

    it('throws NotFoundError when the application does not exist', async () => {
      await expect(createApplicationsRepository(db).softDeleteById('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('hardDeleteById', () => {
    it('deletes an application without dependents and returns the row', async () => {
      const application = await insertApplication(db, { id: 'app-1' });
      await insertApplication(db, { id: 'app-2' });

      expect(await createApplicationsRepository(db).hardDeleteById('app-1')).toEqual(application);
      expect(ids(await db.select().from(applications))).toEqual(['app-2']);
    });

    it('throws NotFoundError when the application does not exist', async () => {
      await expect(createApplicationsRepository(db).hardDeleteById('missing')).rejects.toThrow(NotFoundError);
    });

    // Every FK to applications is ON DELETE no action, so each kind of dependent alone blocks the delete.
    it.each([
      ['an environment', (applicationId: string) => insertEnvironment(db, { applicationId })],
      ['a feature flag', (applicationId: string) => insertFeatureFlag(db, { applicationId })],
      ['a segment', (applicationId: string) => insertSegment(db, { applicationId })],
      ['a context', (applicationId: string) => insertContext(db, { applicationId })],
      ['a log', (applicationId: string) => insertLog(db, { applicationId })],
    ])('rejects an application with %s as a foreign key violation, keeping the row', async (_, insertDependent) => {
      await insertApplication(db, { id: 'app-1' });
      await insertDependent('app-1');

      const error = await createApplicationsRepository(db)
        .hardDeleteById('app-1')
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(ids(await db.select().from(applications))).toEqual(['app-1']);
    });

    it('rejects an application with a full flag graph as a foreign key violation', async () => {
      const { flag } = await seedFlagWithRollout(db);

      const error = await createApplicationsRepository(db)
        .hardDeleteById(flag.applicationId)
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(ids(await db.select().from(applications))).toEqual([flag.applicationId]);
    });
  });
});
