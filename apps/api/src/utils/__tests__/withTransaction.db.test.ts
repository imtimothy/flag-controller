// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import { logs } from 'db/schema/logs.js';
import { segments } from 'db/schema/segments.js';
import { insertApplication, insertTeam, insertTeamMember, insertUser } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';
import { createWithTransaction } from '../withTransaction.js';

describe('createWithTransaction', () => {
  it('commits rows written through the repositories when the callback returns', async () => {
    const application = await insertApplication(db);

    const segment = await createWithTransaction(db)((repositories) =>
      repositories.segmentsRepository.create({ applicationId: application.id, key: 'beta', description: 'Beta' }),
    );

    expect(await db.select().from(segments)).toEqual([segment]);
  });

  it('rolls back rows and rethrows the original error when the callback throws', async () => {
    const application = await insertApplication(db);
    const error = new Error('boom');

    await expect(
      createWithTransaction(db)(async (repositories) => {
        await repositories.segmentsRepository.create({
          applicationId: application.id,
          key: 'beta',
          description: 'Beta',
        });
        throw error;
      }),
    ).rejects.toBe(error);

    expect(await db.select().from(segments)).toEqual([]);
  });

  it('rolls back writes from a nested withTransaction made through the services', async () => {
    const team = await insertTeam(db);
    const user = await insertUser(db);
    await insertTeamMember(db, { teamId: team.id, userId: user.id });
    const application = await insertApplication(db, { teamId: team.id });
    const error = new Error('boom');

    await expect(
      createWithTransaction(db)(async (_repositories, services) => {
        // createSegment opens its own withTransaction to write the segment and its log row.
        await services.segmentsService.createSegment(
          { applicationId: application.id, key: 'beta', description: 'Beta' },
          user.id,
        );
        throw error;
      }),
    ).rejects.toBe(error);

    expect(await db.select().from(segments)).toEqual([]);
    expect(await db.select().from(logs)).toEqual([]);
  });
});
