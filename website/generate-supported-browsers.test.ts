/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  type BrowserVersions,
  deduplicateBrowserVersions,
  generateSupportedBrowsersTable,
  getLastMaintainedVersion,
} from './generate-supported-browsers.ts';

void describe('generate-supported-browsers', () => {
  void describe('deduplicateBrowserVersions', () => {
    void it('returns empty array when input is empty', () => {
      assert.deepStrictEqual(deduplicateBrowserVersions([]), []);
    });

    void it('returns single entry when input has 1 entry', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.0.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
      ];
      assert.deepStrictEqual(deduplicateBrowserVersions(versions), versions);
    });

    void it('deduplicates consecutive releases with identical browser pins', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.9.0', {chrome: '152.0.7977.54', firefox: 'stable_154.0'}],
        ['v25.8.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.7.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.6.0', {chrome: '151.0.7922.77', firefox: 'stable_153.0.3'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v25.9.0', {chrome: '152.0.7977.54', firefox: 'stable_154.0'}],
        ['v25.7.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.6.0', {chrome: '151.0.7922.77', firefox: 'stable_153.0.3'}],
      ]);
    });

    void it('keeps the earliest release when the latest release matches the prior release pins', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.8.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.7.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.6.0', {chrome: '151.0.7922.77', firefox: 'stable_153.0.3'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v25.7.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.6.0', {chrome: '151.0.7922.77', firefox: 'stable_153.0.3'}],
      ]);
    });

    void it('deduplicates multiple consecutive releases with same pins', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.1.0', {chrome: '149.0.7827.22', firefox: 'stable_151.0'}],
        ['v25.0.4', {chrome: '148.0.7778.167', firefox: 'stable_150.0.3'}],
        ['v25.0.3', {chrome: '148.0.7778.167', firefox: 'stable_150.0.3'}],
        ['v25.0.2', {chrome: '148.0.7778.167', firefox: 'stable_150.0.3'}],
        ['v25.0.1', {chrome: '148.0.7778.167', firefox: 'stable_150.0.3'}],
        ['v25.0.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v25.1.0', {chrome: '149.0.7827.22', firefox: 'stable_151.0'}],
        ['v25.0.1', {chrome: '148.0.7778.167', firefox: 'stable_150.0.3'}],
        ['v25.0.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
      ]);
    });

    void it('smoothly transitions across pre-v25 boundary when pins match', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.1.0', {chrome: '149.0.7827.22', firefox: 'stable_151.0'}],
        ['v25.0.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.1'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v25.1.0', {chrome: '149.0.7827.22', firefox: 'stable_151.0'}],
        ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.1'}],
      ]);
    });

    void it('smoothly transitions across pre-v25 boundary when v25.0.0 is the latest release', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.0.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.1'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.1'}],
      ]);
    });

    void it('retains entry when only Chrome changes', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v24.42.0', {chrome: '147.0.7727.57', firefox: 'stable_149.0.2'}],
        ['v24.41.0', {chrome: '147.0.7727.56', firefox: 'stable_149.0.2'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v24.42.0', {chrome: '147.0.7727.57', firefox: 'stable_149.0.2'}],
        ['v24.41.0', {chrome: '147.0.7727.56', firefox: 'stable_149.0.2'}],
      ]);
    });

    void it('retains entry when only Firefox changes', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.1'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ['v24.43.0', {chrome: '148.0.7778.97', firefox: 'stable_150.0.1'}],
      ]);
    });

    void it('retains only the earliest version when all versions have identical pins', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.2.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.1.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.0.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v25.0.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
      ]);
    });

    void it('retains the earliest version in the top run when top N versions share the same pins', () => {
      const versions: Array<[string, BrowserVersions]> = [
        ['v25.3.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.2.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.1.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.0.0', {chrome: '151.0.7922.77', firefox: 'stable_153.0.3'}],
      ];

      const deduplicated = deduplicateBrowserVersions(versions);
      assert.deepStrictEqual(deduplicated, [
        ['v25.1.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ['v25.0.0', {chrome: '151.0.7922.77', firefox: 'stable_153.0.3'}],
      ]);
    });
  });

  void describe('getLastMaintainedVersion', () => {
    void it('finds the last maintained version correctly with deduplicated data', () => {
      const versionData = {
        versions: [
          ['v25.9.0', {chrome: '152.0.7977.54', firefox: 'stable_154.0'}],
          ['v25.7.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
          ['v25.6.0', {chrome: '151.0.7922.77', firefox: 'stable_153.0.3'}],
          ['v25.3.0', {chrome: '150.0.7871.24', firefox: 'stable_152.0.4'}],
          ['v25.1.0', {chrome: '149.0.7827.22', firefox: 'stable_151.0'}],
          ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
        ] as Array<[string, BrowserVersions]>,
      };

      const result = getLastMaintainedVersion(versionData);
      assert.deepStrictEqual(result, [
        'v25.1.0',
        {chrome: '149.0.7827.22', firefox: 'stable_151.0'},
      ]);
    });

    void it('returns undefined when no matching major version is found', () => {
      const versionData = {
        versions: [
          ['v25.9.0', {chrome: '152.0.7977.54', firefox: 'stable_154.0'}],
          ['v25.7.0', {chrome: '152.0.7977.42', firefox: 'stable_153.0.4'}],
        ] as Array<[string, BrowserVersions]>,
      };

      const result = getLastMaintainedVersion(versionData);
      assert.strictEqual(result, undefined);
    });

    void it('returns undefined for empty versions', () => {
      assert.strictEqual(getLastMaintainedVersion({versions: []}), undefined);
    });
  });

  void describe('generateSupportedBrowsersTable', () => {
    void it('generates table with markdown links', () => {
      const versionData = {
        versions: [
          ['v25.9.0', {chrome: '152.0.7977.54', firefox: 'stable_154.0'}],
          ['v24.43.1', {chrome: '148.0.7778.97', firefox: 'stable_150.0.2'}],
          ['v22.15.0', {chrome: '127.0.6533.88', firefox: 'latest'}],
          ['v1.20.0', {chrome: '78.0.3882.0', firefox: 'latest'}],
        ] as Array<[string, BrowserVersions]>,
      };

      const table = generateSupportedBrowsersTable(versionData);
      assert.ok(
        table.includes(
          '| [Puppeteer v25.9.0](https://github.com/puppeteer/puppeteer/blob/puppeteer-v25.9.0/docs/api/index.md) | [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing/) 152.0.7977.54 | [Firefox](https://www.mozilla.org/en-US/firefox/) 154.0 |',
        ),
      );
      assert.ok(table.includes('Firefox Nightly (at the time)'));
      assert.ok(table.includes('Firefox not supported'));
    });
  });
});
