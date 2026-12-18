// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import { organizations } from 'db/schema/auth.js';
import createOrganizationsRepository from 'repositories/organizationsRepository.js';
import { db } from 'test/db/testDb.js';

describe('organizationsRepository', () => {
  describe('getBySlug', () => {
    it('returns the organization with the slug', async () => {
      await db.insert(organizations).values([
        { id: 'org-1', name: 'Org 1', slug: 'org-1', createdAt: new Date() },
        { id: 'org-2', name: 'Org 2', slug: 'org-2', createdAt: new Date() },
      ]);

      const result = await createOrganizationsRepository(db).getBySlug('org-2');

      expect(result).toEqual({ id: 'org-2', name: 'Org 2' });
    });

    it('returns null when no organization has the slug', async () => {
      const result = await createOrganizationsRepository(db).getBySlug('missing');

      expect(result).toBeNull();
    });
  });
});
