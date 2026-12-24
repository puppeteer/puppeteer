/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {createSocket} from 'node:dgram';
import {createServer, type AddressInfo, type Socket} from 'node:net';

import type {TestServer} from '@pptr/testserver';
import expect from 'expect';
import puppeteer from 'puppeteer/internal/puppeteer.js';
import type {Page} from 'puppeteer-core/internal/api/Page.js';
import type {WebWorker} from 'puppeteer-core/internal/api/WebWorker.js';

import {
  launch,
  setupSeparateTestBrowserHooks,
  getTestState,
  setupTestBrowserHooks,
} from '../mocha-utils.js';
import {attachFrame, html, waitEvent} from '../utils.js';

/**
 * Starts a shared worker from a blob URL and returns a function that makes the
 * worker fetch the given URL. The fetch uses `no-cors` mode so that
 * cross-origin requests succeed unless they are blocked. It resolves to `null`
 * when the fetch succeeded and to the error message otherwise.
 */
async function startSharedWorker(page: Page) {
  await page.evaluate(() => {
    const source = `onconnect = event => {
      const port = event.ports[0];
      port.onmessage = async message => {
        try {
          await fetch(message.data, {mode: 'no-cors'});
          port.postMessage(null);
        } catch (error) {
          port.postMessage(error.message);
        }
      };
    };`;
    const worker = new SharedWorker(
      URL.createObjectURL(new Blob([source], {type: 'text/javascript'})),
    );
    (window as any).sharedWorkerFetch = (url: string) => {
      return new Promise<string | null>(resolve => {
        worker.port.onmessage = event => {
          resolve(event.data);
        };
        worker.port.postMessage(url);
      });
    };
  });
  return async (url: string): Promise<string | null> => {
    return await page.evaluate(url => {
      return (window as any).sharedWorkerFetch(url) as Promise<string | null>;
    }, url);
  };
}

/**
 * The time to wait for traffic before the test concludes that the browser did
 * not send any. Tests that expect traffic do not use this timeout. They wait
 * until the test times out.
 */
const NO_TRAFFIC_TIMEOUT = 2000;

/**
 * Opens a UDP socket or a TCP server on `127.0.0.1`. WebTransport (QUIC), STUN
 * and TURN send UDP packets or open TCP connections, so the listener shows if
 * the browser started a connection. The listener does not reply.
 */
async function listenForTraffic(protocol: 'udp' | 'tcp') {
  let port: number;
  let close: () => Promise<void>;
  let onTraffic!: (value: true) => void;
  const firstTraffic = new Promise<true>(resolve => {
    onTraffic = resolve;
  });

  if (protocol === 'udp') {
    const socket = createSocket('udp4');
    socket.once('message', () => {
      onTraffic(true);
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(0, '127.0.0.1', resolve);
    });
    port = socket.address().port;
    close = async () => {
      await new Promise<void>(resolve => {
        socket.close(resolve);
      });
    };
  } else {
    const sockets = new Set<Socket>();
    const server = createServer(socket => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.once('close', () => {
        sockets.delete(socket);
      });
      onTraffic(true);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    port = (server.address() as AddressInfo).port;
    close = async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve();
        });
      });
    };
  }

  return {
    port,
    /**
     * Resolves to `true` when the listener receives a UDP packet or a TCP
     * connection and to `false` if nothing arrives before the timeout. Without
     * a timeout, it waits until traffic arrives.
     */
    async receivedTraffic(timeout?: number): Promise<boolean> {
      if (timeout === undefined) {
        return await firstTraffic;
      }
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<false>(resolve => {
        timer = setTimeout(() => {
          resolve(false);
        }, timeout);
      });
      try {
        return await Promise.race([firstTraffic, timedOut]);
      } finally {
        clearTimeout(timer);
      }
    },
    close,
  };
}

/**
 * Starts a WebTransport connection to the given URL. The function does not
 * wait for the connection because no WebTransport server listens on the URL.
 */
async function startWebTransport(page: Page, url: string): Promise<void> {
  await page.evaluate(url => {
    const transport = new WebTransport(url);
    transport.ready.catch(() => {});
    transport.closed.catch(() => {});
    (window as any).transport = transport;
  }, url);
}

/**
 * Starts ICE candidate gathering on a peer connection that uses the given ICE
 * server. The function does not wait for the gathering to complete.
 */
async function startIceGathering(page: Page, urls: string): Promise<void> {
  await page.evaluate(async urls => {
    const connection = new RTCPeerConnection({
      iceServers: [{urls, username: 'user', credential: 'password'}],
    });
    connection.createDataChannel('test');
    await connection.setLocalDescription(await connection.createOffer());
    (window as any).connection = connection;
  }, urls);
}

/**
 * Connects two peer connections in the page with a data channel. The peers
 * use only host candidates. It resolves to `true` when the data channel opens
 * and to `false` if the channel does not open before the timeout. Without a
 * timeout, it waits until the channel opens.
 *
 * The function grants the microphone permission to the page origin. Without a
 * media permission, Chrome replaces the host IP addresses in the candidates
 * with mDNS names. Some machines cannot resolve these names, and then the
 * peers do not connect even without network restrictions.
 */
async function connectWebRtcPeers(
  page: Page,
  timeout?: number,
): Promise<boolean> {
  await page.browserContext().setPermission(new URL(page.url()).origin, {
    permission: {name: 'microphone'},
    state: 'granted',
  });
  return await page.evaluate(async timeout => {
    const local = new RTCPeerConnection();
    const remote = new RTCPeerConnection();
    local.onicecandidate = event => {
      if (event.candidate) {
        void remote.addIceCandidate(event.candidate);
      }
    };
    remote.onicecandidate = event => {
      if (event.candidate) {
        void local.addIceCandidate(event.candidate);
      }
    };
    const channel = local.createDataChannel('test');
    const opened = new Promise<boolean>(resolve => {
      channel.onopen = () => {
        resolve(true);
      };
      if (timeout !== undefined) {
        setTimeout(() => {
          resolve(false);
        }, timeout);
      }
    });
    await local.setLocalDescription(await local.createOffer());
    await remote.setRemoteDescription(local.localDescription!);
    await remote.setLocalDescription(await remote.createAnswer());
    await local.setRemoteDescription(remote.localDescription!);
    try {
      return await opened;
    } finally {
      local.close();
      remote.close();
    }
  }, timeout);
}

/**
 * The traffic types that do not use HTTP or WebSocket. Each type sends its
 * traffic to a listener on `127.0.0.1`.
 */
