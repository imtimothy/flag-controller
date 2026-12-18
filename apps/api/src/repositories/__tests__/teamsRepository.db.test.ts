// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import createTeamsRepository from 'repositories/teamsRepository.js';
import { applications } from 'db/schema/applications.js';
import { teamMembers, teams, users } from 'db/schema/auth.js';
import { insertApplication, insertOrganization, insertTeam, insertTeamMember, insertUser } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation } from 'utils/pgErrors.js';
import { PAGINATION_NO_LIMIT } from '../../constants/pagination.js';
import { NotFoundError } from '../../errors/AppError.js';
import { ColumnSortingDirection } from '../../types/common.js';

const ALL = { limit: PAGINATION_NO_LIMIT };

/** Inserts teams `<prefix>-0`, `<prefix>-1`, … in the organization, with names and `updatedAt` increasing in that order. */
async function insertTeams(organizationId: string, total: number, prefix = 'team') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(
      await insertTeam(db, {
        id: `${prefix}-${i}`,
        organizationId,
        name: `${prefix}-name-${i}`,
        createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
        updatedAt: new Date(Date.UTC(2026, 0, 1 + i)),
      }),
    );
  }
  return rows;
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);
const membershipsOf = (teamId: string) => db.select().from(teamMembers).where(eq(teamMembers.teamId, teamId));

