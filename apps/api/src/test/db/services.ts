// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import type { Database } from '../../types/database.js';
import createRepositories from '../../utils/createRepositories.js';
import createServices from '../../utils/createServices.js';
import { createWithTransaction } from '../../utils/withTransaction.js';

/** The real service graph (repositories, withTransaction and peer services) on the given database. */
export function createDbServices(db: Database) {
  return createServices(createRepositories(db), createWithTransaction(db));
}
