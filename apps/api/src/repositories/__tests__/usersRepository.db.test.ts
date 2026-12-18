// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import createUsersRepository from 'repositories/usersRepository.js';
import { insertTeam, insertTeamMember, insertUser } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** Inserts users `user-0`, `user-1`, … with `updatedAt` increasing in that order. */
async function insertUsers(total: number) {
  const users = [];
  for (let i = 0; i < total; i++) {
    users.push(await insertUser(db, { id: `user-${i}`, name: `User ${i}`, updatedAt: new Date(2026, 0, 1 + i) }));
  }
  return users;
}

describe('usersRepository', () => {
  describe('list', () => {
    it('returns user columns sorted by updatedAt ascending by default', async () => {
      const [first, second] = await insertUsers(2);

      const result = await createUsersRepository(db).list({ pagination: ALL });

      expect(result).toEqual([
        {
          createdAt: first.createdAt,
          email: first.email,
          id: 'user-0',
          name: 'User 0',
          updatedAt: first.updatedAt,
        },
        {
          createdAt: second.createdAt,
          email: second.email,
          id: 'user-1',
          name: 'User 1',
          updatedAt: second.updatedAt,
        },
      ]);
    });

    it('sorts by the requested field and direction', async () => {
      await insertUsers(3);

      const result = await createUsersRepository(db).list({
        pagination: ALL,
        sort: { field: 'name', direction: ColumnSortingDirection.DESC },
      });

      expect(result.map(({ id }) => id)).toEqual(['user-2', 'user-1', 'user-0']);
    });

    it('returns the requested page', async () => {
      await insertUsers(5);

      const result = await createUsersRepository(db).list({ pagination: { limit: 2, offset: 2 } });

      expect(result.map(({ id }) => id)).toEqual(['user-2', 'user-3']);
    });

    it('filters by user ids', async () => {
      await insertUsers(3);

      const result = await createUsersRepository(db).list({
        pagination: ALL,
        filters: { userIds: ['user-0', 'user-2'] },
      });

      expect(result.map(({ id }) => id)).toEqual(['user-0', 'user-2']);
    });

    it('filters by team membership', async () => {
      const [member, , otherTeamMember] = await insertUsers(3);
      const team = await insertTeam(db);
      await insertTeamMember(db, { teamId: team.id, userId: member.id });
      await insertTeamMember(db, { userId: otherTeamMember.id });

      const result = await createUsersRepository(db).list({ pagination: ALL, filters: { teamIds: [team.id] } });

      expect(result.map(({ id }) => id)).toEqual(['user-0']);
    });
  });

  describe('count', () => {
    it('counts every user without filters', async () => {
      await insertUsers(3);

      expect(await createUsersRepository(db).count()).toBe(3);
    });

    it('counts users with the given ids', async () => {
      await insertUsers(5);

      expect(await createUsersRepository(db).count({ filters: { userIds: ['user-0', 'user-1', 'user-4'] } })).toBe(3);
    });

    it('counts team members', async () => {
      const [first, second, third] = await insertUsers(3);
      const team = await insertTeam(db);
      await insertTeamMember(db, { teamId: team.id, userId: first.id });
      await insertTeamMember(db, { teamId: team.id, userId: second.id });
      await insertTeamMember(db, { userId: third.id });

      expect(await createUsersRepository(db).count({ filters: { teamIds: [team.id] } })).toBe(2);
    });

    it('returns 0 when no user matches', async () => {
      expect(await createUsersRepository(db).count({ filters: { userIds: ['missing'] } })).toBe(0);
    });
  });
});
