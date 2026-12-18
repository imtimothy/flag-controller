// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';

/** Any Drizzle Postgres database or transaction: node-postgres in production, PGlite in tests. */
export type Database = PgDatabase<PgQueryResultHKT>;
