/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';

function findExamplesDoc(): string {
  let directory = process.cwd();
  for (;;) {
    const candidate = path.join(directory, 'docs', 'examples.md');
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      const parent = path.dirname(directory);
      if (parent === directory) {
        throw new Error('Could not locate docs/examples.md');
      }
      directory = parent;
    }
  }
}

describe('Examples & use cases documentation', () => {
  it('lists the Moli example for connecting to a local browser', async () => {
    const content = readFileSync(findExamplesDoc(), 'utf8');

    assert.match(content, /\[Moli\]\(https:\/\/github\.com\/lexmount\/moli\)/);
    assert.match(content, /puppeteer\.connect\(\)/);
  });
});
