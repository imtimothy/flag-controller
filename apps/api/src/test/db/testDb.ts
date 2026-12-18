// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { faker } from '@faker-js/faker';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, inject } from 'vitest';

let client: PGlite;
let truncateAll: string;

/** This test file's database. Loaded as a `db` project setup file, so the lifecycle below runs for every `*.db.test.ts`. */
export let db: PgliteDatabase;

beforeAll(async () => {
  client = await PGlite.create({ loadDataDir: new Blob([await readFile(inject('pgliteSnapshot'))]) });
  db = drizzle(client);

  // Drizzle keeps its migrations table in the `drizzle` schema, so `public` holds only app tables.
  const { rows } = await client.query<{ name: string }>(
    `SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = 'public'`,
  );
  truncateAll = `TRUNCATE ${rows.map(({ name }) => name).join(', ')} RESTART IDENTITY CASCADE`;
});

beforeEach(() => {
  faker.seed(1);
  faker.setDefaultRefDate('2026-01-01T00:00:00.000Z');
});

afterEach(async () => {
  await client.exec(truncateAll);
});

afterAll(async () => {
  await client?.close();
});
