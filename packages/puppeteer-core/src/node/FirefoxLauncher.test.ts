/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import expect from 'expect';

import {FirefoxLauncher} from './FirefoxLauncher.js';
import type {PuppeteerNode} from './PuppeteerNode.js';

describe('FirefoxLauncher', function () {
  describe('getPreferences', function () {
    it('should return preferences for WebDriver BiDi', async () => {
      const prefs: Record<string, unknown> = FirefoxLauncher.getPreferences({
        test: 1,
      });
      expect(prefs['test']).toBe(1);
      expect(prefs['fission.bfcacheInParent']).toBe(undefined);
      expect(prefs['fission.webContentIsolationStrategy']).toBe(0);
    });
  });

  describe('launch', function () {
    it('should reject blocklist for the default Firefox WebDriver BiDi protocol', async () => {
      const launcher = new FirefoxLauncher({} as PuppeteerNode, () => {
        return undefined;
      });

      await expect(
        launcher.launch({
          blocklist: ['https://example.com/*'],
        }),
      ).rejects.toThrow(
        'blocklist and allowlist are only supported with the CDP protocol',
      );
    });

    it('should remove the temporary profile when pipe connections are rejected', async () => {
      const temporaryDirectory = mkdtempSync(
        join(tmpdir(), 'puppeteer-firefox-pipe-'),
      );
      const launcher = new FirefoxLauncher(
        {
          configuration: () => {
            return Promise.resolve({temporaryDirectory});
          },
        } as unknown as PuppeteerNode,
        () => {
          return undefined;
        },
      );

      await expect(
        launcher.launch({
          executablePath: process.execPath,
          args: ['--remote-debugging-pipe'],
        }),
      ).rejects.toThrow(
        'Pipe connections are not supported with Firefox and WebDriver BiDi',
      );

      expect(readdirSync(temporaryDirectory)).toEqual([]);
      rmSync(temporaryDirectory, {recursive: true, force: true});
    });
  });

  describe('launch without a browser', function () {
    for (const [name, executablePath, message] of [
      ['not found', join(tmpdir(), 'missing'), 'Browser was not found'],
      ['not specified', undefined, 'must be specified'],
    ] as const) {
      it(`should keep the user.js of a custom profile when the browser is ${name}`, async () => {
        const original = 'user_pref("browser.warnOnQuit", true);';
        const userDataDir = mkdtempSync(join(tmpdir(), 'puppeteer-firefox-'));
        writeFileSync(join(userDataDir, 'user.js'), original);
        const launcher = new FirefoxLauncher(
          {_isPuppeteerCore: true} as PuppeteerNode,
          () => {
            return undefined;
          },
        );

        await expect(
          launcher.launch({executablePath, userDataDir}),
        ).rejects.toThrow(message);

        expect(readdirSync(userDataDir)).toEqual(['user.js']);
        expect(readFileSync(join(userDataDir, 'user.js'), 'utf8')).toBe(
          original,
        );
        rmSync(userDataDir, {recursive: true, force: true});
      });
    }
  });

  describe('cleanUserDataDir', function () {
    it('should remove the user.js it created in a custom profile', async () => {
      const userDataDir = mkdtempSync(join(tmpdir(), 'puppeteer-firefox-'));
      const launcher = new FirefoxLauncher({} as PuppeteerNode, () => {
        return undefined;
      });

      const {isTempUserDataDir} = await launcher.computeLaunchArguments({
        executablePath: process.execPath,
        userDataDir,
      });
      expect(readdirSync(userDataDir)).toContain('user.js');

      await launcher.cleanUserDataDir(userDataDir, {isTemp: isTempUserDataDir});
      expect(readdirSync(userDataDir)).toEqual([]);
      rmSync(userDataDir, {recursive: true, force: true});
    });
  });
});
