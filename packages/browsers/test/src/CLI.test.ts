/**
 * @license
 * Copyright 2025 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'node:assert';
import fs from 'node:fs';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type * as readline from 'node:readline';

import sinon from 'sinon';

import {Cache} from '../../lib/Cache.js';
import {CLI} from '../../lib/CLI.js';
import {
  Browser,
  computeExecutablePath,
  detectBrowserPlatform,
} from '../../lib/main.js';

import {
  createMockedReadlineInterface,
  setupTestServer,
  getServerUrl,
} from './utils.js';
import {testChromeBuildId} from './versions.js';

describe('CLI', function () {
  this.timeout(90000);

  setupTestServer();

  let tmpDir = '/tmp/puppeteer-browsers-test';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'puppeteer-browsers-test'));
  });

  afterEach(async () => {
    await new CLI(tmpDir, createMockedReadlineInterface('yes')).run([
      'npx',
      '@puppeteer/browsers',
      'clear',
      `--path=${tmpDir}`,
      `--base-url=${getServerUrl()}`,
    ]);
  });

  it('should throw an error if an invalid system browser channel is provided', async () => {
    let error: Error | undefined;

    // Yargs may log the error and we want to capture it through thrown errors
    const originalConsoleError = console.error;
    console.error = () => {};
    const originalExit = process.exit;
    try {
      (process as any).exit = (code: number) => {
        throw new Error(`process.exit called with ${code}`);
      };
      await new CLI(tmpDir).run([
        'npx',
        '@puppeteer/browsers',
        'launch',
        'chrome@invalid-channel',
        `--path=${tmpDir}`,
        '--system',
      ]);
    } catch (err) {
      error = err as Error;
    } finally {
      console.error = originalConsoleError;
      process.exit = originalExit;
    }
    assert.ok(error, 'Expected an error to be thrown');
    assert.ok(error.message.includes('Invalid Chrome channel'));
  });

  it('should pass argument to binary', async () => {
    if (os.platform() === 'win32') {
      // Windows executable behaves differently
      // it does not respect the `--version` flag
      // and spawns the browser directly
      return;
    }
    await new CLI(tmpDir).run([
      'npx',
      '@puppeteer/browsers',
      'install',
      `chrome@${testChromeBuildId}`,
      `--path=${tmpDir}`,
      `--base-url=${getServerUrl()}`,
    ]);

    const logs: string[] = [];
    const output = Promise.withResolvers<void>();
    const timeout = setTimeout(output.reject, 10000);

    const originalStdoutWrite = process.stdout.write.bind(process.stdout);

    process.stdout.write = chunk => {
      logs.push(chunk.toString());
      if (
        logs
          .join(' ')
          .includes(`Google Chrome for Testing ${testChromeBuildId}`)
      ) {
        output.resolve();
      }
      return true;
    };

    try {
      await new CLI(tmpDir).run([
        'npx',
        '@puppeteer/browsers',
        'launch',
        `chrome@${testChromeBuildId}`,
        `--path=${tmpDir}`,
        '--dumpio',
        '--',
        '--version',
      ]);

      await output.promise;
    } catch {
      throw new Error(JSON.stringify(logs));
    } finally {
      clearTimeout(timeout);
      process.stdout.write = originalStdoutWrite;
    }
  });

  it('should format output', async () => {
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (message: string) => {
      logs.push(message);
    };

    try {
      await new CLI(tmpDir).run([
        'npx',
        '@puppeteer/browsers',
        'install',
        `chrome@${testChromeBuildId}`,
        `--path=${tmpDir}`,
        `--base-url=${getServerUrl()}`,
        '--format={{path}}@{{buildId}}@{{browser}}',
      ]);
    } finally {
      console.log = originalLog;
    }

    const found = logs
      .find(log => {
        return log.includes('chrome');
      })
      ?.split('@');

    assert(found, `No match found in ${JSON.stringify(logs)}`);

    assert(found[0]?.startsWith(tmpDir), `Expected path to include tmpdir`);
    assert.strictEqual(
      found[1],
      testChromeBuildId,
      'Expected buildId to match',
    );
    assert.strictEqual(found[2], 'chrome', 'Expected browser to match');
  });

  it('should not interpret replacement patterns in formatted values', async () => {
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (message: string) => {
      logs.push(message);
    };
    const cacheDir = path.join(tmpDir, '$&{{buildId}}');

    try {
      await new CLI(tmpDir).run([
        'npx',
        '@puppeteer/browsers',
        'install',
        `chrome@${testChromeBuildId}`,
        `--path=${cacheDir}`,
        `--base-url=${getServerUrl()}`,
        '--format={{path}}@{{buildId}}',
      ]);
    } finally {
      console.log = originalLog;
    }

    const expectedExecutablePath = computeExecutablePath({
      browser: Browser.CHROME,
      buildId: testChromeBuildId,
      cacheDir,
      platform: detectBrowserPlatform()!,
    });
    const log = logs.find(log => {
      return log.includes(testChromeBuildId);
    });
    assert.strictEqual(log, `${expectedExecutablePath}@${testChromeBuildId}`);
  });

  it('should reject unknown commands', async () => {
    const output = await runAndCaptureFailure(new CLI(tmpDir), [
      'npx',
      '@puppeteer/browsers',
      'instal',
      `chrome@${testChromeBuildId}`,
    ]);

    assert.ok(
      output.includes('Unknown command') && output.includes('instal'),
      `Expected an unknown command error but got "${output}"`,
    );
  });

  it('should reject unknown commands behind a prefix command', async () => {
    const output = await runAndCaptureFailure(
      new CLI({
        cachePath: tmpDir,
        scriptName: 'puppeteer',
        prefixCommand: {cmd: 'browsers', description: 'Manage browsers'},
      }),
      ['npx', 'puppeteer', 'browsers', 'instal', `chrome@${testChromeBuildId}`],
    );

    assert.ok(
      output.includes('Unknown command') && output.includes('instal'),
      `Expected an unknown command error but got "${output}"`,
    );
  });

  it('should name its own clear command when an installation is incomplete', async () => {
    fs.mkdirSync(path.join(tmpDir, 'chrome', `linux-${testChromeBuildId}`), {
      recursive: true,
    });

    const output = await runAndCaptureFailure(
      new CLI({
        cachePath: tmpDir,
        scriptName: 'puppeteer',
        prefixCommand: {cmd: 'browsers', description: 'Manage browsers'},
      }),
      [
        'npx',
        'puppeteer',
        'browsers',
        'install',
        `chrome@${testChromeBuildId}`,
        `--path=${tmpDir}`,
        '--platform=linux',
        `--base-url=${getServerUrl()}`,
      ],
    );

    assert.ok(
      output.includes('npx puppeteer browsers clear'),
      `Expected the output to contain "npx puppeteer browsers clear" but got "${output}"`,
    );
  });

  it('should not name its clear command for other install failures', async () => {
    const output = await runAndCaptureFailure(new CLI(tmpDir), [
      'npx',
      '@puppeteer/browsers',
      'install',
      `chrome@${testChromeBuildId}`,
      `--path=${tmpDir}`,
      '--platform=linux',
      '--base-url=http://localhost:1',
    ]);

    assert.ok(
      !output.includes('empty the whole browser cache'),
      `Expected the output to not mention the clear command but got "${output}"`,
    );
  });

  it('proves that --retry reaches the download', async () => {
    let requestCount = 0;
    const server = http.createServer((_req, res) => {
      requestCount++;
      res.writeHead(500);
      res.end('internal server error');
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as {port: number}).port;

    try {
      const output = await runAndCaptureFailure(new CLI(tmpDir), [
        'npx',
        '@puppeteer/browsers',
        'install',
        `chrome@${testChromeBuildId}`,
        `--path=${tmpDir}`,
        '--platform=linux',
        `--base-url=http://127.0.0.1:${port}`,
        '--retry=1',
      ]);

      assert.ok(
        output.includes('All providers failed'),
        `Expected failure from server error, got: "${output}"`,
      );
      assert.strictEqual(
        requestCount,
        2,
        `Expected 2 attempts (1 initial + 1 retry), got ${requestCount}`,
      );
    } finally {
      await new Promise<void>(resolve => {
        server.close(() => {
          return resolve();
        });
      });
    }
  });

  it('should download pinned browsers from their downloadBaseUrl unless --base-url is set', async () => {
    const requests: string[] = [];
    const server = http.createServer((req, res) => {
      requests.push(req.url!);
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const serverUrl = `http://127.0.0.1:${(server.address() as {port: number}).port}`;
    const cli = new CLI({
      cachePath: tmpDir,
      allowCachePathOverride: false,
      pinnedBrowsers: {
        [Browser.CHROME]: {
          buildId: testChromeBuildId,
          skipDownload: false,
          downloadBaseUrl: `${serverUrl}/pinned`,
        },
      },
    });
    const install = ['npx', 'puppeteer', 'install', '--platform=linux'];

    try {
      await runAndCaptureFailure(cli, install);
      await runAndCaptureFailure(cli, [...install, 'chrome']);
      await runAndCaptureFailure(cli, [
        ...install,
        'chrome',
        `--base-url=${serverUrl}/flag`,
      ]);

      const archive = `${testChromeBuildId}/linux64/chrome-linux64.zip`;
      assert.deepStrictEqual(requests, [
        `/pinned/${archive}`,
        `/pinned/${archive}`,
        `/flag/${archive}`,
      ]);
    } finally {
      await new Promise<void>(resolve => {
        server.close(() => {
          return resolve();
        });
      });
    }
  });

  it('rejects invalid --retry option values', async () => {
    const outputNaN = await runAndCaptureFailure(new CLI(tmpDir), [
      'npx',
      '@puppeteer/browsers',
      'install',
      `chrome@${testChromeBuildId}`,
      `--path=${tmpDir}`,
      '--platform=linux',
      '--retry=abc',
    ]);
    assert.ok(
      outputNaN.includes(
        'Invalid --retry value: must be a non-negative integer',
      ),
      `Expected validation error, got: "${outputNaN}"`,
    );

    const outputNegative = await runAndCaptureFailure(new CLI(tmpDir), [
      'npx',
      '@puppeteer/browsers',
      'install',
      `chrome@${testChromeBuildId}`,
      `--path=${tmpDir}`,
      '--platform=linux',
      '--retry=-1',
    ]);
    assert.ok(
      outputNegative.includes(
        'Invalid --retry value: must be a non-negative integer',
      ),
      `Expected validation error, got: "${outputNegative}"`,
    );
  });

  async function clearKeepingOne(): Promise<void> {
    for (const buildId of ['126.0.6478.182', testChromeBuildId]) {
      fs.mkdirSync(path.join(tmpDir, 'chrome', `linux-${buildId}`), {
        recursive: true,
      });
    }
    // Answers synchronously, so `run` only resolves once `clear` is done.
    const rl = {
      question(_query: string, callback: (answer: string) => void) {
        callback('yes');
      },
      close() {},
    } as unknown as readline.Interface;
    await new CLI(tmpDir, rl).run([
      'npx',
      '@puppeteer/browsers',
      'clear',
      `--path=${tmpDir}`,
      '--keep=1',
    ]);
  }

  it('keeps the newest version with clear --keep', async () => {
    const log = sinon.stub(console, 'log');
    try {
      await clearKeepingOne();
    } finally {
      log.restore();
    }
    sinon.assert.calledWithExactly(
      log,
      'Removed chrome@126.0.6478.182 (linux)',
    );
    assert.deepStrictEqual(fs.readdirSync(path.join(tmpDir, 'chrome')), [
      `linux-${testChromeBuildId}`,
    ]);
  });

  it('exits with code 1 when clear --keep cannot remove a version', async () => {
    const uninstall = sinon.stub(Cache.prototype, 'uninstall');
    uninstall.throws(new Error('EBUSY'));
    const originalExitCode = process.exitCode;
    try {
      await clearKeepingOne();
      assert.strictEqual(process.exitCode, 1);
    } finally {
      uninstall.restore();
      process.exitCode = originalExitCode;
    }
  });

  it('rejects invalid --keep option values', async () => {
    for (const value of ['abc', '-1', '1.5']) {
      const output = await runAndCaptureFailure(
        new CLI(tmpDir, createMockedReadlineInterface('yes')),
        [
          'npx',
          '@puppeteer/browsers',
          'clear',
          `--path=${tmpDir}`,
          `--keep=${value}`,
        ],
      );
      assert.ok(
        output.includes('Invalid --keep value: must be a non-negative integer'),
        `Expected validation error for --keep=${value}, got: "${output}"`,
      );
    }
  });
});

// Yargs logs the error and exits the process, so both have to be captured.
async function runAndCaptureFailure(cli: CLI, argv: string[]): Promise<string> {
  const logs: string[] = [];
  const originalConsoleError = console.error;
  const originalExit = process.exit;
  console.error = (message: unknown) => {
    logs.push(String(message));
  };
  try {
    (process as any).exit = (code: number) => {
      throw new Error(`process.exit called with ${code}`);
    };
    await cli.run(argv);
  } catch (err) {
    logs.push((err as Error).message);
  } finally {
    console.error = originalConsoleError;
    process.exit = originalExit;
  }
  return logs.join('\n');
}
