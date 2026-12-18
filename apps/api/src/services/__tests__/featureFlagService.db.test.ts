// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { EnvironmentKey, FeatureFlagType, SubjectType } from 'shared-types';
import { describe, expect, it } from 'vitest';

import { featureFlags } from 'db/schema/featureFlags.js';
import { flagEnvironments } from 'db/schema/flagEnvironments.js';
import { flagVariations } from 'db/schema/flagVariations.js';
import { logs } from 'db/schema/logs.js';
import { insertApplication, insertEnvironment, insertTeamMember, insertUser } from 'test/db/factories.js';
import { createDbServices } from 'test/db/services.js';
import { db } from 'test/db/testDb.js';
import { ConflictError } from '../../errors/AppError.js';
import { isUniqueViolation } from '../../utils/pgErrors.js';

async function seedApplicationWithWriter() {
  const user = await insertUser(db, { email: 'ada@example.com' });
  const application = await insertApplication(db);
  await insertTeamMember(db, { teamId: application.teamId, userId: user.id });
  const development = await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Development });
  const production = await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Production });

  return { application, development, production, actor: { id: user.id, email: user.email } };
}

describe('featureFlagService (database)', () => {
  describe('createFeatureFlag', () => {
    it('stores the flag, its variations, a flag environment per environment and the log rows', async () => {
      const { application, development, production, actor } = await seedApplicationWithWriter();

      const flag = await createDbServices(db).featureFlagService.createFeatureFlag({
        actor,
        applicationId: application.id,
        defaultVariationKey: 'off',
        description: 'New checkout',
        enabled: true,
        key: 'new-checkout',
        type: FeatureFlagType.Boolean,
        variations: { on: true, off: false },
      });

      expect(flag).toMatchObject({
        applicationId: application.id,
        archived: false,
        deletedAt: null,
        description: 'New checkout',
        key: 'new-checkout',
        type: FeatureFlagType.Boolean,
      });
      expect(await db.select().from(featureFlags)).toEqual([flag]);

      const variations = await db.select().from(flagVariations).orderBy(flagVariations.key);
      expect(variations.map(({ flagId, key, value }) => ({ flagId, key, value }))).toEqual([
        { flagId: flag.id, key: 'off', value: false },
        { flagId: flag.id, key: 'on', value: true },
      ]);

      const off = variations[0];
      const storedFlagEnvironments = await db.select().from(flagEnvironments);
      expect(
        storedFlagEnvironments.map(({ environmentId, defaultServeId, enabled }) => ({
          environmentId,
          defaultServeId,
          enabled,
        })),
      ).toEqual(
        expect.arrayContaining([
          { environmentId: development.id, defaultServeId: off.id, enabled: true },
          { environmentId: production.id, defaultServeId: off.id, enabled: true },
        ]),
      );
      expect(storedFlagEnvironments).toHaveLength(2);

      const logRows = await db.select().from(logs);
      expect(logRows.map(({ subjectType }) => subjectType).sort()).toEqual(
        [
          SubjectType.FeatureFlag,
          SubjectType.FeatureFlagEnvironment,
          SubjectType.FeatureFlagEnvironment,
          SubjectType.Variation,
          SubjectType.Variation,
        ].sort(),
      );
      expect(logRows.every((row) => row.actorId === actor.id && row.applicationId === application.id)).toBe(true);
    });

    it('turns the unique violation for a duplicate key into a conflict and stores nothing new', async () => {
      const { application, actor } = await seedApplicationWithWriter();
      const services = createDbServices(db);
      const payload = {
        actor,
        applicationId: application.id,
        defaultVariationKey: 'off',
        description: 'New checkout',
        enabled: false,
        key: 'new-checkout',
        type: FeatureFlagType.Boolean,
        variations: { on: true, off: false },
      };
      await services.featureFlagService.createFeatureFlag(payload);
      const logCount = (await db.select().from(logs)).length;

      const error = await services.featureFlagService.createFeatureFlag(payload).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictError);
      expect(isUniqueViolation(error)).toBe(true);
      expect(await db.select().from(featureFlags)).toHaveLength(1);
      expect(await db.select().from(flagVariations)).toHaveLength(2);
      expect(await db.select().from(logs)).toHaveLength(logCount);
    });
  });
});
