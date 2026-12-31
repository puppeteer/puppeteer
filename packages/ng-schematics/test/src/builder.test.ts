/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import childProcess, {ChildProcess} from 'node:child_process';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {Architect} from '@angular-devkit/architect';
import {TestingArchitectHost} from '@angular-devkit/architect/testing';
import expect from 'expect';
import sinon from 'sinon';

void describe('@puppeteer/ng-schematics: puppeteer builder', () => {
  for (const {name, root, options, expected} of [
    {
      name: 'uses e2e/tsconfig.json by default',
      root: '',
      options: {},
      expected: 'e2e/tsconfig.json',
    },
    {
      name: 'resolves a custom tsConfig from the project root',
      root: 'projects/app',
      options: {tsConfig: 'config files/tsconfig.e2e.json'},
      expected: 'config files/tsconfig.e2e.json',
    },
  ]) {
    void it(name, async t => {
      const host = new TestingArchitectHost(import.meta.dirname);
      host.getProjectMetadata = async () => {
        return {root};
      };
      await host.addBuilderFromPackage('@puppeteer/ng-schematics');
      const target = {project: 'app', target: 'e2e'};
      host.addTarget(target, '@puppeteer/ng-schematics:puppeteer', {
        testRunner: 'node',
        baseUrl: 'http://localhost',
        ...options,
      });

      const spawn = sinon.stub(childProcess, 'spawn').callsFake(() => {
        const child = new ChildProcess();
        queueMicrotask(() => {
          child.emit('exit', 0);
        });
        return child;
      });
      t.after(() => {
        spawn.restore();
      });

      const run = await new Architect(host).scheduleTarget(target);
      try {
        expect((await run.result).success).toBe(true);
        const [executable, args, spawnOptions] = spawn.firstCall.args;
        expect(executable).toBe(process.execPath);
        expect(args).toEqual([
          expect.stringMatching(/typescript[/\\]bin[/\\]tsc$/),
          '-p',
          expected,
        ]);
        expect(spawnOptions).toMatchObject({
          cwd: join(host.workspaceRoot, root),
          shell: false,
        });
      } finally {
        await run.stop();
      }
    });
  }
});