describe('teamsRepository', () => {
  describe('getAccessScope', () => {
    it('returns the ids of the teams the user belongs to and no others', async () => {
      const user = await insertUser(db, { id: 'user-1' });
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 3);
      await insertTeamMember(db, { teamId: 'team-0', userId: user.id });
      await insertTeamMember(db, { teamId: 'team-2', userId: user.id });
      await insertTeamMember(db, { teamId: 'team-1' });

      const result = await createTeamsRepository(db).getAccessScope('user-1');

      expect(result.teamIds.toSorted()).toEqual(['team-0', 'team-2']);
    });

    it('lists a team once when the user has two membership rows in it', async () => {
      const user = await insertUser(db, { id: 'user-1' });
      await insertTeam(db, { id: 'team-1' });
      await insertTeamMember(db, { teamId: 'team-1', userId: user.id });
      // Possible only while team_members has no unique (team_id, user_id); drop this case when it does.
      await insertTeamMember(db, { teamId: 'team-1', userId: user.id });

      expect(await createTeamsRepository(db).getAccessScope('user-1')).toEqual({ teamIds: ['team-1'] });
    });

    it('returns an empty scope for a user in no team', async () => {
      await insertUser(db, { id: 'user-1' });
      await insertTeamMember(db);

      expect(await createTeamsRepository(db).getAccessScope('user-1')).toEqual({ teamIds: [] });
    });
  });

  describe('list', () => {
    it('returns id, name and organization sorted by updatedAt ascending by default', async () => {
      const organization = await insertOrganization(db, { id: 'org-1' });
      // id, name and createdAt order run against updatedAt order
      await insertTeam(db, {
        id: 'team-a',
        organizationId: organization.id,
        name: 'A',
        createdAt: new Date(Date.UTC(2026, 0, 1)),
        updatedAt: new Date(Date.UTC(2026, 0, 2)),
      });
      await insertTeam(db, {
        id: 'team-b',
        organizationId: organization.id,
        name: 'B',
        createdAt: new Date(Date.UTC(2026, 0, 2)),
        updatedAt: new Date(Date.UTC(2026, 0, 1)),
      });

      expect(await createTeamsRepository(db).list({ pagination: ALL })).toEqual([
        { id: 'team-b', name: 'B', organizationId: 'org-1' },
        { id: 'team-a', name: 'A', organizationId: 'org-1' },
      ]);
    });

    it('sorts by the requested field and direction', async () => {
      const organization = await insertOrganization(db);
      for (const [i, name] of ['b', 'c', 'a'].entries()) {
        await insertTeam(db, {
          id: `team-${i}`,
          organizationId: organization.id,
          name,
          updatedAt: new Date(Date.UTC(2026, 0, 1 + i)),
        });
      }

      const result = await createTeamsRepository(db).list({
        pagination: ALL,
        sort: { field: 'name', direction: ColumnSortingDirection.DESC },
      });

      expect(ids(result)).toEqual(['team-1', 'team-0', 'team-2']);
    });

    it('returns the requested page, and count matches the unpaged total', async () => {
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 5);
      const repository = createTeamsRepository(db);

      expect(ids(await repository.list({ pagination: { limit: 2, offset: 0 } }))).toEqual(['team-0', 'team-1']);
      expect(ids(await repository.list({ pagination: { limit: 2, offset: 2 } }))).toEqual(['team-2', 'team-3']);
      expect(ids(await repository.list({ pagination: { limit: 2, offset: 4 } }))).toEqual(['team-4']);
      expect(await repository.count()).toBe(5);
    });

    it('excludes soft-deleted teams unless deleted ones are included', async () => {
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 2);
      await db.update(teams).set({ deletedAt: new Date() }).where(eq(teams.id, 'team-1'));
      const repository = createTeamsRepository(db);

      expect(ids(await repository.list({ pagination: ALL }))).toEqual(['team-0']);
      expect(ids(await repository.list({ pagination: ALL, filters: { include: { deleted: true } } }))).toEqual([
        'team-0',
        'team-1',
      ]);
    });

    // The `applicationIds` filter matches team ids (teams.id), which is what applicationsService passes in it.
    it('filters by team ids through applicationIds', async () => {
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 3);

      const result = await createTeamsRepository(db).list({
        pagination: ALL,
        filters: { applicationIds: ['team-0', 'team-2'] },
      });

      expect(ids(result)).toEqual(['team-0', 'team-2']);
    });

    it('filters by organization', async () => {
      const organization = await insertOrganization(db);
      const otherOrganization = await insertOrganization(db);
      await insertTeams(organization.id, 2);
      await insertTeams(otherOrganization.id, 2, 'other');

      const result = await createTeamsRepository(db).list({
        pagination: ALL,
        filters: { organizationId: otherOrganization.id },
      });

      expect(ids(result)).toEqual(['other-0', 'other-1']);
    });

    it('filters by member user', async () => {
      const user = await insertUser(db);
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 3);
      await insertTeamMember(db, { teamId: 'team-0', userId: user.id });
      await insertTeamMember(db, { teamId: 'team-2', userId: user.id });
      await insertTeamMember(db, { teamId: 'team-1' });

      const result = await createTeamsRepository(db).list({ pagination: ALL, filters: { userId: user.id } });

      expect(result).toEqual([
        { id: 'team-0', name: 'team-name-0', organizationId: organization.id },
        { id: 'team-2', name: 'team-name-2', organizationId: organization.id },
      ]);
    });
  });

  describe('count', () => {
    it('counts teams that are not soft-deleted, or all with deleted included', async () => {
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 3);
      await db.update(teams).set({ deletedAt: new Date() }).where(eq(teams.id, 'team-0'));
      const repository = createTeamsRepository(db);

      expect(await repository.count()).toBe(2);
      expect(await repository.count({ filters: { include: { deleted: true } } })).toBe(3);
    });

    it('counts teams by organization and by team ids', async () => {
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 3);
      await insertTeams((await insertOrganization(db)).id, 2, 'other');
      const repository = createTeamsRepository(db);

      expect(await repository.count({ filters: { organizationId: organization.id } })).toBe(3);
      expect(await repository.count({ filters: { applicationIds: ['team-0', 'other-1', 'missing'] } })).toBe(2);
    });

    it('counts each team of a member once, within the organization', async () => {
      const user = await insertUser(db);
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 3);
      await insertTeams((await insertOrganization(db)).id, 1, 'other');
      await insertTeamMember(db, { teamId: 'team-0', userId: user.id });
      // Possible only while team_members has no unique (team_id, user_id); drop this case when it does.
      await insertTeamMember(db, { teamId: 'team-0', userId: user.id });
      await insertTeamMember(db, { teamId: 'team-1', userId: user.id });
      await insertTeamMember(db, { teamId: 'other-0', userId: user.id });
      const repository = createTeamsRepository(db);

      expect(await repository.count({ filters: { userId: user.id } })).toBe(3);
      expect(await repository.count({ filters: { userId: user.id, organizationId: organization.id } })).toBe(2);
    });

    it('returns 0 when no team matches', async () => {
      expect(await createTeamsRepository(db).count({ filters: { organizationId: 'missing' } })).toBe(0);
      expect(await createTeamsRepository(db).count({ filters: { userId: 'missing' } })).toBe(0);
    });
  });

  describe('findById', () => {
    it('returns the full team row', async () => {
      const organization = await insertOrganization(db, { id: 'org-1' });
      const createdAt = new Date(Date.UTC(2026, 0, 1));
      const updatedAt = new Date(Date.UTC(2026, 0, 2));
      await insertTeam(db, { id: 'team-1', organizationId: organization.id, name: 'Payments', createdAt, updatedAt });

      expect(await createTeamsRepository(db).findById('team-1')).toEqual({
        id: 'team-1',
        name: 'Payments',
        memberCount: 0,
        organizationId: 'org-1',
        createdAt,
        updatedAt,
        deletedAt: null,
      });
    });

    it('returns null when the team does not exist', async () => {
      expect(await createTeamsRepository(db).findById('missing')).toBeNull();
    });
  });

  describe('findByName', () => {
    it('returns the team with the name in the given organization', async () => {
      const organization = await insertOrganization(db);
      await insertTeam(db, { id: 'other-team', name: 'Payments' });
      await insertTeam(db, { id: 'team-1', organizationId: organization.id, name: 'Payments' });

      expect(await createTeamsRepository(db).findByName(organization.id, 'Payments')).toMatchObject({
        id: 'team-1',
        name: 'Payments',
        organizationId: organization.id,
      });
    });

    it('returns null when the organization has no team with the name', async () => {
      const organization = await insertOrganization(db);
      await insertTeam(db, { name: 'Payments' });

      expect(await createTeamsRepository(db).findByName(organization.id, 'Payments')).toBeNull();
    });
  });

  describe('getByName', () => {
    it('returns the team with the name', async () => {
      await insertTeam(db, { id: 'team-1', name: 'Payments' });
      await insertTeam(db, { name: 'Checkout' });

      expect(await createTeamsRepository(db).getByName('Payments')).toMatchObject({ id: 'team-1', name: 'Payments' });
    });

    it('throws NotFoundError when no team has the name', async () => {
      await insertTeam(db, { name: 'Payments' });

      await expect(createTeamsRepository(db).getByName('Checkout')).rejects.toThrow(NotFoundError);
    });
  });

  describe('softDeleteById', () => {
    it('sets deletedAt and hides the team from list and count', async () => {
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 2);
      const repository = createTeamsRepository(db);

      const deleted = await repository.softDeleteById('team-0');

      expect(deleted).toMatchObject({ id: 'team-0', deletedAt: expect.any(Date) });
      const [row] = await db.select().from(teams).where(eq(teams.id, 'team-0'));
      expect(row.deletedAt).toBeInstanceOf(Date);
      expect(ids(await repository.list({ pagination: ALL }))).toEqual(['team-1']);
      expect(await repository.count()).toBe(1);
    });

    it('returns null when the team does not exist', async () => {
      expect(await createTeamsRepository(db).softDeleteById('missing')).toBeNull();
    });
  });

  describe('hardDeleteById', () => {
    it('deletes the team and returns it', async () => {
      await insertTeam(db, { id: 'team-1', name: 'Payments' });

      expect(await createTeamsRepository(db).hardDeleteById('team-1')).toMatchObject({
        id: 'team-1',
        name: 'Payments',
      });
      expect(await db.select().from(teams).where(eq(teams.id, 'team-1'))).toEqual([]);
    });

    it('cascades to the team members, keeping the users', async () => {
      const user = await insertUser(db, { id: 'user-1' });
      await insertTeam(db, { id: 'team-1' });
      await insertTeamMember(db, { teamId: 'team-1', userId: user.id });

      await createTeamsRepository(db).hardDeleteById('team-1');

      expect(await membershipsOf('team-1')).toEqual([]);
      expect(await db.select().from(users).where(eq(users.id, 'user-1'))).toHaveLength(1);
    });

    it('rejects deleting a team that owns an application as a foreign key violation, keeping both rows', async () => {
      await insertTeam(db, { id: 'team-1' });
      await insertApplication(db, { id: 'app-1', teamId: 'team-1' });

      const error = await createTeamsRepository(db)
        .hardDeleteById('team-1')
        .catch((error: unknown) => error);

      expect(isForeignKeyViolation(error)).toBe(true);
      expect(await db.select().from(teams).where(eq(teams.id, 'team-1'))).toHaveLength(1);
      expect(await db.select().from(applications).where(eq(applications.id, 'app-1'))).toHaveLength(1);
    });

    it('returns null when the team does not exist', async () => {
      expect(await createTeamsRepository(db).hardDeleteById('missing')).toBeNull();
    });
  });

  describe('addMember', () => {
    it('inserts and returns a membership row', async () => {
      await insertTeam(db, { id: 'team-1' });
      await insertUser(db, { id: 'user-1' });

      const result = await createTeamsRepository(db).addMember('team-1', 'user-1');

      expect(result).toEqual({
        id: expect.any(String),
        teamId: 'team-1',
        userId: 'user-1',
        membershipKey: null,
        createdAt: expect.any(Date),
      });
      expect(await membershipsOf('team-1')).toEqual([result]);
    });

    it('returns the existing row without inserting a second one when the user is already a member', async () => {
      await insertTeam(db, { id: 'team-1' });
      await insertUser(db, { id: 'user-1' });
      const repository = createTeamsRepository(db);

      const first = await repository.addMember('team-1', 'user-1');
      const second = await repository.addMember('team-1', 'user-1');

      expect(second).toEqual(first);
      expect(await membershipsOf('team-1')).toHaveLength(1);
    });

    it('rejects a missing team or user as a foreign key violation', async () => {
      await insertTeam(db, { id: 'team-1' });
      await insertUser(db, { id: 'user-1' });
      const repository = createTeamsRepository(db);

      const missingTeam = await repository.addMember('missing', 'user-1').catch((error: unknown) => error);
      const missingUser = await repository.addMember('team-1', 'missing').catch((error: unknown) => error);

      expect(isForeignKeyViolation(missingTeam)).toBe(true);
      expect(isForeignKeyViolation(missingUser)).toBe(true);
      expect(await db.select().from(teamMembers)).toEqual([]);
    });
  });

  describe('removeMember', () => {
    it('removes a member added with addMember, leaving no membership row', async () => {
      await insertTeam(db, { id: 'team-1' });
      await insertUser(db, { id: 'user-1' });
      const repository = createTeamsRepository(db);
      const added = await repository.addMember('team-1', 'user-1');

      expect(await repository.removeMember('team-1', 'user-1')).toEqual(added);
      expect(await membershipsOf('team-1')).toEqual([]);
    });

    it('keeps the other memberships of the team and of the user', async () => {
      const user = await insertUser(db, { id: 'user-1' });
      const organization = await insertOrganization(db);
      await insertTeams(organization.id, 2);
      await insertTeamMember(db, { id: 'removed', teamId: 'team-0', userId: user.id });
      await insertTeamMember(db, { id: 'same-team', teamId: 'team-0' });
      await insertTeamMember(db, { id: 'same-user', teamId: 'team-1', userId: user.id });

      await createTeamsRepository(db).removeMember('team-0', 'user-1');

      expect(ids(await db.select().from(teamMembers)).toSorted()).toEqual(['same-team', 'same-user']);
    });

    it('returns null and deletes nothing when the user is not a member', async () => {
      await insertTeam(db, { id: 'team-1' });
      await insertUser(db, { id: 'user-1' });
      await insertTeamMember(db, { id: 'other', teamId: 'team-1' });

      expect(await createTeamsRepository(db).removeMember('team-1', 'user-1')).toBeNull();
      expect(ids(await membershipsOf('team-1'))).toEqual(['other']);
    });
  });
});