const NON_HTTP_TRAFFIC: Array<{
  name: string;
  protocol: 'udp' | 'tcp';
  start: (page: Page, port: number) => Promise<void>;
}> = [
  {
    name: 'WebTransport packets',
    protocol: 'udp',
    start: (page, port) => {
      return startWebTransport(page, `https://127.0.0.1:${port}/webtransport`);
    },
  },
  {
    name: 'WebRTC STUN requests',
    protocol: 'udp',
    start: (page, port) => {
      return startIceGathering(page, `stun:127.0.0.1:${port}`);
    },
  },
  {
    name: 'WebRTC TURN requests over UDP',
    protocol: 'udp',
    start: (page, port) => {
      return startIceGathering(page, `turn:127.0.0.1:${port}?transport=udp`);
    },
  },
  {
    name: 'WebRTC TURN requests over TCP',
    protocol: 'tcp',
    start: (page, port) => {
      return startIceGathering(page, `turn:127.0.0.1:${port}?transport=tcp`);
    },
  },
];

/**
 * Starts the given traffic type from the page. It resolves to `true` when the
 * traffic arrives at a listener on `127.0.0.1` and to `false` if nothing
 * arrives before the timeout. Without a timeout, it waits until traffic
 * arrives.
 */
async function sendsTraffic(
  page: Page,
  traffic: (typeof NON_HTTP_TRAFFIC)[number],
  timeout?: number,
): Promise<boolean> {
  const listener = await listenForTraffic(traffic.protocol);
  try {
    await traffic.start(page, listener.port);
    return await listener.receivedTraffic(timeout);
  } finally {
    await listener.close();
  }
}

/**
 * Opens a WebSocket connection to the given URL from a page or a worker. The
 * test server sends a message to each WebSocket client. It resolves to
 * `opened` when the message arrives and to `failed` when the connection fails
 * or closes before the message arrives.
 */
async function openWebSocket(
  client: Page | WebWorker,
  url: string,
): Promise<'opened' | 'failed'> {
  return await client.evaluate(url => {
    return new Promise<'opened' | 'failed'>(resolve => {
      const socket = new WebSocket(url);
      socket.onmessage = () => {
        resolve('opened');
        socket.close();
      };
      socket.onerror = () => {
        resolve('failed');
      };
      socket.onclose = () => {
        resolve('failed');
      };
    });
  }, url);
}

/**
 * The execution contexts that can open WebSocket connections. Each `start`
 * function loads a page from the test server and returns the page or the
 * worker that opens the connections.
 */
const WEB_SOCKET_CLIENTS: Array<{
  name: string;
  start: (page: Page, server: TestServer) => Promise<Page | WebWorker>;
}> = [
  {
    name: 'a page',
    start: async (page, server) => {
      await page.goto(server.PREFIX + '/empty.html');
      return page;
    },
  },
  {
    name: 'a dedicated worker',
    start: async (page, server) => {
      const [worker] = await Promise.all([
        waitEvent<WebWorker>(page, 'workercreated'),
        page.goto(server.PREFIX + '/worker/worker.html'),
      ]);
      return worker;
    },
  },
  {
    name: 'a shared worker',
    start: async (page, server) => {
      await page.goto(server.PREFIX + '/empty.html');
      const workerUrl = await page.evaluate(() => {
        const url = URL.createObjectURL(
          new Blob(['onconnect = () => {};'], {type: 'text/javascript'}),
        );
        (window as any).sharedWorker = new SharedWorker(url);
        return url;
      });
      const target = await page.browserContext().waitForTarget(target => {
        return target.type() === 'shared_worker' && target.url() === workerUrl;
      });
      return (await target.worker())!;
    },
  },
  {
    name: 'a service worker',
    start: async (page, server) => {
      await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
      const target = await page.browserContext().waitForTarget(target => {
        return target.type() === 'service_worker';
      });
      return (await target.worker())!;
    },
  },
];

/**
 * Returns the WebSocket URL of the test server for the given path. The test
 * server accepts WebSocket connections on all paths.
 */
function webSocketUrl(server: TestServer, path: string): string {
  return server.PREFIX.replace(/^http/, 'ws') + path;
}

/**
 * Triggers a Speculation Rules prefetch for `url` and waits for the
 * `Preload.prefetchStatusUpdated` CDP event to reach a terminal status
 * (`Ready` or `Failure`).
 */
async function runPrefetch(
  page: Page,
  url: string,
): Promise<{status: string; prefetchStatus: string}> {
  const client = await page.createCDPSession();
  try {
    await client.send('Preload.enable');
    const statusPromise = new Promise<{status: string; prefetchStatus: string}>(
      resolve => {
        client.on('Preload.prefetchStatusUpdated', event => {
          if (
            event.prefetchUrl === url &&
            (event.status === 'Ready' || event.status === 'Failure')
          ) {
            resolve({
              status: event.status,
              prefetchStatus: event.prefetchStatus,
            });
          }
        });
      },
    );
    await page.evaluate(prefetchUrl => {
      const script = document.createElement('script');
      script.type = 'speculationrules';
      script.textContent = JSON.stringify({
        prefetch: [{source: 'list', urls: [prefetchUrl]}],
      });
      document.head.appendChild(script);
    }, url);
    return await statusPromise;
  } finally {
    await client.detach();
  }
}

