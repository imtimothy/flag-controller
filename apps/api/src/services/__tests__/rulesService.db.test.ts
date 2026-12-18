// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { eq } from 'drizzle-orm';
import type { CreateFeatureFlagRulePayload } from 'shared-types';
import { describe, expect, it } from 'vitest';

import { applications } from 'db/schema/applications.js';
import { environments } from 'db/schema/environments.js';
import { logs } from 'db/schema/logs.js';
import { rules } from 'db/schema/rules.js';
import {
  insertFeatureFlag,
  insertFlagEnvironment,
  insertFlagVariation,
  insertTeamMember,
  insertUser,
} from 'test/db/factories.js';
import { createDbServices } from 'test/db/services.js';
import { db } from 'test/db/testDb.js';
import { UnprocessableError } from '../../errors/AppError.js';

/** A flag configured only in development, and a user allowed to write to it. */
async function seedFlagInDevelopment() {
  const user = await insertUser(db);
  const flag = await insertFeatureFlag(db);
  const [application] = await db.select().from(applications).where(eq(applications.id, flag.applicationId));
  await insertTeamMember(db, { teamId: application.teamId, userId: user.id });
  const [development, production] = await db
    .select()
    .from(environments)
    .where(eq(environments.applicationId, flag.applicationId))
    .orderBy(environments.key);
  const variation = await insertFlagVariation(db, { flagId: flag.id, key: 'on', value: true });
  await insertFlagEnvironment(db, { flagId: flag.id, environmentId: development.id, defaultServeId: variation.id });

  return { actorId: user.id, flag, development, production, variation };
}

function flagRule(
  overrides: Partial<CreateFeatureFlagRulePayload> & Pick<CreateFeatureFlagRulePayload, 'environmentId' | 'flagId'>,
) {
  return {
    conditions: [],
    key: 'rule',
    orderPosition: 0,
    serveFractionalId: null,
    serveVariationId: null,
    ...overrides,
  } satisfies CreateFeatureFlagRulePayload;
}

describe('rulesService (database)', () => {
  describe('createMany', () => {
    it('stores nothing from the batch when a later rule fails, and rejects with the application error', async () => {
      const { actorId, flag, development, production, variation } = await seedFlagInDevelopment();

      const result = createDbServices(db).rulesService.createMany(
        [
          flagRule({ environmentId: development.id, flagId: flag.id, key: 'first', serveVariationId: variation.id }),
          flagRule({ environmentId: production.id, flagId: flag.id, key: 'second', serveVariationId: variation.id }),
        ],
        actorId,
      );

      await expect(result).rejects.toBeInstanceOf(UnprocessableError);
      await expect(result).rejects.toMatchObject({ context: { flagId: flag.id, environmentId: production.id } });
      expect(await db.select().from(rules)).toEqual([]);
      expect(await db.select().from(logs)).toEqual([]);
    });
  });
});
