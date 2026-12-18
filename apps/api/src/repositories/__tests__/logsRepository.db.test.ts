// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { eq } from 'drizzle-orm';
import { ActionType, EnvironmentKey, SubjectType } from 'shared-types';
import { describe, expect, it } from 'vitest';

import { applications } from 'db/schema/applications.js';
import { logs } from 'db/schema/logs.js';
import createLogsRepository, { type LogInsert, type LogsListFilters } from 'repositories/logsRepository.js';
import { insertApplication, insertEnvironment, insertLog, insertUser } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };
const PG_CHECK_VIOLATION = '23514';

/** The Postgres error code on the error's cause chain, as Drizzle wraps driver errors. */
function pgErrorCode(error: unknown) {
  let current = error;
  while (current instanceof Error) {
    if ('code' in current && typeof current.code === 'string') return current.code;
    current = current.cause;
  }
  return undefined;
}

/** A day in January 2026 at midnight UTC. */
const day = (dayOfMonth: number) => new Date(Date.UTC(2026, 0, dayOfMonth));

/** Inserts logs `<prefix>-0`, `<prefix>-1`, … with `createdAt` on consecutive days in that order. */
async function insertLogs(total: number, overrides: Partial<LogInsert> = {}, prefix = 'log') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(
      await insertLog(db, {
        id: `${prefix}-${i}`,
        subjectKey: `${prefix}-key-${i}`,
        createdAt: day(1 + i),
        ...overrides,
      }),
    );
  }
  return rows;
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

