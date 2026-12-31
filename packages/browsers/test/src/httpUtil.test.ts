/**
 * @license
 * Copyright 2025 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {createHash} from 'node:crypto';
import diagnosticsChannel from 'node:diagnostics_channel';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {downloadFile, getText, headHttpRequest} from '../../lib/httpUtil.js';

describe('downloadFile', function () {
  let tmpDir: string;
  let server: http.Server;
  let serverUrl: URL;

  const testContent = Buffer.from('test browser binary content');
  const correctHash = createHash('sha256').update(testContent).digest('hex');

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'puppeteer-httputil-test'));
    server = http.createServer((_req, res) => {
      res.writeHead(200, {'Content-Length': String(testContent.length)});
      res.end(testContent);
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as {port: number};
    serverUrl = new URL(`http://127.0.0.1:${address.port}/test`);
  });

  afterEach(async () => {
    await new Promise<void>(resolve => {
      server.close(() => {
        return resolve();
      });
    });
    try {
      fs.rmSync(tmpDir, {
        force: true,
        recursive: true,
        maxRetries: 10,
        retryDelay: 500,
      });
    } catch {}
  });

  it('downloads a file without hash verification', async () => {
    const destPath = path.join(tmpDir, 'download.bin');
    await downloadFile(serverUrl, destPath);
    assert.ok(fs.existsSync(destPath));
    assert.deepStrictEqual(fs.readFileSync(destPath), testContent);
  });

  for (const [name, getLocation, expectedPath] of [
    [
      'root-relative',
      () => {
        return '/file.bin';
      },
      '/file.bin',
    ],
    [
      'path-relative',
      () => {
        return 'file.bin';
      },
      '/downloads/file.bin',
    ],
    [
      'parent-relative',
      () => {
        return '../file.bin';
      },
      '/file.bin',
    ],
    [
      'query-relative',
      () => {
        return '?download=1';
      },
      '/downloads/start?download=1',
    ],
    [
      'absolute',
      (url: URL) => {
        return new URL('/file.bin', url).href;
      },
      '/file.bin',
    ],
    [
      'scheme-relative',
      (url: URL) => {
        return `//${url.host}/file.bin`;
      },
      '/file.bin',
    ],
  ] as const) {
    it(`downloads a file through ${name} redirects`, async () => {
      serverUrl = new URL('/downloads/start', serverUrl);
      const requests: string[] = [];
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        requests.push(req.url!);
        if (requests.length === 1) {
          res.writeHead(302, {Location: getLocation(serverUrl)});
          res.end();
          return;
        }
        res.writeHead(200, {'Content-Length': String(testContent.length)});
        res.end(testContent);
      });

      const destPath = path.join(tmpDir, 'download.bin');
      await downloadFile(serverUrl, destPath);
      assert.deepStrictEqual(requests, ['/downloads/start', expectedPath]);
      assert.deepStrictEqual(fs.readFileSync(destPath), testContent);
    });
  }

  it('resolves each redirect against the current request URL', async () => {
    const requests: string[] = [];
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      requests.push(req.url!);
      if (req.url === '/test') {
        res.writeHead(301, {Location: '/downloads/start'});
      } else if (req.url === '/downloads/start') {
        res.writeHead(307, {Location: 'file.bin?download=1'});
      } else {
        res.writeHead(200);
        res.end(testContent);
        return;
      }
      res.end();
    });

    assert.strictEqual(await getText(serverUrl), testContent.toString());
    assert.deepStrictEqual(requests, [
      '/test',
      '/downloads/start',
      '/downloads/file.bin?download=1',
    ]);
  });

  it('preserves the HEAD method through a relative redirect', async () => {
    const methods: string[] = [];
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      methods.push(req.method!);
      res.writeHead(req.url === '/test' ? 308 : 200, {
        Location: '/file.bin',
      });
      res.end();
    });

    assert.strictEqual(await headHttpRequest(serverUrl), true);
    assert.deepStrictEqual(methods, ['HEAD', 'HEAD']);
  });

  describe('when the redirect target is unreachable', () => {
    beforeEach(async () => {
      const closedServer = http.createServer();
      await new Promise<void>(resolve => {
        closedServer.listen(0, '127.0.0.1', resolve);
      });
      const {port} = closedServer.address() as {port: number};
      await new Promise<void>(resolve => {
        closedServer.close(() => {
          return resolve();
        });
      });
      server.removeAllListeners('request');
      server.on('request', (_req, res) => {
        res.writeHead(302, {Location: `http://127.0.0.1:${port}/file.bin`});
        res.end();
      });
    });

    it('rejects downloadFile', async () => {
      await assert.rejects(
        () => {
          return downloadFile(serverUrl, path.join(tmpDir, 'download.bin'));
        },
        {code: 'ECONNREFUSED'},
      );
    });

    it('rejects getText', async () => {
      await assert.rejects(
        () => {
          return getText(serverUrl);
        },
        {code: 'ECONNREFUSED'},
      );
    });

    it('resolves headHttpRequest to false', async () => {
      assert.strictEqual(await headHttpRequest(serverUrl), false);
    });
  });

  it('rejects a redirect loop instead of following it forever', async () => {
    let requests = 0;
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      requests++;
      res.writeHead(302, {Location: '/test'});
      res.end();
    });

    await assert.rejects(
      () => {
        return downloadFile(serverUrl, path.join(tmpDir, 'download.bin'));
      },
      {message: /Too many redirects/},
    );
    assert.strictEqual(requests, 21);
    assert.strictEqual(await headHttpRequest(serverUrl), false);
  });

  it('follows up to 20 redirects', async () => {
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      const hop = Number(new URL(req.url!, serverUrl).searchParams.get('hop'));
      if (hop < 20) {
        res.writeHead(302, {Location: `/test?hop=${hop + 1}`});
        res.end();
        return;
      }
      res.writeHead(200);
      res.end(testContent);
    });

    assert.strictEqual(await getText(serverUrl), testContent.toString());
  });

  it('keeps the keep-alive setting when following redirects', async () => {
    const connections: Array<string | undefined> = [];
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      connections.push(req.headers.connection);
      res.writeHead(req.url === '/test' ? 302 : 200, {Location: '/file.bin'});
      res.end();
    });

    assert.strictEqual(await headHttpRequest(serverUrl), true);
    assert.notStrictEqual(connections[1], 'keep-alive');
    assert.strictEqual(connections[0], connections[1]);
  });

  it('rejects when the redirect location is not a valid URL', async () => {
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res.writeHead(302, {Location: 'http://[invalid'});
      res.end();
    });

    await assert.rejects(
      () => {
        return getText(serverUrl);
      },
      {code: 'ERR_INVALID_URL'},
    );
  });

  it('rejects when the response ends before the content length is reached', async () => {
    await new Promise<void>(resolve => {
      server.close(() => {
        return resolve();
      });
    });
    server = http.createServer((_req, res) => {
      res.writeHead(200, {'Content-Length': String(testContent.length + 1)});
      res.write(testContent, () => {
        res.destroy();
      });
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as {port: number};
    serverUrl = new URL(`http://127.0.0.1:${address.port}/test`);

    const destPath = path.join(tmpDir, 'download.bin');
    await assert.rejects(
      () => {
        return downloadFile(serverUrl, destPath);
      },
      (error: Error & {cause?: unknown}) => {
        assert.match(
          error.message,
          /Download failed: expected \d+ bytes, received \d+ bytes/,
        );
        assert.ok(error.cause instanceof Error);
        return true;
      },
    );
    assert.ok(!fs.existsSync(destPath));
  });

  it('rejects getText when the connection closes before the response is complete', async () => {
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res.writeHead(200, {'Content-Length': String(testContent.length + 1)});
      res.write(testContent, () => {
        res.destroy();
      });
    });

    await assert.rejects(
      () => {
        return getText(serverUrl);
      },
      (error: Error & {cause?: unknown}) => {
        assert.strictEqual(
          error.message,
          `Failed to read text response from ${serverUrl}`,
        );
        assert.ok(error.cause instanceof Error);
        return true;
      },
    );
  });

  it('rejects getText when an incomplete response closes without an error', async () => {
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res.writeHead(200, {'Content-Length': String(testContent.length + 1)});
      res.write(testContent);
    });
    const channel = 'http.client.response.finish';
    const closeResponse = (message: unknown) => {
      const {response} = message as {response: http.IncomingMessage};
      response.once('data', () => {
        // Without an argument, destroy() emits `close` but not `error`.
        response.destroy();
      });
    };
    diagnosticsChannel.subscribe(channel, closeResponse);

    try {
      await assert.rejects(
        () => {
          return getText(serverUrl);
        },
        {message: `Failed to read text response from ${serverUrl}`},
      );
    } finally {
      diagnosticsChannel.unsubscribe(channel, closeResponse);
    }
  });

  it('closes the response when writing the file fails', async () => {
    await new Promise<void>(resolve => {
      server.close(() => {
        return resolve();
      });
    });
    let resolveResponseClosed!: () => void;
    const responseClosed = new Promise<void>(resolve => {
      resolveResponseClosed = resolve;
    });
    server = http.createServer((_req, res) => {
      res.on('close', resolveResponseClosed);
      res.writeHead(200, {'Content-Length': String(testContent.length + 1)});
      res.write(testContent);
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as {port: number};
    serverUrl = new URL(`http://127.0.0.1:${address.port}/test`);

    await assert.rejects(() => {
      return downloadFile(serverUrl, tmpDir);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(
            new Error('Response was not closed after the file write failed'),
          );
        }, 1000);
        void responseClosed.then(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } finally {
      server.closeAllConnections();
    }
  });

  it('downloads a file and resolves when the hash matches', async () => {
    const destPath = path.join(tmpDir, 'download.bin');
    await downloadFile(serverUrl, destPath, undefined, correctHash);
    assert.ok(fs.existsSync(destPath));
    assert.deepStrictEqual(fs.readFileSync(destPath), testContent);
  });

  it('rejects with an integrity error when the hash mismatches', async () => {
    const destPath = path.join(tmpDir, 'download.bin');
    const wrongHash = 'a'.repeat(64);
    await assert.rejects(
      () => {
        return downloadFile(serverUrl, destPath, undefined, wrongHash);
      },
      (err: Error) => {
        assert.ok(
          err.message.includes('Integrity check failed'),
          `Expected "Integrity check failed" in: ${err.message}`,
        );
        assert.ok(
          err.message.includes(wrongHash),
          `Expected wrong hash in error message`,
        );
        assert.ok(
          err.message.includes(correctHash),
          `Expected actual hash in error message`,
        );
        return true;
      },
    );
  });

  it('deletes the downloaded file when the hash mismatches', async () => {
    const destPath = path.join(tmpDir, 'download.bin');
    const wrongHash = 'b'.repeat(64);
    await assert.rejects(() => {
      return downloadFile(serverUrl, destPath, undefined, wrongHash);
    });
    assert.ok(
      !fs.existsSync(destPath),
      'File should be deleted after hash mismatch',
    );
  });

  it('accepts an uppercase expected hash', async () => {
    const destPath = path.join(tmpDir, 'download.bin');
    await downloadFile(
      serverUrl,
      destPath,
      undefined,
      correctHash.toUpperCase(),
    );
    assert.ok(fs.existsSync(destPath));
  });

  it('retries download when previous attempts fail', async () => {
    let attempts = 0;
    const retryServer = http.createServer((_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.writeHead(500);
        res.end('internal server error');
        return;
      }
      res.writeHead(200, {'Content-Length': String(testContent.length)});
      res.end(testContent);
    });
    await new Promise<void>(resolve => {
      retryServer.listen(0, '127.0.0.1', resolve);
    });
    const port = (retryServer.address() as {port: number}).port;
    const retryUrl = new URL(`http://127.0.0.1:${port}/retry-test`);
    const destPath = path.join(tmpDir, 'retry-download.bin');

    try {
      await downloadFile(retryUrl, destPath, undefined, undefined, 1, 0);
      assert.strictEqual(attempts, 2);
      assert.ok(fs.existsSync(destPath));
      assert.deepStrictEqual(fs.readFileSync(destPath), testContent);
    } finally {
      await new Promise<void>(resolve => {
        retryServer.close(() => {
          return resolve();
        });
      });
    }
  });

  it('retries download on connection reset', async () => {
    let connections = 0;
    const resetServer = http.createServer((_req, res) => {
      res.writeHead(200, {'Content-Length': String(testContent.length)});
      res.end(testContent);
    });
    resetServer.on('connection', socket => {
      connections++;
      if (connections === 1) {
        socket.destroy();
      }
    });
    await new Promise<void>(resolve => {
      resetServer.listen(0, '127.0.0.1', resolve);
    });
    const port = (resetServer.address() as {port: number}).port;
    const resetUrl = new URL(`http://127.0.0.1:${port}/reset-test`);
    const destPath = path.join(tmpDir, 'reset-download.bin');

    try {
      await downloadFile(resetUrl, destPath, undefined, undefined, 1, 0);
      assert.strictEqual(connections, 2);
      assert.ok(fs.existsSync(destPath));
      assert.deepStrictEqual(fs.readFileSync(destPath), testContent);
    } finally {
      await new Promise<void>(resolve => {
        resetServer.close(() => {
          return resolve();
        });
      });
    }
  });

  it('rejects when all retries are exhausted', async () => {
    let attempts = 0;
    const failServer = http.createServer((_req, res) => {
      attempts++;
      res.writeHead(500);
      res.end('fail');
    });
    await new Promise<void>(resolve => {
      failServer.listen(0, '127.0.0.1', resolve);
    });
    const port = (failServer.address() as {port: number}).port;
    const failUrl = new URL(`http://127.0.0.1:${port}/fail-test`);
    const destPath = path.join(tmpDir, 'fail-download.bin');

    try {
      await assert.rejects(
        () => {
          return downloadFile(failUrl, destPath, undefined, undefined, 2, 0);
        },
        (err: Error) => {
          assert.ok(err.message.includes('server returned code 500'));
          return true;
        },
      );
      assert.strictEqual(attempts, 3);
    } finally {
      await new Promise<void>(resolve => {
        failServer.close(() => {
          return resolve();
        });
      });
    }
  });

  it('does not retry non-transient failures such as HTTP 404', async () => {
    let attempts = 0;
    const notFoundServer = http.createServer((_req, res) => {
      attempts++;
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>(resolve => {
      notFoundServer.listen(0, '127.0.0.1', resolve);
    });
    const port = (notFoundServer.address() as {port: number}).port;
    const notFoundUrl = new URL(`http://127.0.0.1:${port}/not-found-test`);
    const destPath = path.join(tmpDir, 'not-found-download.bin');

    try {
      await assert.rejects(
        () => {
          return downloadFile(
            notFoundUrl,
            destPath,
            undefined,
            undefined,
            3,
            0,
          );
        },
        (err: Error) => {
          assert.ok(err.message.includes('server returned code 404'));
          return true;
        },
      );
      assert.strictEqual(attempts, 1);
    } finally {
      await new Promise<void>(resolve => {
        notFoundServer.close(() => {
          return resolve();
        });
      });
    }
  });

  it('does not retry when retry is omitted or zero', async () => {
    let attempts = 0;
    const singleServer = http.createServer((_req, res) => {
      attempts++;
      res.writeHead(500);
      res.end('fail');
    });
    await new Promise<void>(resolve => {
      singleServer.listen(0, '127.0.0.1', resolve);
    });
    const port = (singleServer.address() as {port: number}).port;
    const singleUrl = new URL(`http://127.0.0.1:${port}/single-test`);
    const destPath = path.join(tmpDir, 'single-download.bin');

    try {
      await assert.rejects(() => {
        return downloadFile(singleUrl, destPath);
      });
      assert.strictEqual(attempts, 1);
    } finally {
      await new Promise<void>(resolve => {
        singleServer.close(() => {
          return resolve();
        });
      });
    }
  });
});
