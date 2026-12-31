/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {Browser, BrowserPlatform, Cache} from '../../lib/main.js';

describe('Cache', () => {
  let tmpDir = '/tmp/puppeteer-browsers-test';
  let cache: Cache;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'puppeteer-browsers-test'));
    cache = new Cache(tmpDir);
  });

  afterEach(() => {
    cache.clear();
  });

  it('return empty metadata if .metadata file does not exist', async function () {
    assert.deepStrictEqual(cache.readMetadata(Browser.CHROME), {
      aliases: {},
    });
  });

  it('throw an error if .metadata is malformed', async function () {
    // @ts-expect-error wrong type on purpose;
    cache.writeMetadata(Browser.CHROME, 'metadata');
    assert.throws(() => {
      return cache.readMetadata(Browser.CHROME);
    }, new Error(`.metadata is not an object`));
  });

  it('writes and reads .metadata', async function () {
    cache.writeMetadata(Browser.CHROME, {
      aliases: {
        canary: '123.0.0.0',
      },
    });
    assert.deepStrictEqual(cache.readMetadata(Browser.CHROME), {
      aliases: {
        canary: '123.0.0.0',
      },
    });

    assert.deepStrictEqual(
      cache.resolveAlias(Browser.CHROME, 'canary'),
      '123.0.0.0',
    );
  });

  it('ignores downloaded archives when listing installed browsers', () => {
    const firefox = cache.browserRoot(Browser.FIREFOX);
    fs.mkdirSync(path.join(firefox, 'mac_arm-stable_128.0'), {recursive: true});
    fs.writeFileSync(path.join(firefox, 'stable_129.0-Firefox 129.0.dmg'), '');

    const installed = cache.getInstalledBrowsers();
    assert.strictEqual(installed.length, 1);
    assert.strictEqual(installed[0]?.buildId, 'stable_128.0');
  });

  it('lists the full build ID when it contains hyphens', () => {
    const buildId = '123.0.0-beta-2';
    const dir = cache.installationDir(
      Browser.CHROME,
      BrowserPlatform.LINUX,
      buildId,
    );
    fs.mkdirSync(dir, {recursive: true});
    fs.mkdirSync(
      path.join(cache.browserRoot(Browser.CHROME), '.install-tmp-ab12cd'),
    );

    const installed = cache.getInstalledBrowsers();
    assert.strictEqual(installed.length, 1);
    assert.strictEqual(installed[0]?.buildId, buildId);
    assert.strictEqual(installed[0]?.platform, BrowserPlatform.LINUX);
    assert.strictEqual(installed[0]?.path, dir);
  });

  it('resolves latest', async function () {
    cache.writeMetadata(Browser.CHROME, {
      aliases: {
        canary: '115.0.5789',
        stable: '114.0.5789',
      },
    });

    assert.deepStrictEqual(
      cache.resolveAlias(Browser.CHROME, 'latest'),
      '115.0.5789',
    );
  });

  it('computeExecutablePath does not modify the options', () => {
    cache.computeExecutablePath(
      Object.freeze({
        browser: Browser.CHROME,
        buildId: '123',
        cacheDir: tmpDir,
      }),
    );
  });

  it('prevents path traversal in installationDir and uninstall', () => {
    const siblingDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'puppeteer-browsers-sibling'),
    );
    try {
      const traversalBuildId = `../../../../${path.relative('/', siblingDir)}`;
      assert.throws(() => {
        cache.installationDir(
          Browser.CHROME,
          BrowserPlatform.LINUX,
          traversalBuildId,
        );
      }, /Invalid buildId/);

      assert.throws(() => {
        cache.installationDir(
          Browser.CHROME,
          BrowserPlatform.LINUX,
          '../.metadata',
        );
      }, /Invalid buildId/);

      assert.throws(() => {
        cache.uninstall(
          Browser.CHROME,
          BrowserPlatform.LINUX,
          traversalBuildId,
        );
      }, /Invalid buildId/);

      assert.strictEqual(fs.existsSync(siblingDir), true);
    } finally {
      fs.rmSync(siblingDir, {recursive: true, force: true});
    }
  });

  it('rejects a stored executablePath that escapes the installation dir', () => {
    for (const executablePath of [
      '../../../../tmp/evil-binary',
      '../linux-999/evil',
      '/tmp/evil-binary',
      '',
      '.',
    ]) {
      cache.writeMetadata(Browser.CHROME, {
        aliases: {},
        executablePaths: {'linux-123': executablePath},
      });
      assert.throws(() => {
        cache.computeExecutablePath({
          browser: Browser.CHROME,
          platform: BrowserPlatform.LINUX,
          buildId: '123',
        });
      }, /Invalid executablePath/);
      assert.throws(() => {
        cache.writeExecutablePath(
          Browser.CHROME,
          BrowserPlatform.LINUX,
          '123',
          executablePath,
        );
      }, /Invalid executablePath/);
    }
  });

  it('rejects Windows absolute stored executablePaths', () => {
    for (const executablePath of [
      'C:\\evil\\chrome.exe',
      'C:/evil/chrome.exe',
      '\\\\server\\share\\chrome.exe',
    ]) {
      cache.writeMetadata(Browser.CHROME, {
        aliases: {},
        executablePaths: {'linux-123': executablePath},
      });
      assert.throws(() => {
        cache.computeExecutablePath({
          browser: Browser.CHROME,
          platform: BrowserPlatform.LINUX,
          buildId: '123',
        });
      }, /Invalid executablePath/);
      assert.throws(() => {
        cache.writeExecutablePath(
          Browser.CHROME,
          BrowserPlatform.LINUX,
          '123',
          executablePath,
        );
      }, /Invalid executablePath/);
    }
  });

  it('rejects non-string stored executablePaths', () => {
    for (const executablePath of [123, true, {path: 'chrome'}]) {
      cache.writeMetadata(Browser.CHROME, {
        aliases: {},
        executablePaths: {
          'linux-123': executablePath as unknown as string,
        },
      });
      assert.throws(() => {
        cache.computeExecutablePath({
          browser: Browser.CHROME,
          platform: BrowserPlatform.LINUX,
          buildId: '123',
        });
      }, /Invalid executablePath/);
      assert.throws(() => {
        cache.writeExecutablePath(
          Browser.CHROME,
          BrowserPlatform.LINUX,
          '123',
          executablePath as unknown as string,
        );
      }, /Invalid executablePath/);
    }
  });

  it('preserves a relative Cache root in the resolved executablePath', () => {
    const relativeRoot = path.relative(process.cwd(), tmpDir);
    assert.strictEqual(path.isAbsolute(relativeRoot), false);
    const relativeCache = new Cache(relativeRoot);
    relativeCache.writeExecutablePath(
      Browser.CHROME,
      BrowserPlatform.LINUX,
      '123',
      path.join('chrome-linux', 'chrome'),
    );
    const executablePath = relativeCache.computeExecutablePath({
      browser: Browser.CHROME,
      platform: BrowserPlatform.LINUX,
      buildId: '123',
    });
    assert.strictEqual(path.isAbsolute(executablePath), false);
    assert.strictEqual(
      executablePath,
      path.join(
        relativeCache.installationDir(
          Browser.CHROME,
          BrowserPlatform.LINUX,
          '123',
        ),
        'chrome-linux',
        'chrome',
      ),
    );
  });

  it('resolves a stored executablePath inside the installation dir', () => {
    cache.writeExecutablePath(
      Browser.CHROME,
      BrowserPlatform.LINUX,
      '123',
      path.join('chrome-linux', 'chrome'),
    );
    assert.strictEqual(
      cache.computeExecutablePath({
        browser: Browser.CHROME,
        platform: BrowserPlatform.LINUX,
        buildId: '123',
      }),
      path.join(
        cache.installationDir(Browser.CHROME, BrowserPlatform.LINUX, '123'),
        'chrome-linux',
        'chrome',
      ),
    );
  });
});
