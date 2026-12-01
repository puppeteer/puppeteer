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

  describe('clearOld', () => {
    const {CHROME, CHROMEHEADLESSSHELL, CHROMIUM, FIREFOX} = Browser;
    const {LINUX, WIN64} = BrowserPlatform;

    function install(
      browser: Browser,
      platform: BrowserPlatform,
      ...buildIds: string[]
    ): void {
      for (const buildId of buildIds) {
        fs.mkdirSync(path.join(tmpDir, browser, `${platform}-${buildId}`), {
          recursive: true,
        });
      }
    }

    function installed(): string[] {
      return cache
        .getInstalledBrowsers()
        .map(browser => {
          return `${browser.browser}/${browser.platform}-${browser.buildId}`;
        })
        .sort();
    }

    it('keeps the newest versions of each browser and platform', () => {
      install(CHROME, LINUX, '123.0.0.1', '124.0.0.2', '123.5.0.3');
      install(CHROME, WIN64, '120.0.0.1', '121.0.0.2');
      install(CHROMEHEADLESSSHELL, LINUX, '119.0.0.1');
      cache.clearOld(1);
      assert.deepStrictEqual(installed(), [
        'chrome-headless-shell/linux-119.0.0.1',
        'chrome/linux-124.0.0.2',
        'chrome/win64-121.0.0.2',
      ]);
    });

    it('rejects an invalid keep and removes nothing below the limit', () => {
      install(CHROME, LINUX, '123.0.0.1');
      for (const keep of [-1, 1.5, Number.NaN]) {
        assert.throws(() => {
          return cache.clearOld(keep);
        }, /keep must be a non-negative integer/);
      }
      assert.deepStrictEqual(cache.clearOld(2), {removed: [], failed: []});
      assert.deepStrictEqual(installed(), ['chrome/linux-123.0.0.1']);
    });

    it('leaves versions the comparator cannot order untouched', () => {
      // Chromium compares revisions numerically, so a non-numeric one is not
      // orderable; Chrome's comparator rejects anything that is not a version.
      install(CHROMIUM, LINUX, '1000', '999', 'abc');
      install(CHROME, LINUX, '124.0.0.2', '123.0.0.1', 'junk');
      cache.clearOld(1);
      assert.deepStrictEqual(installed(), [
        'chrome/linux-124.0.0.2',
        'chrome/linux-junk',
        'chromium/linux-1000',
        'chromium/linux-abc',
      ]);
    });

    it('keeps the newest versions of each Firefox channel', () => {
      install(FIREFOX, LINUX, 'stable_132.0', 'stable_133.0');
      install(FIREFOX, LINUX, 'nightly_134.0a1', 'nightly_135.0a1');
      install(FIREFOX, LINUX, 'beta_134.0b9', 'beta_134.0b10');

      cache.clearOld(1);

      assert.deepStrictEqual(installed(), [
        'firefox/linux-beta_134.0b10',
        'firefox/linux-nightly_135.0a1',
        'firefox/linux-stable_133.0',
      ]);
    });

    it('carries on past a failed removal and keeps its metadata', () => {
      install(CHROME, LINUX, '123.0.0.1', '124.0.0.2', '125.0.0.3');
      cache.writeMetadata(CHROME, {
        aliases: {old: '123.0.0.1', older: '124.0.0.2'},
      });
      const busyDir = path.join(tmpDir, CHROME, `${LINUX}-123.0.0.1`);
      const rmSync = fs.rmSync;
      fs.rmSync = (target, options) => {
        if (path.resolve(String(target)) === path.resolve(busyDir)) {
          throw new Error('EBUSY: resource busy or locked');
        }
        return rmSync(target, options);
      };
      let result: ReturnType<Cache['clearOld']>;
      try {
        result = cache.clearOld(1);
      } finally {
        fs.rmSync = rmSync;
      }

      assert.deepStrictEqual(
        result.removed.map(browser => {
          return browser.buildId;
        }),
        ['124.0.0.2'],
      );
      assert.deepStrictEqual(
        result.failed.map(failure => {
          return failure.installed.buildId;
        }),
        ['123.0.0.1'],
      );
      assert.deepStrictEqual(installed(), [
        'chrome/linux-123.0.0.1',
        'chrome/linux-125.0.0.3',
      ]);
      // The removed build's alias is gone; the one that failed keeps its own.
      assert.deepStrictEqual(cache.readMetadata(CHROME), {
        aliases: {old: '123.0.0.1'},
      });
    });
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
});
