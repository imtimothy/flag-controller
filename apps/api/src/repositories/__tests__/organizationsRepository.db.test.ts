// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import createOrganizationsRepository from 'repositories/organizationsRepository.js';
import { insertOrganization } from 'test/db/factories.js';
import { db } from 'test/db/testDb.js';

describe('organizationsRepository', () => {
  describe('getBySlug', () => {
    it('returns the organization with the slug', async () => {
      await insertOrganization(db, { id: 'org-1', name: 'Org 1', slug: 'globex' });
      await insertOrganization(db, { id: 'org-2', name: 'Org 2', slug: 'acme' });

      const result = await createOrganizationsRepository(db).getBySlug('acme');

      expect(result).toEqual({ id: 'org-2', name: 'Org 2' });
    });

    it('returns null when no organization has the slug', async () => {
      const result = await createOrganizationsRepository(db).getBySlug('missing');

      expect(result).toBeNull();
    });
  });
});