describe('Network Restrictions', function () {
  setupTestBrowserHooks();

  describe('blocklist validation', () => {
    const state = setupSeparateTestBrowserHooks({
      blocklist: [
        '*://*:*/empty.html',
        '*://*:*/pptr.png',
        '*://*:*/serviceworkers/empty/sw.js',
        '*://*:*/serviceworkers/fetch/style.css',
        '*://*:*/serviceworkers/fetch-on-install/blocked.json',
      ],
    });

    it('should block page.goto when the destination is in the blocklist', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/title.html';
      const blockedUrl = server.PREFIX + '/empty.html';

      await page.goto(allowedUrl);
      let error: Error | undefined;
      await page.goto(blockedUrl).catch(e => {
        return (error = e);
      });

      expect(error).toBeDefined();
      expect(error?.message).toContain(
        'is blocked by blocklist/allowlist rules',
      );
    });

    it('should block window.location.href navigation to URLs in the blocklist', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/title.html';
      const blockedUrl = server.PREFIX + '/empty.html';

      await page.goto(allowedUrl);
      const navPromise = page.waitForNavigation({timeout: 2000}).catch(e => {
        return e;
      });
      await page.evaluate(url => {
        window.location.href = url;
      }, blockedUrl);

      await navPromise;
      const finalUrl = page.url();
      expect(finalUrl).not.toBe(blockedUrl);
    });

    it('should fail fetch requests to URLs in the blocklist', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/title.html';
      const blockedUrl = server.PREFIX + '/empty.html';

      await page.goto(allowedUrl);
      const fetchError = await page.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);

      expect(fetchError).toContain('Failed to fetch');
    });

    it('should fail fetch requests from a shared worker to URLs in the blocklist', async () => {
      const {page, server} = state;

      await page.goto(server.PREFIX + '/title.html');
      const fetchFromSharedWorker = await startSharedWorker(page);

      expect(
        await fetchFromSharedWorker(
          server.CROSS_PROCESS_PREFIX + '/empty.html',
        ),
      ).toContain('Failed to fetch');
      expect(
        await fetchFromSharedWorker(
          server.CROSS_PROCESS_PREFIX + '/title.html',
        ),
      ).toBeNull();
    });

    it('should fail service worker registration for blocklisted script URLs', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/title.html';
      const blockedUrl = server.PREFIX + '/serviceworkers/empty/sw.js';

      await page.goto(allowedUrl);
      const swError = await page.evaluate(async url => {
        try {
          await navigator.serviceWorker.register(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);

      expect(swError).toBeTruthy();
      expect(swError).toContain('Failed to register a ServiceWorker');
    });

    it('should fail fetch requests forwarded by a service worker to URLs in the blocklist', async () => {
      const {page, server} = state;
      const blockedUrl = server.PREFIX + '/serviceworkers/fetch/style.css';

      await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
      // Wait until the page is controlled by the worker so that the fetch
      // below is forwarded by the worker instead of going out directly.
      await page.evaluate(() => {
        return (window as any).activationPromise;
      });

      const fetchError = await page.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);

      expect(fetchError).toContain('Failed to fetch');
    });

    it('should fail fetch requests made by a service worker during install to URLs in the blocklist', async () => {
      const {page, server} = state;

      await page.goto(
        server.PREFIX + '/serviceworkers/fetch-on-install/sw.html',
      );
      const installFetchResults = await page.evaluate(() => {
        return (window as any).installFetchResultsPromise;
      });

      expect(installFetchResults).toEqual({
        './blocked.json': 'Failed to fetch',
        './allowed.json': 'success',
      });
    });

    it('should fail fetch requests from within a service worker to URLs in the blocklist', async () => {
      const {page, server, context} = state;
      const allowedUrl = server.PREFIX + '/serviceworkers/fetch/sw.html';
      const blockedUrl = server.PREFIX + '/serviceworkers/fetch/style.css';

      await page.goto(allowedUrl);

      const target = await context.waitForTarget(
        target => {
          return target.type() === 'service_worker';
        },
        {timeout: 3000},
      );
      const worker = (await target.worker())!;

      const fetchError = await worker.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);

      expect(fetchError).toBeTruthy();
      expect(fetchError).toContain('Failed to fetch');
    });

    it('should prevent loading of blocklisted subresources (e.g., images)', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/one-style.css';
      const blockedUrl = server.PREFIX + '/pptr.png';

      const failedRequests = new Map<string, string | undefined>();
      const finishedRequests = new Set<string>();

      page.on('requestfailed', request => {
        failedRequests.set(request.url(), request.failure()?.errorText);
      });
      page.on('requestfinished', request => {
        finishedRequests.add(request.url());
      });

      await page.goto(server.PREFIX + '/title.html');

      const idle = page.waitForNetworkIdle();
      await page.setContent(html`
        <img src="${blockedUrl}" />
        <link
          rel="stylesheet"
          href="${allowedUrl}"
        />
      `);
      await idle;

      expect(failedRequests.has(blockedUrl)).toBe(true);
      expect(failedRequests.get(blockedUrl)).toContain(
        'net::ERR_INTERNET_DISCONNECTED',
      );
      expect(finishedRequests.has(allowedUrl)).toBe(true);
    });

    it('should block frame.goto when the destination is in the blocklist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/frames/one-frame.html');
      const frame = page.frames().find(f => {
        return f !== page.mainFrame();
      })!;

      const blockedUrl = server.PREFIX + '/empty.html';
      let error: Error | undefined;
      await frame.goto(blockedUrl).catch(e => {
        return (error = e);
      });

      expect(error).toBeDefined();
      expect(error?.message).toContain(
        'is blocked by blocklist/allowlist rules',
      );
    });

    it('should block OOPIF frame.goto when the destination is in the blocklist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/title.html');
      const frame = await attachFrame(
        page,
        'frame1',
        server.CROSS_PROCESS_PREFIX + '/title.html',
      );

      const blockedUrl = server.PREFIX + '/empty.html';
      let error: Error | undefined;
      await frame.goto(blockedUrl).catch(e => {
        return (error = e);
      });

      expect(error).toBeDefined();
      expect(error?.message).toContain(
        'is blocked by blocklist/allowlist rules',
      );
    });

    it('should block CDP standard emulation reset when blocklist is active', async () => {
      const {page} = state;
      const session = await page.createCDPSession();

      await expect(
        session.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: 0,
          uploadThroughput: 0,
        }),
      ).rejects.toThrow(
        'Cannot reset network conditions: rule-based emulation is enabled.',
      );
    });

    it('should block page.emulateNetworkConditions reset when blocklist is active', async () => {
      const {page} = state;

      await expect(
        page.emulateNetworkConditions({
          offline: false,
          latency: 0,
          download: 0,
          upload: 0,
        }),
      ).rejects.toThrow(
        'Cannot reset network conditions: rule-based emulation is enabled.',
      );
    });

    it('should block fetch requests from within local iframes to URLs in the blocklist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/frames/one-frame.html');
      const frame = page.frames().find(f => {
        return f !== page.mainFrame();
      })!;

      const fetchError = await frame.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, server.PREFIX + '/empty.html');

      expect(fetchError).toBeTruthy();
      expect(fetchError).toContain('Failed to fetch');
    });

    it('should block fetch requests from within OOPIFs to URLs in the blocklist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/title.html');
      const frame = await attachFrame(
        page,
        'frame1',
        server.CROSS_PROCESS_PREFIX + '/title.html',
      );

      const fetchError = await frame.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, server.PREFIX + '/empty.html');

      expect(fetchError).toBeTruthy();
      expect(fetchError).toContain('Failed to fetch');
    });

    it('should block iframe content from loading if the iframe URL is in the blocklist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/title.html');
      await page.setContent(html`
        <iframe src="${server.PREFIX}/empty.html"></iframe>
      `);
      const frame = page.frames().find(f => {
        return f !== page.mainFrame();
      })!;

      const content = await frame.content();
      expect(content).not.toContain("Hi, I'm frame");
    });

    it('should block out-of-process iframe (OOPIF) content from loading if the iframe URL is in the blocklist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/title.html');
      const frame = await attachFrame(
        page,
        'frame1',
        server.CROSS_PROCESS_PREFIX + '/empty.html',
      );
      expect(frame.url()).toBe('chrome-error://chromewebdata/');
    });
  });

  describe('allowlist validation', () => {
    const state = setupSeparateTestBrowserHooks({
      allowlist: ['*://*:*/empty.html', '*://*:*/one-style.css'],
    });

    it('should only allow navigation to URLs in the allowlist', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/empty.html';
      const blockedUrl = server.PREFIX + '/title.html';

      await page.goto(allowedUrl);
      let error: Error | undefined;
      await page.goto(blockedUrl).catch(e => {
        return (error = e);
      });
      expect(page.url()).not.toBe(blockedUrl);
      expect(error).toBeDefined();
      expect(error?.message).toContain(
        'is blocked by blocklist/allowlist rules',
      );
    });

    it('should block window.location.href navigation to URLs not in the allowlist', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/empty.html';
      const blockedUrl = server.PREFIX + '/title.html';

      await page.goto(allowedUrl);
      const navPromise = page.waitForNavigation({timeout: 2000}).catch(e => {
        return e;
      });
      await page.evaluate(url => {
        window.location.href = url;
      }, blockedUrl);

      await navPromise;
      const finalUrl = page.url();
      const content = await page.content();
      expect(finalUrl).not.toBe(blockedUrl);
      expect(content).not.toContain('Woof-Woof');
    });

    it('should fail fetch requests from a shared worker to URLs not in the allowlist', async () => {
      const {page, server} = state;

      await page.goto(server.PREFIX + '/empty.html');
      const fetchFromSharedWorker = await startSharedWorker(page);

      expect(
        await fetchFromSharedWorker(
          server.CROSS_PROCESS_PREFIX + '/title.html',
        ),
      ).toContain('Failed to fetch');
      expect(
        await fetchFromSharedWorker(
          server.CROSS_PROCESS_PREFIX + '/empty.html',
        ),
      ).toBeNull();
    });

    it('should fail fetch requests to URLs not in the allowlist', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/empty.html';
      const blockedUrl = server.PREFIX + '/title.html';

      await page.goto(allowedUrl);
      const fetchError = await page.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);

      expect(fetchError).toContain('Failed to fetch');
    });

    it('should fail service worker registration for script URLs not in the allowlist', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/empty.html';
      const blockedUrl = server.PREFIX + '/serviceworkers/empty/sw.js';

      await page.goto(allowedUrl);
      const swError = await page.evaluate(async url => {
        try {
          await navigator.serviceWorker.register(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);

      expect(swError).toBeTruthy();
      expect(swError).toContain('Failed to register a ServiceWorker');
    });

    it('should prevent loading of subresources not in the allowlist (e.g., images)', async () => {
      const {page, server} = state;
      const allowedUrl = server.PREFIX + '/one-style.css';
      const blockedUrl = server.PREFIX + '/pptr.png';

      const failedRequests = new Map<string, string | undefined>();
      const finishedRequests = new Set<string>();

      page.on('requestfailed', request => {
        failedRequests.set(request.url(), request.failure()?.errorText);
      });
      page.on('requestfinished', request => {
        finishedRequests.add(request.url());
      });

      await page.goto(server.PREFIX + '/empty.html');

      const idle = page.waitForNetworkIdle();
      await page.setContent(html`
        <img src="${blockedUrl}" />
        <link
          rel="stylesheet"
          href="${allowedUrl}"
        />
      `);
      await idle;

      expect(failedRequests.has(blockedUrl)).toBe(true);
      expect(failedRequests.get(blockedUrl)).toContain(
        'net::ERR_INTERNET_DISCONNECTED',
      );
      expect(finishedRequests.has(allowedUrl)).toBe(true);
    });

    it('should block OOPIF frame.goto when the destination is not in the allowlist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/empty.html');
      const frame = await attachFrame(
        page,
        'frame1',
        server.CROSS_PROCESS_PREFIX + '/empty.html',
      );

      const blockedUrl = server.PREFIX + '/title.html';
      let error: Error | undefined;
      await frame.goto(blockedUrl).catch(e => {
        return (error = e);
      });

      expect(error).toBeDefined();
      expect(error?.message).toContain(
        'is blocked by blocklist/allowlist rules',
      );
    });

    it('should block fetch requests from within OOPIFs to URLs not in the allowlist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/empty.html');
      const frame = await attachFrame(
        page,
        'frame1',
        server.CROSS_PROCESS_PREFIX + '/empty.html',
      );

      const fetchError = await frame.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, server.PREFIX + '/title.html');

      expect(fetchError).toBeTruthy();
      expect(fetchError).toContain('Failed to fetch');
    });

    it('should block iframe content from loading if the iframe URL is not in the allowlist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/empty.html');
      await page.setContent(html`
        <iframe src="${server.PREFIX}/title.html"></iframe>
      `);
      const frame = page.frames().find(f => {
        return f !== page.mainFrame();
      })!;

      const content = await frame.content();
      expect(content).not.toContain("Hi, I'm frame");
    });

    it('should block out-of-process iframe (OOPIF) content from loading if the iframe URL is not in the allowlist', async () => {
      const {page, server} = state;
      await page.goto(server.PREFIX + '/empty.html');
      const frame = await attachFrame(
        page,
        'frame1',
        server.CROSS_PROCESS_PREFIX + '/title.html',
      );
      expect(frame.url()).toBe('chrome-error://chromewebdata/');
    });

    it('should block CDP standard emulation reset when allowlist is active', async () => {
      const {page} = state;
      const session = await page.createCDPSession();

      await expect(
        session.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: 0,
          uploadThroughput: 0,
        }),
      ).rejects.toThrow(
        'Cannot reset network conditions: rule-based emulation is enabled.',
      );
    });

    it('should block page.emulateNetworkConditions reset when allowlist is active', async () => {
      const {page} = state;

      await expect(
        page.emulateNetworkConditions({
          offline: false,
          latency: 0,
          download: 0,
          upload: 0,
        }),
      ).rejects.toThrow(
        'Cannot reset network conditions: rule-based emulation is enabled.',
      );
    });
  });

  describe('allowlist validation with service workers', () => {
    const state = setupSeparateTestBrowserHooks({
      allowlist: [
        '*://*:*/serviceworkers/fetch/sw.html',
        '*://*:*/serviceworkers/fetch/sw.js',
        '*://*:*/serviceworkers/fetch-on-install/sw.html',
        '*://*:*/serviceworkers/fetch-on-install/sw.js',
        '*://*:*/serviceworkers/fetch-on-install/allowed.json',
      ],
    });

    it('should fail fetch requests forwarded by a service worker to URLs not in the allowlist', async () => {
      const {page, server} = state;
      const blockedUrl = server.PREFIX + '/serviceworkers/fetch/style.css';

      await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
      await page.evaluate(() => {
        return (window as any).activationPromise;
      });

      const fetchError = await page.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);

      expect(fetchError).toContain('Failed to fetch');
    });

    it('should fail fetch requests made by a service worker during install to URLs not in the allowlist', async () => {
      const {page, server} = state;

      await page.goto(
        server.PREFIX + '/serviceworkers/fetch-on-install/sw.html',
      );
      const installFetchResults = await page.evaluate(() => {
        return (window as any).installFetchResultsPromise;
      });

      expect(installFetchResults).toEqual({
        './blocked.json': 'Failed to fetch',
        './allowed.json': 'success',
      });
    });
  });

  describe('no restrictions', () => {
    it('should not affect fetch requests made by a service worker during install', async () => {
      const {page, server} = await getTestState();

      await page.goto(
        server.PREFIX + '/serviceworkers/fetch-on-install/sw.html',
      );
      const installFetchResults = await page.evaluate(() => {
        return (window as any).installFetchResultsPromise;
      });

      expect(installFetchResults).toEqual({
        './blocked.json': 'success',
        './allowed.json': 'success',
      });
    });
  });

  describe('PWA validation', () => {
    describe('blocklist', () => {
      const state = setupSeparateTestBrowserHooks({
        blocklist: ['*://*:*/empty.html'],
        pipe: true,
      });

      it('should throw when calling PWA APIs', async () => {
        const {browser, server} = state;
        const manifestId = `${server.PREFIX}/pwa/`;

        await expect(
          browser.installPWA({
            manifestId,
            installUrlOrBundleUrl: `${server.PREFIX}/pwa/index.html`,
          }),
        ).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );

        await expect(browser.launchPWA({manifestId})).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );

        await expect(browser.uninstallPWA({manifestId})).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );

        await expect(browser.getPWAState({manifestId})).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );
      });
    });

    describe('allowlist', () => {
      const state = setupSeparateTestBrowserHooks({
        allowlist: ['*://*:*/empty.html'],
        pipe: true,
      });

      it('should throw when calling PWA APIs', async () => {
        const {browser, server} = state;
        const manifestId = `${server.PREFIX}/pwa/`;

        await expect(
          browser.installPWA({
            manifestId,
            installUrlOrBundleUrl: `${server.PREFIX}/pwa/index.html`,
          }),
        ).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );

        await expect(browser.launchPWA({manifestId})).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );

        await expect(browser.uninstallPWA({manifestId})).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );

        await expect(browser.getPWAState({manifestId})).rejects.toThrow(
          'PWA APIs are not supported when network restrictions are configured.',
        );
      });
    });
  });

  it('should detach from targets violating blocklist when connecting to a running browser', async () => {
    const {browser: originalBrowser, server} = await getTestState({
      skipContextCreation: true,
    });

    let connectedBrowser: any;
    let page: any;
    try {
      page = await originalBrowser.newPage();
      const blockedUrl = server.PREFIX + '/empty.html';

      await page.goto(blockedUrl);

      const wsEndpoint = originalBrowser.wsEndpoint();

      connectedBrowser = await puppeteer.connect({
        browserWSEndpoint: wsEndpoint,
        blocklist: ['*://*:*/empty.html'],
      });

      const targets = connectedBrowser.targets();
      const blockedTarget = targets.find((t: any) => {
        return t.url() === blockedUrl;
      });

      expect(blockedTarget).toBeUndefined();
    } finally {
      if (connectedBrowser) {
        await connectedBrowser.disconnect();
      }
      if (page) {
        await page.close();
      }
    }
  });

  it('should detach from targets violating allowlist when connecting to a running browser', async () => {
    const {browser: originalBrowser, server} = await getTestState({
      skipContextCreation: true,
    });

    let connectedBrowser: any;
    let page: any;
    try {
      page = await originalBrowser.newPage();
      const blockedUrl = server.PREFIX + '/title.html';

      await page.goto(blockedUrl);

      const wsEndpoint = originalBrowser.wsEndpoint();

      connectedBrowser = await puppeteer.connect({
        browserWSEndpoint: wsEndpoint,
        allowlist: ['*://*:*/empty.html'],
      });

      const targets = connectedBrowser.targets();
      const blockedTarget = targets.find((t: any) => {
        return t.url() === blockedUrl;
      });

      expect(blockedTarget).toBeUndefined();
    } finally {
      if (connectedBrowser) {
        await connectedBrowser.disconnect();
      }
      if (page) {
        await page.close();
      }
    }
  });

  it('should enforce blocklist on requests from a pre-existing disallowed service worker when connecting to a running browser', async () => {
    const {browser, context, page, server} = await getTestState();
    const swUrl = server.PREFIX + '/serviceworkers/fetch/sw.js';
    const blockedUrl = server.PREFIX + '/serviceworkers/fetch/style.css';

    await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
    const target = await context.waitForTarget(
      target => {
        return target.type() === 'service_worker';
      },
      {timeout: 3000},
    );
    const worker = (await target.worker())!;
    await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');

    let connectedBrowser:
      Awaited<ReturnType<typeof puppeteer.connect>> | undefined;
    try {
      connectedBrowser = await puppeteer.connect({
        browserWSEndpoint: browser.wsEndpoint(),
        blocklist: [
          '*://*:*/serviceworkers/fetch/sw.js',
          '*://*:*/serviceworkers/fetch/style.css',
        ],
      });

      const swTarget = connectedBrowser.targets().find(t => {
        return t.url() === swUrl;
      });
      expect(swTarget).toBeUndefined();

      const fetchDuringBlocklist = await worker.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);
      expect(fetchDuringBlocklist).toContain('Failed to fetch');

      await connectedBrowser.restrictNetwork(null);
      const fetchAfterClear = await worker.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);
      expect(fetchAfterClear).toBeNull();
    } finally {
      if (connectedBrowser) {
        await connectedBrowser.disconnect();
      }
    }
  });

  it('should enforce allowlist on requests from a pre-existing service worker outside the allowlist when connecting to a running browser', async () => {
    const {browser, context, page, server} = await getTestState();
    const swUrl = server.PREFIX + '/serviceworkers/fetch/sw.js';
    const blockedUrl = server.PREFIX + '/serviceworkers/fetch/style.css';

    await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
    const target = await context.waitForTarget(
      target => {
        return target.type() === 'service_worker';
      },
      {timeout: 3000},
    );
    const worker = (await target.worker())!;
    await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');

    let connectedBrowser:
      Awaited<ReturnType<typeof puppeteer.connect>> | undefined;
    try {
      connectedBrowser = await puppeteer.connect({
        browserWSEndpoint: browser.wsEndpoint(),
        allowlist: ['*://127.0.0.1:*/*'],
      });

      const swTarget = connectedBrowser.targets().find(t => {
        return t.url() === swUrl;
      });
      expect(swTarget).toBeUndefined();

      const fetchDuringAllowlist = await worker.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);
      expect(fetchDuringAllowlist).toContain('Failed to fetch');

      await connectedBrowser.restrictNetwork(null);
      const fetchAfterClear = await worker.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, blockedUrl);
      expect(fetchAfterClear).toBeNull();
    } finally {
      if (connectedBrowser) {
        await connectedBrowser.disconnect();
      }
    }
  });

  it('should throw an error when both blocklist and allowlist are specified', async () => {
    let error: Error | undefined;
    await launch(
      {
        blocklist: ['*://*:*/empty.html'],
        allowlist: ['*://*:*/empty.html'],
      },
      {createContext: true},
    ).catch(e => {
      return (error = e);
    });

    expect(error).toBeDefined();
    expect(error?.message).toContain(
      'Cannot specify both blocklist and allowlist',
    );

    const {browser} = await getTestState({skipContextCreation: true});

    const wsEndpoint = browser.wsEndpoint();
    let connectError: Error | undefined;
    await puppeteer
      .connect({
        browserWSEndpoint: wsEndpoint,
        blocklist: ['*://*:*/empty.html'],
        allowlist: ['*://*:*/empty.html'],
      })
      .catch(e => {
        return (connectError = e);
      });

    expect(connectError).toBeDefined();
    expect(connectError?.message).toContain(
      'Cannot specify both blocklist and allowlist',
    );
  });

  it('should throw an error for an invalid pattern', async () => {
    await expect(
      launch(
        {
          blocklist: ['(invalid pattern'],
        },
        {createContext: true},
      ),
    ).rejects.toThrow('URLPattern');
  });

  it('should block chrome://version/ when it matches blocklist', async () => {
    const blockedUrl = 'chrome://version/';
    const {page, close} = await launch(
      {
        blocklist: [blockedUrl],
      },
      {createContext: true},
    );

    try {
      await expect(page.goto(blockedUrl)).rejects.toThrow(
        'is blocked by blocklist/allowlist rules',
      );
    } finally {
      await close();
    }
  });
  describe('dynamic restrictions', () => {
    afterEach(async () => {
      const {browser} = await getTestState({skipLaunch: true});
      await browser?.restrictNetwork(null);
    });

    it('can set blocklist dynamically', async () => {
      const {page, server, browser} = await getTestState();

      const allowedUrl = server.PREFIX + '/title.html';
      const blockedUrl = server.PREFIX + '/empty.html';

      await page.goto(allowedUrl);
      const res1 = await page.evaluate(async url => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, blockedUrl);
      expect(res1).toBe(true);

      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});

      const res2 = await page.evaluate(async url => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, blockedUrl);
      expect(res2).toBe(false);

      await browser.restrictNetwork();

      const res3 = await page.evaluate(async url => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, blockedUrl);
      expect(res3).toBe(true);
    });

    it('can set allowlist dynamically', async () => {
      const {page, server, browser} = await getTestState();

      const allowedUrl = server.PREFIX + '/title.html';
      const blockedUrl = server.PREFIX + '/empty.html';

      await page.goto(allowedUrl);

      const res1 = await page.evaluate(async url => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, blockedUrl);
      expect(res1).toBe(true);

      await browser.restrictNetwork({allowlist: ['*://*:*/title.html']});

      const res2 = await page.evaluate(async url => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, blockedUrl);
      expect(res2).toBe(false);

      await browser.restrictNetwork();

      const res3 = await page.evaluate(async url => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, blockedUrl);
      expect(res3).toBe(true);
    });

    it('can switch directly from blocklist to allowlist', async () => {
      const {page, server, browser} = await getTestState();

      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});
      let error: Error | undefined;
      await page.goto(server.PREFIX + '/empty.html').catch(e => {
        return (error = e);
      });
      expect(error).toBeDefined();

      await browser.restrictNetwork({allowlist: ['*://*:*/empty.html']});

      // Should now be allowed
      await page.goto(server.PREFIX + '/empty.html');
      expect(page.url()).toBe(server.PREFIX + '/empty.html');
    });

    it('blocks page.emulateNetworkConditions after restrictNetwork is called', async () => {
      const {page, browser} = await getTestState();
      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});

      await expect(
        page.emulateNetworkConditions({
          offline: false,
          latency: 0,
          download: 0,
          upload: 0,
        }),
      ).rejects.toThrow(
        'Cannot reset network conditions: rule-based emulation is enabled.',
      );
    });

    it('does not mutate state when restrictNetwork fails with an invalid pattern', async () => {
      const {page, server, browser} = await getTestState();

      await expect(
        browser.restrictNetwork({blocklist: ['(invalid pattern']}),
      ).rejects.toThrow('URLPattern');

      // Browser and connection state should remain unrestricted.
      await expect(
        page.emulateNetworkConditions({
          offline: false,
          latency: 0,
          download: 0,
          upload: 0,
        }),
      ).resolves.toBeUndefined();

      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});

      await expect(
        browser.restrictNetwork({allowlist: ['(invalid pattern']}),
      ).rejects.toThrow('URLPattern');

      // Previous blocklist restriction should still be enforced.
      await expect(page.goto(server.PREFIX + '/empty.html')).rejects.toThrow(
        'is blocked by blocklist/allowlist rules',
      );
    });

    it('allows empty arrays alongside a populated or empty list', async () => {
      const {page, server, browser} = await getTestState();

      await browser.restrictNetwork({
        blocklist: [],
        allowlist: ['*://*:*/title.html'],
      });

      await expect(page.goto(server.PREFIX + '/empty.html')).rejects.toThrow(
        'is blocked by blocklist/allowlist rules',
      );
      await page.goto(server.PREFIX + '/title.html');
      expect(page.url()).toBe(server.PREFIX + '/title.html');

      await browser.restrictNetwork({blocklist: [], allowlist: []});

      await page.goto(server.PREFIX + '/empty.html');
      expect(page.url()).toBe(server.PREFIX + '/empty.html');
    });

    it('applies restrictions to a worker target', async () => {
      const {page, server, browser, context} = await getTestState();
      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});

      await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');

      const target = await context.waitForTarget(
        target => {
          return target.type() === 'service_worker';
        },
        {timeout: 3000},
      );
      const worker = (await target.worker())!;

      const fetchError = await worker.evaluate(async url => {
        try {
          await fetch(url);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      }, server.PREFIX + '/empty.html');

      expect(fetchError).toBeTruthy();
      expect(fetchError).toContain('Failed to fetch');
    });

    it('applies and clears restrictions on an already-running worker', async () => {
      const {page, server, browser} = await getTestState();
      const blockedUrl = server.PREFIX + '/empty.html';

      const [worker] = await Promise.all([
        waitEvent<WebWorker>(page, 'workercreated'),
        page.goto(server.PREFIX + '/worker/worker.html'),
      ]);

      const canFetch = async () => {
        return await worker.evaluate(async url => {
          try {
            await fetch(url);
            return true;
          } catch {
            return false;
          }
        }, blockedUrl);
      };

      expect(await canFetch()).toBe(true);

      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});
      expect(await canFetch()).toBe(false);

      await browser.restrictNetwork(null);
      expect(await canFetch()).toBe(true);
    });

    it('applies and clears restrictions on an already-running shared worker', async () => {
      const {page, server, browser} = await getTestState();
      const blockedUrl = server.CROSS_PROCESS_PREFIX + '/empty.html';

      await page.goto(server.PREFIX + '/title.html');
      const fetchFromSharedWorker = await startSharedWorker(page);

      expect(await fetchFromSharedWorker(blockedUrl)).toBeNull();

      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});
      expect(await fetchFromSharedWorker(blockedUrl)).toContain(
        'Failed to fetch',
      );

      await browser.restrictNetwork({allowlist: ['*://*:*/empty.html']});
      expect(await fetchFromSharedWorker(blockedUrl)).toBeNull();
      expect(
        await fetchFromSharedWorker(
          server.CROSS_PROCESS_PREFIX + '/title.html',
        ),
      ).toContain('Failed to fetch');

      await browser.restrictNetwork(null);
      expect(await fetchFromSharedWorker(blockedUrl)).toBeNull();
    });

    it('applies and clears restrictions on an already-running service worker', async () => {
      const {page, server, browser, context} = await getTestState();
      const blockedUrl = server.PREFIX + '/empty.html';

      await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');

      const target = await context.waitForTarget(
        target => {
          return target.type() === 'service_worker';
        },
        {timeout: 3000},
      );
      const worker = (await target.worker())!;

      const canFetch = async () => {
        return await worker.evaluate(async url => {
          try {
            await fetch(url);
            return true;
          } catch {
            return false;
          }
        }, blockedUrl);
      };

      expect(await canFetch()).toBe(true);

      await browser.restrictNetwork({blocklist: ['*://*:*/empty.html']});
      expect(await canFetch()).toBe(false);

      await browser.restrictNetwork(null);
      expect(await canFetch()).toBe(true);
    });

    it('applies and clears restrictions on fetches forwarded by an already-running controlling service worker', async () => {
      const {page, server, browser} = await getTestState();
      const blockedUrl = server.PREFIX + '/serviceworkers/fetch/style.css';

      await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
      await page.evaluate(() => {
        return (window as any).activationPromise;
      });

      const canFetch = async () => {
        return await page.evaluate(async url => {
          try {
            await fetch(url);
            return true;
          } catch {
            return false;
          }
        }, blockedUrl);
      };

      expect(await canFetch()).toBe(true);

      await browser.restrictNetwork({
        blocklist: ['*://*:*/serviceworkers/fetch/style.css'],
      });
      expect(await canFetch()).toBe(false);

      await browser.restrictNetwork(null);
      expect(await canFetch()).toBe(true);

      await browser.restrictNetwork({
        blocklist: ['*://*:*/serviceworkers/fetch/style.css'],
      });
      expect(await canFetch()).toBe(false);
    });
  });

  describe('clearing launch-time lists', () => {
    const state = setupSeparateTestBrowserHooks({
      blocklist: ['*://*:*/empty.html'],
    });

    it('can clear launch-time lists', async () => {
      const {browser, page, server} = state;
      let error: Error | undefined;
      await page.goto(server.PREFIX + '/empty.html').catch(e => {
        return (error = e);
      });
      expect(error).toBeDefined();

      await browser.restrictNetwork(null);

      await page.goto(server.PREFIX + '/empty.html');
      expect(page.url()).toBe(server.PREFIX + '/empty.html');
    });
  });

  describe('WebSocket', () => {
    describe('blocklist', () => {
      const state = setupSeparateTestBrowserHooks({
        blocklist: ['*://*:*/blocked-socket'],
      });

      for (const client of WEB_SOCKET_CLIENTS) {
        it(`should fail WebSocket connections from ${client.name} to URLs in the blocklist`, async () => {
          const {page, server} = state;
          const webSocketClient = await client.start(page, server);

          expect(
            await openWebSocket(
              webSocketClient,
              webSocketUrl(server, '/blocked-socket'),
            ),
          ).toBe('failed');
          expect(
            await openWebSocket(
              webSocketClient,
              webSocketUrl(server, '/allowed-socket'),
            ),
          ).toBe('opened');
        });
      }
    });

    describe('allowlist', () => {
      const state = setupSeparateTestBrowserHooks({
        allowlist: [
          '*://*:*/empty.html',
          '*://*:*/worker/worker.html',
          '*://*:*/worker/worker.js',
          '*://*:*/serviceworkers/fetch/sw.html',
          '*://*:*/serviceworkers/fetch/sw.js',
          '*://*:*/allowed-socket',
        ],
      });

      for (const client of WEB_SOCKET_CLIENTS) {
        it(`should fail WebSocket connections from ${client.name} to URLs not in the allowlist`, async () => {
          const {page, server} = state;
          const webSocketClient = await client.start(page, server);

          expect(
            await openWebSocket(
              webSocketClient,
              webSocketUrl(server, '/blocked-socket'),
            ),
          ).toBe('failed');
          expect(
            await openWebSocket(
              webSocketClient,
              webSocketUrl(server, '/allowed-socket'),
            ),
          ).toBe('opened');
        });
      }
    });

    describe('no restrictions', () => {
      for (const client of WEB_SOCKET_CLIENTS) {
        it(`should open WebSocket connections from ${client.name}`, async () => {
          const {page, server} = await getTestState();
          const webSocketClient = await client.start(page, server);

          expect(
            await openWebSocket(
              webSocketClient,
              webSocketUrl(server, '/blocked-socket'),
            ),
          ).toBe('opened');
        });
      }
    });

    describe('dynamic restrictions', () => {
      afterEach(async () => {
        const {browser} = await getTestState({skipLaunch: true});
        await browser?.restrictNetwork(null);
      });

      for (const client of WEB_SOCKET_CLIENTS) {
        it(`applies and clears restrictions on WebSocket connections from ${client.name}`, async () => {
          const {page, server, browser} = await getTestState();
          const url = webSocketUrl(server, '/blocked-socket');
          const webSocketClient = await client.start(page, server);

          expect(await openWebSocket(webSocketClient, url)).toBe('opened');

          await browser.restrictNetwork({
            blocklist: ['*://*:*/blocked-socket'],
          });
          expect(await openWebSocket(webSocketClient, url)).toBe('failed');

          await browser.restrictNetwork(null);
          expect(await openWebSocket(webSocketClient, url)).toBe('opened');
        });
      }
    });
  });

  // The pages load from `localhost` and the listeners use `127.0.0.1`, so the
  // rules can block the listeners and allow the pages.
  describe('WebRTC and WebTransport', () => {
    describe('blocklist', () => {
      const state = setupSeparateTestBrowserHooks({
        blocklist: ['*://127.0.0.1:*/*', 'stun:*', 'turn:*'],
      });

      for (const traffic of NON_HTTP_TRAFFIC) {
        it(`should not send ${traffic.name} to hosts in the blocklist`, async () => {
          const {page, server} = state;
          await page.goto(server.PREFIX + '/empty.html');

          expect(await sendsTraffic(page, traffic, NO_TRAFFIC_TIMEOUT)).toBe(
            false,
          );
        });
      }

      it('should not connect WebRTC peers', async () => {
        const {page, server} = state;
        await page.goto(server.PREFIX + '/empty.html');

        expect(await connectWebRtcPeers(page, NO_TRAFFIC_TIMEOUT)).toBe(false);
      });
    });

    describe('allowlist', () => {
      const state = setupSeparateTestBrowserHooks({
        allowlist: ['*://localhost:*/*'],
      });

      for (const traffic of NON_HTTP_TRAFFIC) {
        it(`should not send ${traffic.name} to hosts not in the allowlist`, async () => {
          const {page, server} = state;
          await page.goto(server.PREFIX + '/empty.html');

          expect(await sendsTraffic(page, traffic, NO_TRAFFIC_TIMEOUT)).toBe(
            false,
          );
        });
      }

      it('should not connect WebRTC peers', async () => {
        const {page, server} = state;
        await page.goto(server.PREFIX + '/empty.html');

        expect(await connectWebRtcPeers(page, NO_TRAFFIC_TIMEOUT)).toBe(false);
      });
    });

    describe('no restrictions', () => {
      for (const traffic of NON_HTTP_TRAFFIC) {
        it(`should send ${traffic.name}`, async () => {
          const {page, server} = await getTestState();
          await page.goto(server.PREFIX + '/empty.html');

          expect(await sendsTraffic(page, traffic)).toBe(true);
        });
      }

      it('should connect WebRTC peers', async () => {
        const {page, server} = await getTestState();
        await page.goto(server.PREFIX + '/empty.html');

        expect(await connectWebRtcPeers(page)).toBe(true);
      });
    });

    describe('dynamic restrictions', () => {
      afterEach(async () => {
        const {browser} = await getTestState({skipLaunch: true});
        await browser?.restrictNetwork(null);
      });

      it('applies and clears WebRTC restrictions via restrictNetwork', async () => {
        const {page, server, browser} = await getTestState();
        await page.goto(server.PREFIX + '/empty.html');

        expect(await connectWebRtcPeers(page)).toBe(true);

        await browser.restrictNetwork({
          blocklist: ['*://127.0.0.1:*/*'],
        });
        expect(await connectWebRtcPeers(page, NO_TRAFFIC_TIMEOUT)).toBe(false);

        await browser.restrictNetwork(null);
        expect(await connectWebRtcPeers(page)).toBe(true);
      });
    });
  });

  describe('Speculation Rules prefetch', () => {
    describe('blocklist', () => {
      const state = setupSeparateTestBrowserHooks({
        blocklist: ['*://*:*/title.html*'],
      });

      it('should block matching same-site and cross-site prefetches while allowing non-matching ones', async () => {
        const {page, server} = state;
        await page.goto(server.PREFIX + '/empty.html');

        expect(
          await runPrefetch(page, server.PREFIX + '/title.html?blocked-same'),
        ).toEqual({
          status: 'Failure',
          prefetchStatus: 'PrefetchFailedNetError',
        });
        expect(
          await runPrefetch(page, server.PREFIX + '/grid.html?allowed-same'),
        ).toMatchObject({
          status: 'Ready',
        });
        expect(
          await runPrefetch(
            page,
            server.CROSS_PROCESS_PREFIX + '/title.html?blocked-cross',
          ),
        ).toEqual({
          status: 'Failure',
          prefetchStatus: 'PrefetchFailedNetError',
        });
        expect(
          await runPrefetch(
            page,
            server.CROSS_PROCESS_PREFIX + '/grid.html?allowed-cross',
          ),
        ).toMatchObject({
          status: 'Ready',
        });
      });

      it('should block prefetches that redirect to a URL in the blocklist', async () => {
        const {page, server} = state;
        await page.goto(server.PREFIX + '/empty.html');
        server.setRedirect(
          '/prefetch-redirect',
          server.PREFIX + '/title.html?blocked-redirect',
        );

        expect(
          await runPrefetch(page, server.PREFIX + '/prefetch-redirect'),
        ).toEqual({
          status: 'Failure',
          prefetchStatus: 'PrefetchFailedNetError',
        });
      });
    });

    describe('allowlist', () => {
      const state = setupSeparateTestBrowserHooks({
        allowlist: ['*://*:*/empty.html', '*://*:*/grid.html*'],
      });

      it('should only allow prefetches matching the allowlist', async () => {
        const {page, server} = state;
        await page.goto(server.PREFIX + '/empty.html');

        expect(
          await runPrefetch(
            page,
            server.PREFIX + '/grid.html?allowlisted-same',
          ),
        ).toMatchObject({
          status: 'Ready',
        });
        expect(
          await runPrefetch(
            page,
            server.CROSS_PROCESS_PREFIX + '/grid.html?allowlisted-cross',
          ),
        ).toMatchObject({
          status: 'Ready',
        });
        expect(
          await runPrefetch(page, server.PREFIX + '/title.html?denied-same'),
        ).toEqual({
          status: 'Failure',
          prefetchStatus: 'PrefetchFailedNetError',
        });
        expect(
          await runPrefetch(
            page,
            server.CROSS_PROCESS_PREFIX + '/title.html?denied-cross',
          ),
        ).toEqual({
          status: 'Failure',
          prefetchStatus: 'PrefetchFailedNetError',
        });
      });
    });

    describe('no restrictions', () => {
      it('should allow same-site and cross-site prefetches', async () => {
        const {page, server} = await getTestState();
        await page.goto(server.PREFIX + '/empty.html');

        expect(
          await runPrefetch(
            page,
            server.PREFIX + '/title.html?no-restrictions-same',
          ),
        ).toMatchObject({
          status: 'Ready',
        });
        expect(
          await runPrefetch(
            page,
            server.CROSS_PROCESS_PREFIX + '/title.html?no-restrictions-cross',
          ),
        ).toMatchObject({
          status: 'Ready',
        });
      });
    });

    describe('dynamic restrictions', () => {
      afterEach(async () => {
        const {browser} = await getTestState({skipLaunch: true});
        await browser?.restrictNetwork(null);
      });

      it('applies and clears restrictions on prefetches', async () => {
        const {page, server, browser} = await getTestState();
        await page.goto(server.PREFIX + '/empty.html');

        expect(
          await runPrefetch(page, server.PREFIX + '/title.html?dynamic-1'),
        ).toMatchObject({
          status: 'Ready',
        });

        await browser.restrictNetwork({
          blocklist: ['*://*:*/title.html*'],
        });
        expect(
          await runPrefetch(page, server.PREFIX + '/title.html?dynamic-2'),
        ).toEqual({
          status: 'Failure',
          prefetchStatus: 'PrefetchFailedNetError',
        });
        expect(
          await runPrefetch(
            page,
            server.CROSS_PROCESS_PREFIX + '/title.html?dynamic-3',
          ),
        ).toEqual({
          status: 'Failure',
          prefetchStatus: 'PrefetchFailedNetError',
        });

        await browser.restrictNetwork(null);
        expect(
          await runPrefetch(page, server.PREFIX + '/title.html?dynamic-4'),
        ).toMatchObject({
          status: 'Ready',
        });
      });
    });
  });
});
