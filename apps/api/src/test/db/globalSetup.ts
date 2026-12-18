// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    pgliteSnapshot: string;
  }
}

/** Migrates one PGlite with the real migrations and saves its data directory for every test file to start from. */
export default async function setup(project: TestProject) {
  const client = await PGlite.create();
  await migrate(drizzle(client), { migrationsFolder: resolve(import.meta.dirname, '../../../drizzle') });
  const snapshot = await client.dumpDataDir('none');
  await client.close();

  const dir = await mkdtemp(join(tmpdir(), 'pglite-'));
  const path = join(dir, 'snapshot.tar');
  await writeFile(path, Buffer.from(await snapshot.arrayBuffer()));
  project.provide('pgliteSnapshot', path);

  return () => rm(dir, { recursive: true, force: true });
}
