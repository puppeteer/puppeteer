/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it} from 'node:test';

import expect from 'expect';

import {getCommandForRunner} from '../../lib/builders/puppeteer/index.js';
import {TestRunner} from '../../lib/schematics/utils/types.js';

void it('runs generated and legacy Node tests and reports failures', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'puppeteer-e2e-'));
  t.after(() => {
    rmSync(cwd, {recursive: true, force: true});
  });
  const build = join(cwd, 'e2e/build');
  mkdirSync(join(build, 'nested'), {recursive: true});
  writeFileSync(
    join(build, 'app.test.js'),
    "require('node:test')('app', () => {});",
  );
  writeFileSync(
    join(build, 'legacy.e2e.js'),
    "require('node:test')('legacy', () => {});",
  );
  const nested = join(build, 'nested/page.test.js');
  const [command, ...args] = getCommandForRunner(TestRunner.Node);
  const run = () => {
    return spawnSync(command, args, {
      cwd,
      encoding: 'utf8',
      env: {...process.env, NODE_TEST_CONTEXT: undefined},
    });
  };

  writeFileSync(
    nested,
    "require('node:test')('page', () => { throw Error('page failed'); });",
  );
  const failed = run();
  expect(failed.stdout).toContain('page failed');
  expect(failed.status).toBe(1);

  writeFileSync(nested, "require('node:test')('page', () => {});");
  const passed = run();
  expect(passed.status).toBe(0);
  expect(passed.stdout).toContain('tests 3');
});
