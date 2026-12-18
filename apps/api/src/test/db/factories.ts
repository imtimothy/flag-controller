// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { faker } from '@faker-js/faker';
import { eq } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { ActionType, EnvironmentKey, FractionalType, SubjectType } from 'shared-types';

import { applications } from 'db/schema/applications.js';
import {
  accounts,
  invitations,
  members,
  organizations,
  sessions,
  ssoProviders,
  teamMembers,
  teams,
  users,
  verifications,
} from 'db/schema/auth.js';
import { contexts } from 'db/schema/contexts.js';
import { environments } from 'db/schema/environments.js';
import { featureFlags } from 'db/schema/featureFlags.js';
import { flagEnvironments } from 'db/schema/flagEnvironments.js';
import { flagVariations } from 'db/schema/flagVariations.js';
import { fractionals } from 'db/schema/fractionals.js';
import { logs } from 'db/schema/logs.js';
import { rules } from 'db/schema/rules.js';
import { segments } from 'db/schema/segments.js';
import type { Database } from '../../types/database.js';

// Factories insert one row with raw Drizzle and return it. Faker fills the data columns the caller does not pass.
// State columns (deletedAt, archived, enabled) keep their schema defaults, and nullable foreign keys stay null.

type Overrides<T extends PgTable> = Partial<T['$inferInsert']>;

async function insert<T extends PgTable>(db: Database, table: T, values: T['$inferInsert']) {
  const [row] = (await db.insert(table).values(values).returning()) as T['$inferSelect'][];
  return row;
}

const id = () => faker.string.nanoid();
const date = () => faker.date.recent();
const unique = (prefix: string) => `${prefix}-${faker.string.alphanumeric(8).toLowerCase()}`;

export async function insertOrganization(db: Database, overrides: Overrides<typeof organizations> = {}) {
  return insert(db, organizations, {
    id: id(),
    name: faker.company.name(),
    slug: unique('org'),
    createdAt: date(),
    ...overrides,
  });
}

export async function insertUser(db: Database, overrides: Overrides<typeof users> = {}) {
  return insert(db, users, {
    id: id(),
    name: faker.person.fullName(),
    email: faker.internet.exampleEmail({ lastName: faker.string.alphanumeric(8) }),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
  });
}

export async function insertSession(db: Database, overrides: Overrides<typeof sessions> = {}) {
  return insert(db, sessions, {
    id: id(),
    token: faker.string.alphanumeric(32),
    expiresAt: faker.date.soon(),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    userId: overrides.userId ?? (await insertUser(db)).id,
  });
}

export async function insertAccount(db: Database, overrides: Overrides<typeof accounts> = {}) {
  return insert(db, accounts, {
    id: id(),
    accountId: id(),
    providerId: 'github',
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    userId: overrides.userId ?? (await insertUser(db)).id,
  });
}

export async function insertVerification(db: Database, overrides: Overrides<typeof verifications> = {}) {
  return insert(db, verifications, {
    id: id(),
    identifier: faker.internet.exampleEmail(),
    value: faker.string.alphanumeric(32),
    expiresAt: faker.date.soon(),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
  });
}

export async function insertSsoProvider(db: Database, overrides: Overrides<typeof ssoProviders> = {}) {
  return insert(db, ssoProviders, {
    id: id(),
    issuer: faker.internet.url(),
    providerId: unique('sso'),
    domain: faker.internet.domainName(),
    ...overrides,
  });
}

export async function insertTeam(db: Database, overrides: Overrides<typeof teams> = {}) {
  return insert(db, teams, {
    id: id(),
    name: unique(faker.commerce.department()),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    organizationId: overrides.organizationId ?? (await insertOrganization(db)).id,
  });
}

export async function insertMember(db: Database, overrides: Overrides<typeof members> = {}) {
  return insert(db, members, {
    id: id(),
    role: 'member',
    createdAt: date(),
    ...overrides,
    organizationId: overrides.organizationId ?? (await insertOrganization(db)).id,
    userId: overrides.userId ?? (await insertUser(db)).id,
  });
}

export async function insertTeamMember(db: Database, overrides: Overrides<typeof teamMembers> = {}) {
  return insert(db, teamMembers, {
    id: id(),
    createdAt: date(),
    ...overrides,
    teamId: overrides.teamId ?? (await insertTeam(db)).id,
    userId: overrides.userId ?? (await insertUser(db)).id,
  });
}

