// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { eq } from 'drizzle-orm';
import {
  Clause,
  FractionalType,
  Operator,
  RuleConditionType,
  RuleConditionValueType,
  type ContextRuleCondition,
  type SegmentRuleCondition,
} from 'shared-types';

import { environments } from 'db/schema/environments.js';
import type { Database } from '../../types/database.js';
import {
  insertFeatureFlag,
  insertFlagEnvironment,
  insertFlagVariation,
  insertFractional,
  insertRule,
  insertSegment,
} from './factories.js';

/**
 * A boolean flag in both environments. Each environment serves `off` by default, `on` to a segment of
 * example.com users, and a 20/80 `on`/`off` rollout to everyone else. The segment has its own rule per environment.
 */
export async function seedFlagWithRollout(db: Database) {
  const flag = await insertFeatureFlag(db);
  const on = await insertFlagVariation(db, { flagId: flag.id, key: 'on', value: true });
  const off = await insertFlagVariation(db, { flagId: flag.id, key: 'off', value: false });
  const segment = await insertSegment(db, { applicationId: flag.applicationId });
  const [development, production] = await db
    .select()
    .from(environments)
    .where(eq(environments.applicationId, flag.applicationId))
    .orderBy(environments.key);

  const seedEnvironment = async (environmentId: string) => {
    const flagEnvironment = await insertFlagEnvironment(db, { flagId: flag.id, environmentId, defaultServeId: off.id });
    const segmentRule = await insertRule(db, {
      environmentId,
      segmentId: segment.id,
      orderPosition: 0,
      conditions: [
        {
          clause: Clause.If,
          context: 'email',
          operator: Operator.EndsWith,
          type: RuleConditionType.Context,
          values: '@example.com',
          valuesType: RuleConditionValueType.String,
        } satisfies ContextRuleCondition,
      ],
    });
    const segmentTargetingRule = await insertRule(db, {
      environmentId,
      flagId: flag.id,
      orderPosition: 0,
      serveVariationId: on.id,
      conditions: [
        {
          clause: Clause.If,
          operator: Operator.StrictEquals,
          segmentId: segment.id,
          type: RuleConditionType.Segment,
        } satisfies SegmentRuleCondition,
      ],
    });
    const rollout = await insertFractional(db, {
      type: FractionalType.WeightOnly,
      weights: [
        ['on', 20],
        ['off', 80],
      ],
    });
    const rolloutRule = await insertRule(db, {
      environmentId,
      flagId: flag.id,
      orderPosition: 1,
      serveFractionalId: rollout.id,
    });

    return { environmentId, flagEnvironment, rollout, rolloutRule, segmentRule, segmentTargetingRule };
  };

  return {
    flag,
    segment,
    variations: { on, off },
    // Awaited in order, not in parallel, so faker output is the same on every run.
    development: await seedEnvironment(development.id),
    production: await seedEnvironment(production.id),
  };
}
