// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import { organizations, teams } from 'db/schema/auth.js';
import { insertOrganization } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';
import { isForeignKeyViolation, isUniqueViolation } from '../pgErrors.js';

describe('pgErrors on the database', () => {
  it('recognises a unique violation', async () => {
    await insertOrganization(db, { slug: 'acme' });

    const error = await db
      .insert(organizations)
      .values({ id: 'other', name: 'Other', slug: 'acme', createdAt: new Date() })
      .catch((e: unknown) => e);

    expect(isUniqueViolation(error)).toBe(true);
    expect(isForeignKeyViolation(error)).toBe(false);
  });

  it('recognises a foreign-key violation', async () => {
    const error = await db
      .insert(teams)
      .values({ id: 'team', name: 'Team', organizationId: 'missing', createdAt: new Date() })
      .catch((e: unknown) => e);

    expect(isForeignKeyViolation(error)).toBe(true);
    expect(isUniqueViolation(error)).toBe(false);
  });
});