describe('logsRepository', () => {
  describe('create', () => {
    it('inserts the log and returns every column, with JSON data unchanged', async () => {
      const application = await insertApplication(db);
      const environment = await insertEnvironment(db, { applicationId: application.id });
      const oldData = { enabled: false, rollout: { weights: [['on', 10]] }, tags: ['a'], note: null };
      const newData = { enabled: true, rollout: { weights: [['on', 90]] }, tags: [], note: 'ünïcode' };

      const result = await createLogsRepository(db).create({
        action: ActionType.Edit,
        actorId: 'actor-1',
        applicationId: application.id,
        environmentId: environment.id,
        newData,
        oldData,
        subjectId: 'variation-1',
        subjectKey: 'checkout',
        subjectType: SubjectType.Variation,
      });

      expect(result).toEqual({
        action: ActionType.Edit,
        actorId: 'actor-1',
        applicationId: application.id,
        createdAt: expect.any(Date),
        environmentId: environment.id,
        id: expect.any(String),
        newData,
        oldData,
        subjectId: 'variation-1',
        subjectKey: 'checkout',
        subjectType: SubjectType.Variation,
      });
      expect(await db.select().from(logs)).toEqual([result]);
    });

    it('stores null application, environment and data when they are not given', async () => {
      const result = await createLogsRepository(db).create({
        action: ActionType.Create,
        actorId: 'actor-1',
        subjectId: 'team-1',
        subjectKey: 'payments',
        subjectType: SubjectType.Team,
      });

      expect(result).toMatchObject({ applicationId: null, environmentId: null, newData: null, oldData: null });
    });

    it('rejects an unknown subject type with a check violation, inserting nothing', async () => {
      const error = await createLogsRepository(db)
        .create({
          action: ActionType.Create,
          actorId: 'actor-1',
          subjectId: 'subject-1',
          subjectKey: 'checkout',
          subjectType: 'unknown' as SubjectType,
        })
        .catch((error: unknown) => error);

      expect(pgErrorCode(error)).toBe(PG_CHECK_VIOLATION);
      expect(await db.select().from(logs)).toEqual([]);
    });

    it('rejects an unknown action with a check violation, inserting nothing', async () => {
      const error = await createLogsRepository(db)
        .create({
          action: 'unknown' as ActionType,
          actorId: 'actor-1',
          subjectId: 'subject-1',
          subjectKey: 'checkout',
          subjectType: SubjectType.FeatureFlag,
        })
        .catch((error: unknown) => error);

      expect(pgErrorCode(error)).toBe(PG_CHECK_VIOLATION);
      expect(await db.select().from(logs)).toEqual([]);
    });

    it('rejects a missing application or environment as a foreign key violation', async () => {
      const repository = createLogsRepository(db);
      const payload = {
        action: ActionType.Create,
        actorId: 'actor-1',
        subjectId: 'subject-1',
        subjectKey: 'checkout',
        subjectType: SubjectType.FeatureFlag,
      };

      const missingApplication = await repository
        .create({ ...payload, applicationId: 'missing' })
        .catch((error: unknown) => error);
      const missingEnvironment = await repository
        .create({ ...payload, environmentId: 'missing' })
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(missingApplication)).toBe(true);
      expect(isForeignKeyViolation(missingEnvironment)).toBe(true);
      expect(await db.select().from(logs)).toEqual([]);
    });

    it('keeps the application from being deleted while logs reference it', async () => {
      const application = await insertApplication(db);
      await insertLog(db, { id: 'log-1', applicationId: application.id });

      const error = await db
        .delete(applications)
        .where(eq(applications.id, application.id))
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await db.select({ id: applications.id }).from(applications)).toEqual([{ id: application.id }]);
      expect(ids(await db.select().from(logs))).toEqual(['log-1']);
    });
  });

  describe('createMany', () => {
    it('inserts every log and returns the rows', async () => {
      const application = await insertApplication(db);
      const entries = [
        {
          action: ActionType.Create,
          actorId: 'actor-1',
          applicationId: application.id,
          newData: { key: 'checkout' },
          subjectId: 'flag-1',
          subjectKey: 'checkout',
          subjectType: SubjectType.FeatureFlag,
        },
        {
          action: ActionType.Delete,
          actorId: 'actor-2',
          applicationId: application.id,
          oldData: { key: 'beta-users' },
          subjectId: 'segment-1',
          subjectKey: 'beta-users',
          subjectType: SubjectType.Segment,
        },
      ];

      const result = await createLogsRepository(db).createMany(entries);

      expect(result).toEqual([
        expect.objectContaining({ ...entries[0], oldData: null, environmentId: null }),
        expect.objectContaining({ ...entries[1], newData: null, environmentId: null }),
      ]);
      expect(await db.select().from(logs).orderBy(logs.subjectId)).toEqual(
        result.toSorted((a, b) => a.subjectId.localeCompare(b.subjectId)),
      );
    });

    it('returns an empty list for no entries and writes nothing', async () => {
      expect(await createLogsRepository(db).createMany([])).toEqual([]);
      expect(await db.select().from(logs)).toEqual([]);
    });

    it('rejects the whole batch when one entry fails the check constraint', async () => {
      const valid = {
        action: ActionType.Create,
        actorId: 'actor-1',
        subjectId: 'flag-1',
        subjectKey: 'checkout',
        subjectType: SubjectType.FeatureFlag,
      };

      const error = await createLogsRepository(db)
        .createMany([valid, { ...valid, subjectType: 'unknown' as SubjectType }])
        .catch((error: unknown) => error);

      expect(pgErrorCode(error)).toBe(PG_CHECK_VIOLATION);
      expect(await db.select().from(logs)).toEqual([]);
    });

    it('rejects a missing application as a foreign key violation', async () => {
      const error = await createLogsRepository(db)
        .createMany([
          {
            action: ActionType.Create,
            actorId: 'actor-1',
            applicationId: 'missing',
            subjectId: 'flag-1',
            subjectKey: 'checkout',
            subjectType: SubjectType.FeatureFlag,
          },
        ])
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await db.select().from(logs)).toEqual([]);
    });
  });

  describe('list', () => {
    it('returns log columns with application name, environment key and actor email, oldest first by default', async () => {
      const application = await insertApplication(db, { name: 'checkout-app' });
      const environment = await insertEnvironment(db, {
        applicationId: application.id,
        key: EnvironmentKey.Production,
      });
      const actor = await insertUser(db, { id: 'user-1', email: 'ada@example.com' });
      await insertLog(db, {
        id: 'newer',
        action: ActionType.Create,
        actorId: 'unknown-actor',
        subjectId: 'team-1',
        subjectKey: 'payments',
        subjectType: SubjectType.Team,
        createdAt: day(2),
      });
      await insertLog(db, {
        id: 'older',
        action: ActionType.Enable,
        actorId: actor.id,
        applicationId: application.id,
        environmentId: environment.id,
        newData: { enabled: true },
        oldData: { enabled: false },
        subjectId: 'flag-env-1',
        subjectKey: 'checkout',
        subjectType: SubjectType.FeatureFlagEnvironment,
        createdAt: day(1),
      });

      const result = await createLogsRepository(db).list({ pagination: ALL });

      expect(result).toEqual([
        {
          action: ActionType.Enable,
          actorEmail: 'ada@example.com',
          actorId: 'user-1',
          applicationId: application.id,
          applicationName: 'checkout-app',
          createdAt: day(1),
          environmentId: environment.id,
          environmentKey: EnvironmentKey.Production,
          id: 'older',
          newData: { enabled: true },
          oldData: { enabled: false },
          subjectId: 'flag-env-1',
          subjectKey: 'checkout',
          subjectType: SubjectType.FeatureFlagEnvironment,
        },
        {
          action: ActionType.Create,
          actorEmail: null,
          actorId: 'unknown-actor',
          applicationId: null,
          applicationName: null,
          createdAt: day(2),
          environmentId: null,
          environmentKey: null,
          id: 'newer',
          newData: null,
          oldData: null,
          subjectId: 'team-1',
          subjectKey: 'payments',
          subjectType: SubjectType.Team,
        },
      ]);
    });

    it('sorts by the requested field and direction', async () => {
      await insertLog(db, { id: 'day-1', subjectKey: 'c', createdAt: day(1) });
      await insertLog(db, { id: 'day-2', subjectKey: 'a', createdAt: day(2) });
      await insertLog(db, { id: 'day-3', subjectKey: 'b', createdAt: day(3) });
      const repository = createLogsRepository(db);

      const byCreatedAtDesc = await repository.list({
        pagination: ALL,
        sort: { field: 'createdAt', direction: ColumnSortingDirection.DESC },
      });
      const bySubjectKeyAsc = await repository.list({
        pagination: ALL,
        sort: { field: 'subjectKey', direction: ColumnSortingDirection.ASC },
      });

      expect(ids(byCreatedAtDesc)).toEqual(['day-3', 'day-2', 'day-1']);
      expect(ids(bySubjectKeyAsc)).toEqual(['day-2', 'day-3', 'day-1']);
    });

    it('returns the requested page, and count agrees with the unpaged total', async () => {
      const application = await insertApplication(db);
      await insertLogs(5, { applicationId: application.id });
      await insertLogs(2, {}, 'other');
      const repository = createLogsRepository(db);
      const filters = { and: { applicationIds: [application.id] } };

      const firstPage = await repository.list({ filters, pagination: { limit: 2, offset: 0 } });
      const secondPage = await repository.list({ filters, pagination: { limit: 2, offset: 2 } });
      const lastPage = await repository.list({ filters, pagination: { limit: 2, offset: 4 } });
      const all = await repository.list({ filters, pagination: ALL });

      expect(ids(firstPage)).toEqual(['log-0', 'log-1']);
      expect(ids(secondPage)).toEqual(['log-2', 'log-3']);
      expect(ids(lastPage)).toEqual(['log-4']);
      expect(await repository.count(filters)).toBe(all.length);
      expect(all).toHaveLength(5);
    });

    it('scopes by application and environment', async () => {
      const application = await insertApplication(db);
      const otherApplication = await insertApplication(db);
      const environment = await insertEnvironment(db, { applicationId: application.id });
      await insertLog(db, { id: 'app-log', applicationId: application.id, createdAt: day(1) });
      await insertLog(db, {
        id: 'env-log',
        applicationId: application.id,
        environmentId: environment.id,
        createdAt: day(2),
      });
      await insertLog(db, { id: 'other-log', applicationId: otherApplication.id, createdAt: day(3) });
      await insertLog(db, { id: 'no-app-log', createdAt: day(4) });
      const repository = createLogsRepository(db);

      const byApplication = await repository.list({
        pagination: ALL,
        filters: { and: { applicationIds: [application.id] } },
      });
      const byApplications = await repository.list({
        pagination: ALL,
        filters: { and: { applicationIds: [application.id, otherApplication.id] } },
      });
      const byEnvironment = await repository.list({
        pagination: ALL,
        filters: { and: { environmentIds: [environment.id] } },
      });

      expect(ids(byApplication)).toEqual(['app-log', 'env-log']);
      expect(ids(byApplications)).toEqual(['app-log', 'env-log', 'other-log']);
      expect(ids(byEnvironment)).toEqual(['env-log']);
    });

    it('filters by subject id, key and type, and by action', async () => {
      await insertLog(db, {
        id: 'flag-create',
        action: ActionType.Create,
        subjectId: 'flag-1',
        subjectKey: 'checkout',
        subjectType: SubjectType.FeatureFlag,
        createdAt: day(1),
      });
      await insertLog(db, {
        id: 'flag-archive',
        action: ActionType.Archive,
        subjectId: 'flag-1',
        subjectKey: 'checkout',
        subjectType: SubjectType.FeatureFlag,
        createdAt: day(2),
      });
      await insertLog(db, {
        id: 'segment-edit',
        action: ActionType.Edit,
        subjectId: 'segment-1',
        subjectKey: 'beta-users',
        subjectType: SubjectType.Segment,
        createdAt: day(3),
      });
      const repository = createLogsRepository(db);
      const list = async (and: LogsListFilters['and']) =>
        ids(await repository.list({ pagination: ALL, filters: { and } }));

      expect(await list({ subjectIds: ['segment-1'] })).toEqual(['segment-edit']);
      expect(await list({ subjectKeys: ['checkout'] })).toEqual(['flag-create', 'flag-archive']);
      expect(await list({ subjectTypes: [SubjectType.Segment, SubjectType.Team] })).toEqual(['segment-edit']);
      expect(await list({ actionTypes: [ActionType.Archive, ActionType.Edit] })).toEqual([
        'flag-archive',
        'segment-edit',
      ]);
      expect(await list({ subjectIds: ['flag-1'], actionTypes: [ActionType.Create] })).toEqual(['flag-create']);
    });

    it('filters by an inclusive date range', async () => {
      await insertLogs(5);
      const repository = createLogsRepository(db);
      const list = async (and: LogsListFilters['and']) =>
        ids(await repository.list({ pagination: ALL, filters: { and } }));

      expect(await list({ actionStartDate: day(2).toISOString(), actionEndDate: day(4).toISOString() })).toEqual([
        'log-1',
        'log-2',
        'log-3',
      ]);
      expect(await list({ actionStartDate: day(5).toISOString() })).toEqual(['log-4']);
      expect(await list({ actionEndDate: day(1).toISOString() })).toEqual(['log-0']);
    });

    it('searches subject keys case-insensitively by substring', async () => {
      await insertLog(db, { id: 'checkout', subjectKey: 'new-checkout-flow', createdAt: day(1) });
      await insertLog(db, { id: 'search', subjectKey: 'search', createdAt: day(2) });

      const result = await createLogsRepository(db).list({ pagination: ALL, filters: { and: { search: 'CHECKOUT' } } });

      expect(ids(result)).toEqual(['checkout']);
    });

    it('matches any or-group, combined with the and-filters', async () => {
      const application = await insertApplication(db);
      await insertLog(db, {
        id: 'app-flag',
        applicationId: application.id,
        subjectType: SubjectType.FeatureFlag,
        createdAt: day(1),
      });
      await insertLog(db, {
        id: 'team',
        subjectId: 'team-1',
        subjectType: SubjectType.Team,
        action: ActionType.Edit,
        createdAt: day(2),
      });
      await insertLog(db, {
        id: 'other-team',
        subjectId: 'team-2',
        subjectType: SubjectType.Team,
        action: ActionType.Edit,
        createdAt: day(3),
      });
      await insertLog(db, { id: 'unscoped', createdAt: day(4) });
      const repository = createLogsRepository(db);
      const scope = [
        { applicationIds: [application.id] },
        { subjectTypes: [SubjectType.Team], subjectIds: ['team-1'] },
      ];

      const scoped = await repository.list({ pagination: ALL, filters: { or: scope } });
      const scopedEdits = await repository.list({
        pagination: ALL,
        filters: { and: { actionTypes: [ActionType.Edit] }, or: scope },
      });

      expect(ids(scoped)).toEqual(['app-flag', 'team']);
      expect(ids(scopedEdits)).toEqual(['team']);
    });

    it('returns an empty list when no log matches', async () => {
      await insertLogs(2);

      expect(
        await createLogsRepository(db).list({ pagination: ALL, filters: { and: { subjectIds: ['missing'] } } }),
      ).toEqual([]);
    });
  });

  describe('count', () => {
    it('counts every log without filters', async () => {
      await insertLogs(3);

      expect(await createLogsRepository(db).count()).toBe(3);
    });

    it('agrees with list for the same filters', async () => {
      const application = await insertApplication(db);
      await insertLogs(4, { applicationId: application.id, action: ActionType.Edit });
      await insertLogs(3, { subjectId: 'team-1', subjectType: SubjectType.Team }, 'team');
      await insertLogs(2, {}, 'unscoped');
      const repository = createLogsRepository(db);
      const filterSets: LogsListFilters[] = [
        { and: { applicationIds: [application.id] } },
        { and: { actionTypes: [ActionType.Edit], actionStartDate: day(2).toISOString() } },
        { or: [{ applicationIds: [application.id] }, { subjectTypes: [SubjectType.Team], subjectIds: ['team-1'] }] },
        { and: { search: 'TEAM-KEY' } },
      ];

      for (const filters of filterSets) {
        const listed = await repository.list({ filters, pagination: ALL });
        expect(await repository.count(filters)).toBe(listed.length);
      }
      expect(await repository.count(filterSets[2])).toBe(7);
    });

    it('returns 0 when no log matches', async () => {
      expect(await createLogsRepository(db).count({ and: { subjectIds: ['missing'] } })).toBe(0);
    });
  });

  describe('countDistinct', () => {
    it('counts distinct values of the column among matching logs', async () => {
      const application = await insertApplication(db);
      await insertLog(db, { applicationId: application.id, actorId: 'actor-1', subjectId: 'flag-1' });
      await insertLog(db, { applicationId: application.id, actorId: 'actor-1', subjectId: 'flag-2' });
      await insertLog(db, { applicationId: application.id, actorId: 'actor-2', subjectId: 'flag-2' });
      await insertLog(db, { actorId: 'actor-3', subjectId: 'flag-3' });
      const repository = createLogsRepository(db);
      const filters = { and: { applicationIds: [application.id] } };

      expect(await repository.countDistinct(logs.actorId)).toBe(3);
      expect(await repository.countDistinct(logs.actorId, filters)).toBe(2);
      expect(await repository.countDistinct(logs.subjectId, filters)).toBe(2);
      expect(await repository.count(filters)).toBe(3);
    });

    it('agrees with the distinct values in list for the same filters', async () => {
      await insertLogs(3, { actorId: 'actor-1', action: ActionType.Edit });
      await insertLogs(2, { actorId: 'actor-2', action: ActionType.Edit }, 'second');
      await insertLogs(2, { actorId: 'actor-3', action: ActionType.Create }, 'third');
      const repository = createLogsRepository(db);
      const filters = { and: { actionTypes: [ActionType.Edit] } };

      const listed = await repository.list({ filters, pagination: ALL });

      expect(await repository.countDistinct(logs.actorId, filters)).toBe(new Set(listed.map((l) => l.actorId)).size);
      expect(new Set(listed.map((l) => l.actorId))).toEqual(new Set(['actor-1', 'actor-2']));
    });

    it('does not count null values', async () => {
      const application = await insertApplication(db);
      await insertLog(db, { applicationId: application.id });
      await insertLog(db, { applicationId: null });

      expect(await createLogsRepository(db).countDistinct(logs.applicationId)).toBe(1);
    });

    it('returns 0 when no log matches', async () => {
      expect(await createLogsRepository(db).countDistinct(logs.actorId)).toBe(0);
    });
  });
});
