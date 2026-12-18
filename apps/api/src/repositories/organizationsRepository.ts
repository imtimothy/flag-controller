// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import type { Database } from '../types/database.js';
import { eq } from 'drizzle-orm';

import { organizations } from 'db/schema/auth.js';

export type OrganizationSelect = typeof organizations.$inferSelect;
export type OrganizationsRepository = ReturnType<typeof createOrganizationsRepository>;

function createOrganizationsRepository(db: Database) {
  return {
    getBySlug: async (slug: string) => {
      const [organization = null] = await db
        .select({ id: organizations.id, name: organizations.name })
        .from(organizations)
        .where(eq(organizations.slug, slug))
        .limit(1);

      return organization;
    },
  };
}

export default createOrganizationsRepository;
