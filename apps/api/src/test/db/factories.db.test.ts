// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { applications } from 'db/schema/applications.js';
import { organizations, teams } from 'db/schema/auth.js';
import { environments } from 'db/schema/environments.js';
import { flagEnvironments } from 'db/schema/flagEnvironments.js';
import { rules } from 'db/schema/rules.js';
import { insertApplication, insertFeatureFlag, insertFlagEnvironment } from './factories.js';
import { seedFlagWithRollout } from './scenarios.js';
import { db } from './testDb.js';

describe('factories', () => {
  it('creates every missing parent of a feature flag', async () => {
    const flag = await insertFeatureFlag(db);

    const [application] = await db.select().from(applications).where(eq(applications.id, flag.applicationId));
    const [team] = await db.select().from(teams).where(eq(teams.id, application.teamId));
    const [organization] = await db.select().from(organizations).where(eq(organizations.id, team.organizationId));
    const environmentKeys = await db
      .select({ key: environments.key })
      .from(environments)
      .where(eq(environments.applicationId, application.id))
      .orderBy(environments.key);

    expect(organization).toBeDefined();
    expect(environmentKeys).toEqual([{ key: 'development' }, { key: 'production' }]);
  });

  it('uses overrides instead of generated values and parents', async () => {
    const application = await insertApplication(db, { name: 'my-app' });

    const flag = await insertFeatureFlag(db, { applicationId: application.id, key: 'my-flag' });

    expect(application.name).toBe('my-app');
    expect(flag).toMatchObject({ applicationId: application.id, key: 'my-flag' });
    expect(await db.select().from(applications)).toHaveLength(1);
  });

  it('puts a flag environment in an environment of the flag application', async () => {
    const flagEnvironment = await insertFlagEnvironment(db);

    const [environment] = await db
      .select()
      .from(environments)
      .where(eq(environments.id, flagEnvironment.environmentId));

    expect(environment.key).toBe('development');
  });
});

describe('seedFlagWithRollout', () => {
  it('seeds the flag, segment rules and rollout in both environments', async () => {
    const { development, production } = await seedFlagWithRollout(db);

    expect(await db.select().from(flagEnvironments)).toHaveLength(2);
    expect(await db.select().from(rules)).toHaveLength(6);
    expect(development.environmentId).not.toBe(production.environmentId);
    expect(development.rolloutRule.serveFractionalId).toBe(development.rollout.id);
  });
});
