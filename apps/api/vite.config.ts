// SPDX-FileCopyrightText: © 2026 CVS Health and/or one of its affiliates.
// SPDX-License-Identifier: Apache-2.0

/// <reference types="vitest" />
import { resolve } from 'node:path';
import { configDefaults, coverageConfigDefaults, defineConfig } from 'vitest/config';

const setup = resolve(import.meta.dirname, 'src/test/setup.ts');
const dbTests = '**/*.db.test.ts';

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    coverage: {
      exclude: [
        ...coverageConfigDefaults.exclude,
        '**/__generated__',
        'drizzle.config.ts',
        'otel.setup.ts',
        'src/app.ts',
        'src/db/**',
        'src/index.ts',
        'src/migrate.ts',
        'src/runMigrate.ts',
        'src/schemas/**',
        'src/test/**',
      ],
      provider: 'v8',
      thresholds: {
        branches: 80,
        functions: 80,
        lines: 80,
        statements: 80,
      },
    },
    globals: true,
    mockReset: true,
    pool: 'forks',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          exclude: [...configDefaults.exclude, dbTests],
          setupFiles: [setup],
        },
      },
      {
        extends: true,
        test: {
          name: 'db',
          include: [dbTests],
          globalSetup: [resolve(import.meta.dirname, 'src/test/db/globalSetup.ts')],
          setupFiles: [setup, resolve(import.meta.dirname, 'src/test/db/testDb.ts')],
        },
      },
    ],
  },
});
