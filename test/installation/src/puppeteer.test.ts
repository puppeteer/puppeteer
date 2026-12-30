/**
 * @license
 * Copyright 2022 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {spawnSync} from 'node:child_process';
import {cpSync, readdirSync} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {platform} from 'node:os';
import {join} from 'node:path';

import {TestServer} from '@pptr/testserver';

import {EXAMPLES_DIR} from './constants.js';
import {configureSandbox} from './sandbox.js';
import {readAsset} from './util.js';

describe('`puppeteer`', () => {
  configureSandbox({
    dependencies: ['@puppeteer/browsers', 'puppeteer-core', 'puppeteer'],
    env: cwd => {
      return {
        PUPPETEER_CACHE_DIR: join(cwd, '.cache', 'puppeteer'),
      };
    },
  });

  it('evaluates CommonJS', async function () {
    const files = await readdir(join(this.sandbox, '.cache', 'puppeteer'));
    assert.equal(files.length, 2);
    assert(files.includes('chrome'));
    assert(files.includes('chrome-headless-shell'));

    const script = await readAsset('puppeteer-core', 'requires.cjs');
    await this.runScript(script, 'cjs');
  });

  it('evaluates ES modules', async function () {
    const script = await readAsset('puppeteer-core', 'imports.js');
    await this.runScript(script, 'mjs');
  });

  it('runs with WebDriver BiDi', async function () {
    const script = await readAsset('puppeteer', 'bidi.js');
    await this.runScript(script, 'mjs');
  });

  it('runs in the browser', async function () {
    const puppeteerInBrowserPath = join(this.sandbox, 'puppeteer-in-browser');
    cpSync(join(EXAMPLES_DIR, 'puppeteer-in-browser'), puppeteerInBrowserPath, {
      recursive: true,
    });
    spawnSync('npm', ['ci'], {
      cwd: puppeteerInBrowserPath,
      shell: true,
    });
    spawnSync('npm', ['run', 'build'], {
      cwd: puppeteerInBrowserPath,
      shell: true,
    });

    const server = await TestServer.create(puppeteerInBrowserPath);
    try {
      const script = await readAsset('puppeteer', 'puppeteer-in-browser.js');
      await this.runScript(script, 'mjs', [String(server.port)]);
    } finally {
      await server.stop();
    }
  });

  // Flaky on MacOS and Windows.
  (platform() === 'darwin' || platform() === 'win32' ? it.skip : it)(
    'runs in the extension',
    async function () {
      const examplePath = join(this.sandbox, 'puppeteer-in-extension');
      cpSync(join(EXAMPLES_DIR, 'puppeteer-in-extension'), examplePath, {
        recursive: true,
      });
      spawnSync('npm', ['ci'], {
        cwd: examplePath,
        shell: true,
      });
      spawnSync('npm', ['run', 'build'], {
        cwd: examplePath,
        shell: true,
      });

      const server = await TestServer.create(examplePath);
      try {
        const script = await readAsset(
          'puppeteer',
          'puppeteer-in-extension.js',
        );
        await this.runScript(script, 'mjs', [String(server.port)]);
      } finally {
        await server.stop();
      }
    },
  );
});

// Skipping this test on Windows as windows runners are much slower.
(platform() === 'win32' ? describe.skip : describe)(
  '`puppeteer` clears cache',
  () => {
    configureSandbox({
      dependencies: ['@puppeteer/browsers', 'puppeteer-core', 'puppeteer'],
      env: cwd => {
        return {
          PUPPETEER_CACHE_DIR: join(cwd, '.cache', 'puppeteer'),
        };
      },
    });

    it('evaluates', async function () {
      const dir = readdirSync(
        join(this.sandbox, '.cache', 'puppeteer', 'chrome'),
      );
      assert.equal(dir.length, 1, dir.join());

      await this.runScript(
        await readAsset('puppeteer', 'installCanary.js'),
        'mjs',
      );

      assert.equal(
        readdirSync(join(this.sandbox, '.cache', 'puppeteer', 'chrome')).length,
        2,
      );

      await this.runScript(await readAsset('puppeteer', 'trimCache.js'), 'mjs');

      assert.equal(
        readdirSync(join(this.sandbox, '.cache', 'puppeteer', 'chrome')).length,
        1,
      );
    });
  },
);