export async function insertInvitation(db: Database, overrides: Overrides<typeof invitations> = {}) {
  return insert(db, invitations, {
    id: id(),
    email: faker.internet.exampleEmail(),
    role: 'member',
    expiresAt: faker.date.soon(),
    createdAt: date(),
    ...overrides,
    organizationId: overrides.organizationId ?? (await insertOrganization(db)).id,
    inviterId: overrides.inviterId ?? (await insertUser(db)).id,
  });
}

export async function insertApplication(db: Database, overrides: Overrides<typeof applications> = {}) {
  return insert(db, applications, {
    id: id(),
    name: unique(faker.word.noun()),
    description: faker.lorem.sentence(),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    teamId: overrides.teamId ?? (await insertTeam(db)).id,
  });
}

export async function insertEnvironment(db: Database, overrides: Overrides<typeof environments> = {}) {
  return insert(db, environments, {
    id: id(),
    key: EnvironmentKey.Development,
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    applicationId: overrides.applicationId ?? (await insertApplication(db)).id,
  });
}

/** An application with both environments, as the API creates it. */
async function insertApplicationWithEnvironments(db: Database) {
  const application = await insertApplication(db);
  await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Development });
  await insertEnvironment(db, { applicationId: application.id, key: EnvironmentKey.Production });
  return application;
}

export async function insertContext(db: Database, overrides: Overrides<typeof contexts> = {}) {
  return insert(db, contexts, {
    id: id(),
    key: unique(faker.word.noun()),
    attributes: [faker.word.noun()],
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    applicationId: overrides.applicationId ?? (await insertApplication(db)).id,
  });
}

/** Without an `applicationId`, also creates the application and both of its environments. */
export async function insertFeatureFlag(db: Database, overrides: Overrides<typeof featureFlags> = {}) {
  return insert(db, featureFlags, {
    id: id(),
    key: unique(faker.word.verb()),
    description: faker.lorem.sentence(),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    applicationId: overrides.applicationId ?? (await insertApplicationWithEnvironments(db)).id,
  });
}

export async function insertFlagVariation(db: Database, overrides: Overrides<typeof flagVariations> = {}) {
  return insert(db, flagVariations, {
    id: id(),
    key: unique(faker.word.adjective()),
    value: faker.datatype.boolean(),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    flagId: overrides.flagId ?? (await insertFeatureFlag(db)).id,
  });
}

/** The flag application's first environment by key, created when the application has none. */
async function environmentOfFlag(db: Database, flagId: string) {
  const [flag] = await db.select().from(featureFlags).where(eq(featureFlags.id, flagId));
  const [environment] = await db
    .select()
    .from(environments)
    .where(eq(environments.applicationId, flag.applicationId))
    .orderBy(environments.key)
    .limit(1);

  return environment ?? insertEnvironment(db, { applicationId: flag.applicationId });
}

export async function insertFlagEnvironment(db: Database, overrides: Overrides<typeof flagEnvironments> = {}) {
  const flagId = overrides.flagId ?? (await insertFeatureFlag(db)).id;

  return insert(db, flagEnvironments, {
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    flagId,
    environmentId: overrides.environmentId ?? (await environmentOfFlag(db, flagId)).id,
    defaultServeId: overrides.defaultServeId ?? (await insertFlagVariation(db, { flagId })).id,
  });
}

export async function insertFractional(db: Database, overrides: Overrides<typeof fractionals> = {}) {
  return insert(db, fractionals, {
    id: id(),
    type: FractionalType.WeightOnly,
    weights: [
      [faker.word.adjective(), 50],
      [faker.word.adjective(), 50],
    ],
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
  });
}

export async function insertSegment(db: Database, overrides: Overrides<typeof segments> = {}) {
  return insert(db, segments, {
    id: id(),
    key: unique(faker.word.noun()),
    description: faker.lorem.sentence(),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    applicationId: overrides.applicationId ?? (await insertApplication(db)).id,
  });
}

export async function insertRule(db: Database, overrides: Overrides<typeof rules> = {}) {
  return insert(db, rules, {
    id: id(),
    key: unique(faker.word.verb()),
    orderPosition: faker.number.int({ max: 100 }),
    createdAt: date(),
    updatedAt: date(),
    ...overrides,
    environmentId: overrides.environmentId ?? (await insertEnvironment(db)).id,
  });
}

export async function insertLog(db: Database, overrides: Overrides<typeof logs> = {}) {
  return insert(db, logs, {
    id: id(),
    action: ActionType.Create,
    actorId: id(),
    subjectId: id(),
    subjectKey: faker.word.noun(),
    subjectType: SubjectType.FeatureFlag,
    createdAt: date(),
    ...overrides,
  });
}
