/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import type {Protocol} from 'devtools-protocol';
import expect from 'expect';
import sinon from 'sinon';

import type {IsPageTargetCallback} from '../api/Browser.js';
import type {BrowserContext} from '../api/BrowserContext.js';
import type {Target} from '../api/Target.js';
import type {ConnectionTransport} from '../common/ConnectionTransport.js';
import {TargetCloseError, TimeoutError} from '../common/Errors.js';
import type {Viewport} from '../common/Viewport.js';

import {CdpBrowser} from './Browser.js';
import type {CdpCDPSession} from './CdpSession.js';
import {Connection} from './Connection.js';
import {WorkerTarget, OtherTarget, type CdpTarget} from './Target.js';
import type {TargetManager} from './TargetManager.js';

/**
 * Creates a service worker target with one session that `TargetManager` keeps
 * for it. The session is attached through the connection, so it is its own
 * parent session.
 */
function createServiceWorkerTarget() {
  const send = sinon.stub().resolves();
  const session = {
    detached: false,
    id: () => {
      return 'session-id';
    },
    parentSession: () => {
      return session;
    },
    connection: () => {
      return {send};
    },
  };
  const closeTarget = sinon.stub().resolves();
  const target = new WorkerTarget(
    {
      targetId: 'target-id',
      type: 'service_worker',
    } as Protocol.Target.TargetInfo,
    undefined,
    {
      browser: () => {
        return {_closeTarget: closeTarget};
      },
    } as unknown as BrowserContext,
    {
      getAttachedSessions: () => {
        return [session as unknown as CdpCDPSession];
      },
    } as unknown as TargetManager,
    () => {
      return Promise.reject(new Error('Attach failed'));
    },
    () => {
      return undefined;
    },
  );
  return {target, session, send, closeTarget};
}

describe('WorkerTarget', function () {
  describe('close', function () {
    it('should detach from a service worker after worker() failed', async () => {
      const {target, send, closeTarget} = createServiceWorkerTarget();
      await expect(target.worker()).rejects.toThrow('Attach failed');

      const closed = target.close();
      target._isClosedDeferred.resolve();
      await closed;

      expect(closeTarget.calledOnceWith('target-id')).toBe(true);
      expect(
        send.calledOnceWith('Target.detachFromTarget', {
          sessionId: 'session-id',
        }),
      ).toBe(true);
    });

    it('should not throw if Chrome detached a session while closing', async () => {
      const {target, session, send} = createServiceWorkerTarget();
      // Chrome sends `Target.detachedFromTarget` before the error response.
      send.callsFake(async () => {
        session.detached = true;
        throw new Error('No session with given id');
      });

      const closed = target.close();
      target._isClosedDeferred.resolve();
      await closed;

      expect(send.calledOnce).toBe(true);
    });

    it('should throw if detaching a session fails', async () => {
      const {target, send} = createServiceWorkerTarget();
      send.rejects(new Error('Detach failed'));

      await expect(target.close()).rejects.toThrow('Detach failed');
    });

    it('should reject worker() after the sessions to detach were collected', async () => {
      const {target, send} = createServiceWorkerTarget();
      let worker: Promise<unknown> | undefined;
      // `close()` would not detach a session that `worker()` attached now.
      send.callsFake(async () => {
        worker = target.worker();
      });

      const closed = target.close();
      target._isClosedDeferred.resolve();
      await closed;

      await expect(worker).rejects.toThrow(TargetCloseError);
    });
  });
});

interface SentMessage {
  id: number;
  method: string;
  params?: unknown;
  sessionId?: string;
}

const DEFAULT_FRAME = {
  id: 'main-frame',
  loaderId: 'loader-1',
  url: 'https://example.com/',
  domainAndRegistry: 'example.com',
  securityOrigin: 'https://example.com',
  mimeType: 'text/html',
  secureContextType: 'Secure',
  crossOriginIsolatedContextType: 'NotIsolated',
  gatedAPIFeatures: [],
};

class MockTransport implements ConnectionTransport {
  onmessage?: (message: string) => void;
  onclose?: () => void;
  sentMessages: SentMessage[] = [];
  onBrowserAutoAttach?: () => void;
  /**
   * Called before the response to `Target.setAutoAttach` for a session. The
   * browser attaches the existing children of a target at this time.
   */
  onSessionAutoAttach?: (sessionId: string) => void;
  /**
   * Returns an error message to make the command fail.
   */
  errorFor?: (msg: SentMessage) => string | undefined;
  /**
   * Called before the response to a command is sent.
   */
  onCommand?: (msg: SentMessage) => void;
  /**
   * Frame returned by `Page.getFrameTree`.
   */
  frame: Record<string, unknown> = DEFAULT_FRAME;
  /**
   * Lifecycle events emitted when `Page.setLifecycleEventsEnabled` is called.
   */
  initialLifecycleEvents: string[] = ['init', 'DOMContentLoaded', 'load'];

  send(message: string): void {
    const msg = JSON.parse(message) as SentMessage;
    this.sentMessages.push(msg);
    queueMicrotask(() => {
      const errorMessage = this.errorFor?.(msg);
      if (errorMessage) {
        this.onmessage?.(
          JSON.stringify({
            id: msg.id,
            sessionId: msg.sessionId,
            error: {code: -32000, message: errorMessage},
          }),
        );
        return;
      }
      if (msg.method === 'Target.setAutoAttach' && !msg.sessionId) {
        this.onBrowserAutoAttach?.();
      }
      if (msg.method === 'Target.setAutoAttach' && msg.sessionId) {
        this.onSessionAutoAttach?.(msg.sessionId);
      }
      this.onCommand?.(msg);
      let result: Record<string, unknown> = {};
      if (msg.method === 'Page.getFrameTree') {
        result = {frameTree: {frame: this.frame}};
      } else if (msg.method === 'Runtime.createIsolatedWorld') {
        result = {executionContextId: 1};
      } else if (
        msg.method === 'Page.setLifecycleEventsEnabled' &&
        (msg.params as {enabled?: boolean} | undefined)?.enabled
      ) {
        for (const name of this.initialLifecycleEvents) {
          this.emitEvent(
            'Page.lifecycleEvent',
            {
              frameId: this.frame['id'],
              loaderId: this.frame['loaderId'],
              name,
              timestamp: 1,
            },
            msg.sessionId,
          );
        }
      }
      this.onmessage?.(
        JSON.stringify({id: msg.id, sessionId: msg.sessionId, result}),
      );
    });
  }

  emitEvent(method: string, params: unknown, sessionId?: string): void {
    this.onmessage?.(JSON.stringify({method, params, sessionId}));
  }

  close(): void {
    this.onclose?.();
  }
}

function makeTargetInfo(
  targetId: string,
  type: string,
  overrides: Partial<Protocol.Target.TargetInfo> = {},
): Protocol.Target.TargetInfo {
  return {
    targetId,
    type,
    title: 'Example',
    url: 'https://example.com/',
    attached: true,
    canAccessOpener: false,
    ...overrides,
  };
}

function targetIds(targets: Target[]): string[] {
  return targets.map(target => {
    return (target as CdpTarget)._targetId;
  });
}

function createHarness(
  options: {
    defaultViewport?: Viewport;
    isPageTarget?: IsPageTargetCallback;
    blocklist?: string[];
    allowlist?: string[];
  } = {},
) {
  const transport = new MockTransport();
  const noopLogger = () => {
    return undefined;
  };
  const connection = new Connection(
    'ws://127.0.0.1:9222/devtools/browser/test',
    transport,
    0,
    undefined,
    false,
    undefined,
    noopLogger,
  );
  const browser = new CdpBrowser(
    connection,
    [],
    options.defaultViewport,
    undefined,
    undefined,
    undefined,
    options.isPageTarget,
    undefined,
    undefined,
    undefined,
    undefined,
    options.blocklist,
    options.allowlist,
    noopLogger,
  );

  const flush = async () => {
    await new Promise(resolve => {
      setTimeout(resolve, 0);
    });
  };

  const attachChild = (
    parentSessionId: string,
    targetId: string,
    type: string,
    overrides: Partial<Protocol.Target.TargetInfo> = {},
  ) => {
    const sessionId = `session-${targetId}`;
    let info = makeTargetInfo(targetId, type, overrides);
    transport.emitEvent('Target.targetCreated', {targetInfo: info});
    transport.emitEvent(
      'Target.attachedToTarget',
      {sessionId, targetInfo: info, waitingForDebugger: false},
      parentSessionId,
    );
    return {
      sessionId,
      update(changes: Partial<Protocol.Target.TargetInfo>) {
        info = {...info, ...changes};
        transport.emitEvent('Target.targetInfoChanged', {targetInfo: info});
      },
      detach() {
        transport.emitEvent(
          'Target.detachedFromTarget',
          {sessionId},
          parentSessionId,
        );
      },
    };
  };

  const attachTab = (id: string, url = 'https://example.com/') => {
    const tab = attachTabWithoutPage(id, {url});
    const page = attachChild(tab.tabSessionId, `page-${id}`, 'page', {url});
    return {...tab, page};
  };

  /**
   * Attaches a tab target without a page target, like Chrome does for a
   * discarded tab.
   */
  const attachTabWithoutPage = (
    id: string,
    overrides: Partial<Protocol.Target.TargetInfo> = {},
  ) => {
    const tabId = `tab-${id}`;
    const tabSessionId = `session-${tabId}`;
    let tabInfo = makeTargetInfo(tabId, 'tab', overrides);
    transport.emitEvent('Target.targetCreated', {targetInfo: tabInfo});
    transport.emitEvent('Target.attachedToTarget', {
      sessionId: tabSessionId,
      targetInfo: tabInfo,
      waitingForDebugger: false,
    });

    return {
      tabSessionId,
      update(changes: Partial<Protocol.Target.TargetInfo>) {
        tabInfo = {...tabInfo, ...changes};
        transport.emitEvent('Target.targetInfoChanged', {targetInfo: tabInfo});
      },
      close() {
        transport.emitEvent('Target.detachedFromTarget', {
          sessionId: tabSessionId,
        });
      },
    };
  };

  return {
    browser,
    transport,
    flush,
    attachChild,
    attachTab,
    attachTabWithoutPage,
    async attach() {
      await browser._attach(undefined);
      await flush();
    },
  };
}

function recordTargetEvents(h: ReturnType<typeof createHarness>): string[] {
  const events: string[] = [];
  for (const name of [
    'targetcreated',
    'targetchanged',
    'targetdestroyed',
  ] as const) {
    h.browser.on(name, target => {
      events.push(`${name}:${(target as CdpTarget)._targetId}`);
    });
  }
  return events;
}

function findTarget(h: ReturnType<typeof createHarness>, id: string): Target {
  const target = h.browser.targets().find(target => {
    return (target as CdpTarget)._targetId === id;
  });
  if (!target) {
    throw new Error(`Missing target ${id}`);
  }
  return target;
}

describe('CdpTarget', function () {
  it('should report tab targets and their page targets', async () => {
    const h = createHarness();
    await h.attach();
    const events = recordTargetEvents(h);

    h.attachTab('main');
    await h.flush();

    expect(events).toEqual([
      'targetcreated:tab-main',
      'targetcreated:page-main',
    ]);
    expect(targetIds(h.browser.targets())).toEqual(['tab-main', 'page-main']);

    const tab = findTarget(h, 'tab-main');
    const pageTarget = findTarget(h, 'page-main');
    expect(tab.type()).toBe('tab');
    expect(tab.parent()).toBeUndefined();
    expect(tab.subtype()).toBeUndefined();
    expect(pageTarget.type()).toBe('page');
    expect(pageTarget.parent()).toBe(tab);
    expect(pageTarget.subtype()).toBeUndefined();
  });

  it('should not treat a tab target with a DevTools URL as a page target', async () => {
    const h = createHarness();
    await h.attach();
    h.attachTab('devtools', 'devtools://devtools/bundled/devtools_app.html');
    await h.flush();

    const tab = findTarget(h, 'tab-devtools');
    expect(tab).toBeInstanceOf(OtherTarget);
    const page = (await findTarget(h, 'page-devtools').page())!;
    expect(page).not.toBeNull();
    await expect(tab.page()).resolves.toBe(page);
  });

  it('should return one page for each tab', async () => {
    const h = createHarness();
    await h.attach();
    h.attachTab('main');
    await h.flush();

    const tab = findTarget(h, 'tab-main');
    const pageTarget = findTarget(h, 'page-main');
    const page = (await pageTarget.page())!;
    expect(page).not.toBeNull();
    await expect(tab.page()).resolves.toBe(page);
    await expect(tab.asPage()).resolves.toBe(page);
    await expect(h.browser.pages()).resolves.toEqual([page]);
    expect(page.target()).toBe(pageTarget);
    expect(page.target().parent()).toBe(tab);
  });

  it('should report prerender targets without creating a page for them', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTab('main');
    await h.flush();
    const page = (await findTarget(h, 'page-main').page())!;
    const events = recordTargetEvents(h);

    h.attachChild(tab.tabSessionId, 'page-prerender', 'page', {
      subtype: 'prerender',
      url: 'https://example.com/prerender',
    });
    await h.flush();

    expect(events).toEqual(['targetcreated:page-prerender']);
    const prerenderTarget = findTarget(h, 'page-prerender');
    expect(prerenderTarget.subtype()).toBe('prerender');
    expect(prerenderTarget.parent()).toBe(findTarget(h, 'tab-main'));
    await expect(prerenderTarget.page()).resolves.toBeNull();
    await expect(prerenderTarget.asPage()).rejects.toThrow(
      'Cannot create a page for a prerender target.',
    );
    await expect(findTarget(h, 'tab-main').page()).resolves.toBe(page);
    await expect(h.browser.pages()).resolves.toEqual([page]);
  });

  it('should keep the page when a prerendered target activates', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTab('main');
    await h.flush();
    const page = (await findTarget(h, 'page-main').page())!;
    const prerender = h.attachChild(
      tab.tabSessionId,
      'page-prerender',
      'page',
      {subtype: 'prerender', url: 'https://example.com/prerender'},
    );
    await h.flush();
    const events = recordTargetEvents(h);

    // Chrome detaches the old primary target before it activates the
    // prerendered target. The transport handles each CDP message fully
    // before the next one.
    tab.page.detach();
    await h.flush();
    prerender.update({subtype: undefined});
    await h.flush();

    expect(events).toEqual([
      'targetdestroyed:page-main',
      'targetchanged:page-prerender',
    ]);
    const activatedTarget = findTarget(h, 'page-prerender');
    expect(activatedTarget.subtype()).toBeUndefined();
    expect(findTarget(h, 'tab-main').url()).toBe(
      'https://example.com/prerender',
    );
    expect(page.target()).toBe(activatedTarget);
    await expect(activatedTarget.page()).resolves.toBe(page);
    await expect(activatedTarget.asPage()).resolves.toBe(page);
    await expect(findTarget(h, 'tab-main').page()).resolves.toBe(page);
    await expect(h.browser.pages()).resolves.toEqual([page]);
  });

  it('should return the live URL of the primary child target for a tab target', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTabWithoutPage('main', {url: ''});
    const page = h.attachChild(tab.tabSessionId, 'page-main', 'page', {
      url: 'about:blank',
    });
    await h.flush();

    const tabTarget = findTarget(h, 'tab-main');
    expect(tabTarget.url()).toBe('about:blank');

    // Chrome does not emit Target.targetInfoChanged for tab targets on normal
    // navigations; only the primary page target updates.
    page.update({url: 'https://example.com/navigated'});
    await h.flush();
    expect(tabTarget.url()).toBe('https://example.com/navigated');

    // A prerender child must not override the primary child's URL.
    h.attachChild(tab.tabSessionId, 'page-prerender', 'page', {
      subtype: 'prerender',
      url: 'https://example.com/prerender',
    });
    await h.flush();
    expect(tabTarget.url()).toBe('https://example.com/navigated');
  });

  it('should fall back to the tab target URL when no primary child has a URL', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTabWithoutPage('main', {
      url: 'https://example.com/tab',
    });
    await h.flush();

    const tabTarget = findTarget(h, 'tab-main');
    expect(tabTarget.url()).toBe('https://example.com/tab');

    // A tab with only a prerender child still falls back to its own URL.
    h.attachChild(tab.tabSessionId, 'page-prerender', 'page', {
      subtype: 'prerender',
      url: 'https://example.com/prerender',
    });
    await h.flush();
    expect(tabTarget.url()).toBe('https://example.com/tab');

    // A primary child with an empty URL also falls back to the tab's own URL.
    const page = h.attachChild(tab.tabSessionId, 'page-main', 'page', {
      url: '',
    });
    await h.flush();
    expect(tabTarget.url()).toBe('https://example.com/tab');

    page.update({url: 'https://example.com/live'});
    await h.flush();
    expect(tabTarget.url()).toBe('https://example.com/live');
  });

  it('should emit targetchanged for tab and page targets when the URL changes', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTab('main');
    await h.flush();
    const events = recordTargetEvents(h);

    tab.update({url: 'https://example.com/next'});
    tab.page.update({url: 'https://example.com/next'});
    await h.flush();

    expect(events).toEqual([
      'targetchanged:tab-main',
      'targetchanged:page-main',
    ]);
  });

  it('should not emit targetchanged when only the title changes', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTab('main');
    await h.flush();
    const events = recordTargetEvents(h);

    tab.page.update({title: 'New title'});
    await h.flush();

    expect(events).toEqual([]);
  });

  it('should emit targetdestroyed for prerender targets that never activate', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTab('main');
    const prerender = h.attachChild(
      tab.tabSessionId,
      'page-prerender',
      'page',
      {subtype: 'prerender', url: 'https://example.com/prerender'},
    );
    await h.flush();
    const events = recordTargetEvents(h);

    prerender.detach();
    await h.flush();

    expect(events).toEqual(['targetdestroyed:page-prerender']);
    expect(targetIds(h.browser.targets())).toEqual(['tab-main', 'page-main']);
  });

  it('should emit targetdestroyed for the page and the tab when a tab closes', async () => {
    const h = createHarness();
    await h.attach();
    const tab = h.attachTab('main');
    await h.flush();
    const page = (await findTarget(h, 'page-main').page())!;
    const events = recordTargetEvents(h);

    tab.page.detach();
    tab.close();
    await h.flush();

    expect(events).toEqual([
      'targetdestroyed:page-main',
      'targetdestroyed:tab-main',
    ]);
    expect(h.browser.targets()).toEqual([]);
    expect(page.isClosed()).toBe(true);
    await expect(h.browser.pages()).resolves.toEqual([]);
  });

  it('should force a page with asPage() for a tab whose content is not a page target', async () => {
    const h = createHarness({
      isPageTarget: () => {
        return false;
      },
    });
    await h.attach();
    h.attachTab('main');
    await h.flush();

    const tab = findTarget(h, 'tab-main');
    await expect(tab.page()).resolves.toBeNull();
    await expect(h.browser.pages()).resolves.toEqual([]);
    const page = await tab.asPage();
    expect(page).toBeTruthy();
    expect(page.target()).toBe(findTarget(h, 'page-main'));
  });

  it('should not give a page that failed to set its viewport to an activated target', async () => {
    const viewport = {width: 800, height: 600};
    const h = createHarness({defaultViewport: viewport});
    await h.attach();
    const tab = h.attachTab('main');
    const prerender = h.attachChild(
      tab.tabSessionId,
      'page-prerender',
      'page',
      {subtype: 'prerender', url: 'https://example.com/prerender'},
    );
    await h.flush();

    // The first viewport command fails with an error that is not a
    // closed-target error.
    let failed = false;
    h.transport.errorFor = msg => {
      if (
        !failed &&
        msg.method === 'Emulation.setDeviceMetricsOverride' &&
        msg.sessionId === tab.page.sessionId
      ) {
        failed = true;
        return 'Viewport failure';
      }
      return undefined;
    };
    await expect(findTarget(h, 'page-main').page()).rejects.toThrow(
      'Viewport failure',
    );

    tab.page.detach();
    await h.flush();
    prerender.update({subtype: undefined});
    await h.flush();

    // The activated target creates a new page instead of the broken one.
    const page = (await findTarget(h, 'page-prerender').page())!;
    expect(page.viewport()).toEqual(viewport);
  });

  describe('unloaded tabs', function () {
    it('should not report targets as unloaded by default', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTab('main');
      await h.flush();

      expect(findTarget(h, 'tab-main').isUnloaded()).toBe(false);
      expect(findTarget(h, 'page-main').isUnloaded()).toBe(false);
    });

    it('should only report tab targets as unloaded', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTab('main');
      await h.flush();

      tab.page.update({subtype: 'unloaded'});
      await h.flush();

      expect(findTarget(h, 'page-main').isUnloaded()).toBe(false);
    });

    it('should report a tab as unloaded and close its page when Chrome discards it', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTab('main');
      await h.flush();
      const page = (await findTarget(h, 'page-main').page())!;
      const events = recordTargetEvents(h);

      tab.page.detach();
      tab.update({subtype: 'unloaded'});
      await h.flush();

      // The order of the events is not defined.
      expect(events.sort()).toEqual([
        'targetchanged:tab-main',
        'targetdestroyed:page-main',
      ]);
      const tabTarget = findTarget(h, 'tab-main');
      expect(tabTarget.isUnloaded()).toBe(true);
      expect(tabTarget.subtype()).toBe('unloaded');
      expect(page.isClosed()).toBe(true);
      await expect(tabTarget.page()).resolves.toBeNull();
      await expect(tabTarget.asPage()).rejects.toThrow(
        'The tab target has no page.',
      );
      await expect(h.browser.pages()).resolves.toEqual([]);
    });

    it('should close the page when the tab becomes unloaded before its page target detaches', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTab('main');
      await h.flush();
      const page = (await findTarget(h, 'page-main').page())!;
      let closeEvents = 0;
      page.on('close', () => {
        closeEvents++;
      });

      // While the page target is still attached (for example, on a renderer
      // crash), the page stays open.
      tab.update({subtype: 'unloaded'});
      await h.flush();

      expect(findTarget(h, 'tab-main').isUnloaded()).toBe(true);
      expect(page.isClosed()).toBe(false);
      await expect(findTarget(h, 'tab-main').page()).resolves.toBe(page);
      await expect(h.browser.pages()).resolves.toEqual([page]);

      // Once the page target detaches (in-place discard), the page closes.
      tab.page.detach();
      await h.flush();

      expect(page.isClosed()).toBe(true);
      expect(closeEvents).toBe(1);
      await expect(findTarget(h, 'tab-main').page()).resolves.toBeNull();
      await expect(h.browser.pages()).resolves.toEqual([]);

      tab.close();
      await h.flush();
      expect(closeEvents).toBe(1);
    });

    it(
      'should connect to a browser with an unloaded tab',
      {timeout: 5000},
      async () => {
        const h = createHarness();
        // An unloaded tab without a page attaches no child.
        h.transport.onBrowserAutoAttach = () => {
          h.attachTabWithoutPage('main', {subtype: 'unloaded'});
        };

        await h.attach();

        expect(targetIds(h.browser.targets())).toEqual(['tab-main']);
        expect(findTarget(h, 'tab-main').isUnloaded()).toBe(true);
        await expect(h.browser.pages()).resolves.toEqual([]);
      },
    );

    it(
      'should wait for the page of a loaded tab when Puppeteer connects',
      {timeout: 5000},
      async () => {
        const h = createHarness();
        h.transport.onBrowserAutoAttach = () => {
          h.attachTabWithoutPage('main');
        };
        h.transport.onSessionAutoAttach = sessionId => {
          if (sessionId === 'session-tab-main') {
            h.attachChild(sessionId, 'page-main', 'page');
          }
        };

        await h.attach();

        expect(targetIds(h.browser.targets())).toEqual([
          'tab-main',
          'page-main',
        ]);
        const page = await findTarget(h, 'tab-main').page();
        expect(page).not.toBeNull();
        await expect(h.browser.pages()).resolves.toEqual([page]);
      },
    );

    it('should report a tab that is unloaded when Puppeteer attaches', async () => {
      const h = createHarness();
      await h.attach();
      const events = recordTargetEvents(h);

      h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      expect(events).toEqual(['targetcreated:tab-main']);
      const tabTarget = findTarget(h, 'tab-main');
      expect(tabTarget.isUnloaded()).toBe(true);
      expect(tabTarget.url()).toBe('https://example.com/');
      await expect(tabTarget.page()).resolves.toBeNull();
      await expect(h.browser.pages()).resolves.toEqual([]);
    });

    it('should give a new page to an unloaded tab that loads again', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();
      const events = recordTargetEvents(h);

      h.attachChild(tab.tabSessionId, 'page-main', 'page');
      tab.update({subtype: undefined});
      await h.flush();

      // The order of the events is not defined.
      expect(events.sort()).toEqual([
        'targetchanged:tab-main',
        'targetcreated:page-main',
      ]);
      const tabTarget = findTarget(h, 'tab-main');
      expect(tabTarget.isUnloaded()).toBe(false);
      const page = (await tabTarget.page())!;
      expect(page).not.toBeNull();
      expect(page.target()).toBe(findTarget(h, 'page-main'));
      await expect(h.browser.pages()).resolves.toEqual([page]);
    });

    it('should load an unloaded tab via Target.loadTarget and return its page', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      const tabTarget = findTarget(h, 'tab-main');
      h.transport.onCommand = msg => {
        if (msg.method === 'Target.loadTarget') {
          // Prerender children must be ignored; only the primary child resolves load().
          h.attachChild(tab.tabSessionId, 'page-prerender', 'page', {
            subtype: 'prerender',
          });
          h.attachChild(tab.tabSessionId, 'page-main', 'page');
          tab.update({subtype: undefined});
        }
      };

      const page = await tabTarget.load();
      expect(
        h.transport.sentMessages.filter(m => {
          return m.method === 'Target.loadTarget';
        }),
      ).toEqual([
        expect.objectContaining({
          method: 'Target.loadTarget',
          params: {targetId: 'tab-main'},
        }),
      ]);
      expect(page.target()).toBe(findTarget(h, 'page-main'));
      await expect(tabTarget.page()).resolves.toBe(page);
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
    });

    it('should return the existing page for an already loaded or crashed tab without calling Target.loadTarget', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTab('main');
      await h.flush();

      const tabTarget = findTarget(h, 'tab-main');
      const existingPage = (await tabTarget.page())!;

      // Already loaded tab.
      await expect(tabTarget.load()).resolves.toBe(existingPage);

      // Crashed tab: subtype is 'unloaded' while the primary child target stays attached.
      tab.update({subtype: 'unloaded'});
      await h.flush();
      expect(tabTarget.isUnloaded()).toBe(true);
      await expect(tabTarget.load()).resolves.toBe(existingPage);

      expect(
        h.transport.sentMessages.filter(m => {
          return m.method === 'Target.loadTarget';
        }),
      ).toEqual([]);
    });

    it('should reject load() for non-tab targets and closed tab targets', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTab('main');
      await h.flush();

      const pageTarget = findTarget(h, 'page-main');
      await expect(pageTarget.load()).rejects.toThrow(
        'Only tab targets can be loaded.',
      );

      const tabTarget = findTarget(h, 'tab-main');
      tab.page.detach();
      tab.close();
      await h.flush();

      await expect(tabTarget.load()).rejects.toThrow(TargetCloseError);
    });

    it('should reject load() when Target.loadTarget fails without leaking listeners', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      h.transport.errorFor = msg => {
        if (msg.method === 'Target.loadTarget') {
          return 'Invalid target id';
        }
        return undefined;
      };

      const tabTarget = findTarget(h, 'tab-main');
      await expect(tabTarget.load()).rejects.toThrow('Invalid target id');
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
    });

    it('should reject load() if the tab closes while loading', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      const tabTarget = findTarget(h, 'tab-main');
      const loadPromise = tabTarget.load();
      await h.flush();
      tab.close();

      await expect(loadPromise).rejects.toThrow(TargetCloseError);
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
      expect(h.browser.listenerCount('disconnected')).toBe(0);
    });

    it('should reject load() if the browser disconnects while loading', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      const tabTarget = findTarget(h, 'tab-main');
      const loadPromise = tabTarget.load({timeout: 0});
      await h.flush();
      await h.browser.disconnect();

      await expect(loadPromise).rejects.toThrow(TargetCloseError);
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
      expect(h.browser.listenerCount('disconnected')).toBe(0);
    });

    it('should reject load() after the browser has disconnected', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTab('loaded');
      h.attachTabWithoutPage('unloaded', {subtype: 'unloaded'});
      await h.flush();

      const loadedTab = findTarget(h, 'tab-loaded');
      const unloadedTab = findTarget(h, 'tab-unloaded');
      // Populate cached pagePromise on the loaded tab before disconnecting.
      await loadedTab.page();

      await h.browser.disconnect();

      await expect(loadedTab.load()).rejects.toThrow(TargetCloseError);
      await expect(unloadedTab.load()).rejects.toThrow(TargetCloseError);
    });

    it('should reject load() on timeout without leaking listeners', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      const tabTarget = findTarget(h, 'tab-main');
      await expect(tabTarget.load({timeout: 10})).rejects.toThrow(TimeoutError);
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
    });

    it('should reject load() on AbortSignal abort without leaking listeners', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      const tabTarget = findTarget(h, 'tab-main');

      // Already-aborted signal should reject without sending Target.loadTarget.
      const abortedController = new AbortController();
      abortedController.abort(new Error('Already aborted'));
      await expect(
        tabTarget.load({signal: abortedController.signal}),
      ).rejects.toThrow('Already aborted');
      expect(
        h.transport.sentMessages.filter(m => {
          return m.method === 'Target.loadTarget';
        }),
      ).toEqual([]);

      // Signal aborted while waiting.
      const controller = new AbortController();
      const loadPromise = tabTarget.load({signal: controller.signal});
      await h.flush();
      controller.abort(new Error('Aborted while loading'));

      await expect(loadPromise).rejects.toThrow('Aborted while loading');
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
    });

    it('should handle concurrent load() calls cleanly', async () => {
      const h = createHarness();
      await h.attach();
      const tab = h.attachTabWithoutPage('main', {subtype: 'unloaded'});
      await h.flush();

      const tabTarget = findTarget(h, 'tab-main');
      const load1 = tabTarget.load();
      const load2 = tabTarget.load();
      await h.flush();

      h.attachChild(tab.tabSessionId, 'page-main', 'page');
      tab.update({subtype: undefined});

      const [page1, page2] = await Promise.all([load1, load2]);
      expect(page1).toBe(page2);
      expect(page1.target()).toBe(findTarget(h, 'page-main'));
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
    });

    async function setupDeferredLoad(options?: {
      frame?: Record<string, unknown>;
      initialLifecycleEvents?: string[];
      tabUrl?: string;
      pageUrl?: string;
    }) {
      const h = createHarness();
      if (options?.frame) {
        h.transport.frame = options.frame;
      }
      if (options?.initialLifecycleEvents) {
        h.transport.initialLifecycleEvents = options.initialLifecycleEvents;
      }
      await h.attach();
      const tab = h.attachTabWithoutPage('main', {
        subtype: 'unloaded',
        ...(options?.tabUrl ? {url: options.tabUrl} : {}),
      });
      await h.flush();

      let child: ReturnType<typeof h.attachChild> | undefined;
      h.transport.onCommand = msg => {
        if (msg.method === 'Target.loadTarget' && !child) {
          child = h.attachChild(
            tab.tabSessionId,
            'page-main',
            'page',
            options?.pageUrl ? {url: options.pageUrl} : undefined,
          );
          tab.update({subtype: undefined});
        }
      };

      return {
        h,
        tab,
        tabTarget: findTarget(h, 'tab-main'),
        getChild: () => {
          return child!;
        },
        emitLifecycle: (loaderId: string, ...names: string[]) => {
          for (const name of names) {
            h.transport.emitEvent(
              'Page.lifecycleEvent',
              {frameId: DEFAULT_FRAME.id, loaderId, name, timestamp: 2},
              child!.sessionId,
            );
          }
        },
      };
    }

    it('should wait for the restored navigation from the initial empty document', async () => {
      // Chrome emits commit/DOMContentLoaded/load without 'init' on the
      // initial empty document while the restored URL is still in flight.
      const {h, tabTarget, getChild, emitLifecycle} = await setupDeferredLoad({
        frame: {
          ...DEFAULT_FRAME,
          loaderId: '',
          url: 'https://example.com/restored',
        },
        initialLifecycleEvents: [
          'commit',
          'DOMContentLoaded',
          'load',
          'networkAlmostIdle',
          'networkIdle',
        ],
        tabUrl: 'https://example.com/restored',
        pageUrl: 'https://example.com/restored',
      });

      let resolved = false;
      const loadPromise = tabTarget.load().then(page => {
        resolved = true;
        return page;
      });
      await h.flush();
      expect(resolved).toBe(false);

      h.transport.emitEvent(
        'Page.frameNavigated',
        {
          frame: {
            ...DEFAULT_FRAME,
            loaderId: 'loader-restored',
            url: 'https://example.com/restored',
          },
          type: 'Navigation',
        },
        getChild().sessionId,
      );
      emitLifecycle('loader-restored', 'init', 'DOMContentLoaded');
      await h.flush();
      expect(resolved).toBe(false);

      emitLifecycle('loader-restored', 'load');
      const page = await loadPromise;
      expect(page.url()).toBe('https://example.com/restored');
      expect(h.browser.listenerCount('targetcreated')).toBe(0);
      expect(h.browser.listenerCount('targetchanged')).toBe(0);
    });

    it('should respect waitUntil options when loading an unloaded tab', async () => {
      const {h, tabTarget, emitLifecycle} = await setupDeferredLoad({
        initialLifecycleEvents: ['init'],
      });

      let dclResolved = false;
      let idleResolved = false;
      const dclPromise = tabTarget
        .load({waitUntil: 'domcontentloaded'})
        .then(page => {
          dclResolved = true;
          return page;
        });
      const idlePromise = tabTarget
        .load({waitUntil: ['domcontentloaded', 'networkidle0']})
        .then(page => {
          idleResolved = true;
          return page;
        });
      await h.flush();
      expect(dclResolved).toBe(false);
      expect(idleResolved).toBe(false);

      emitLifecycle(DEFAULT_FRAME.loaderId, 'DOMContentLoaded');
      await dclPromise;
      expect(dclResolved).toBe(true);
      expect(idleResolved).toBe(false);

      emitLifecycle(DEFAULT_FRAME.loaderId, 'networkIdle');
      const page = await idlePromise;
      expect(idleResolved).toBe(true);
      expect(page.target()).toBe(findTarget(h, 'page-main'));
    });

    it('should reject load() on timeout, abort, target close, or browser disconnect while waiting for lifecycle', async () => {
      {
        const {tabTarget} = await setupDeferredLoad({
          initialLifecycleEvents: ['init'],
        });
        await expect(tabTarget.load({timeout: 20})).rejects.toThrow(
          TimeoutError,
        );
      }
      {
        const {h, tabTarget} = await setupDeferredLoad({
          initialLifecycleEvents: ['init'],
        });
        const controller = new AbortController();
        const loadPromise = tabTarget.load({signal: controller.signal});
        await h.flush();
        const cause = new Error('original cause');
        const reason = new Error('Aborted during navigation', {cause});
        controller.abort(reason);
        await expect(loadPromise).rejects.toBe(reason);
        expect(reason.cause).toBe(cause);
      }
      {
        const {h, tab, tabTarget, getChild} = await setupDeferredLoad({
          initialLifecycleEvents: ['init'],
        });
        const loadPromise = tabTarget.load();
        await h.flush();
        getChild().detach();
        tab.close();
        await expect(loadPromise).rejects.toThrow(TargetCloseError);
      }
      {
        const {h, tabTarget} = await setupDeferredLoad({
          initialLifecycleEvents: ['init'],
        });
        const loadPromise = tabTarget.load();
        await h.flush();
        await h.browser.disconnect();
        await expect(loadPromise).rejects.toThrow(TargetCloseError);
      }
    });
  });

  describe('initial connect with network restrictions', function () {
    it('should keep disallowed pre-existing service worker sessions attached with network restrictions on connect', async () => {
      const h = createHarness({
        blocklist: ['*://example.com/sw.js', '*://example.com/secret'],
      });
      h.transport.onBrowserAutoAttach = () => {
        const swInfo = makeTargetInfo('sw-1', 'service_worker', {
          url: 'https://example.com/sw.js',
        });
        h.transport.emitEvent('Target.targetCreated', {targetInfo: swInfo});
        h.transport.emitEvent('Target.attachedToTarget', {
          sessionId: 'session-sw-1',
          targetInfo: swInfo,
          waitingForDebugger: true,
        });
        h.attachTabWithoutPage('blocked', {
          url: 'https://example.com/secret',
        });
      };

      await h.attach();

      const swMessages = h.transport.sentMessages.filter(msg => {
        return msg.sessionId === 'session-sw-1';
      });
      expect(
        swMessages.some(msg => {
          return msg.method === 'Network.enable';
        }),
      ).toBe(true);
      expect(
        swMessages.some(msg => {
          return (
            msg.method === 'Network.emulateNetworkConditionsByRule' &&
            (msg.params as {offline?: boolean}).offline === true
          );
        }),
      ).toBe(true);
      expect(
        swMessages.some(msg => {
          return msg.method === 'Runtime.runIfWaitingForDebugger';
        }),
      ).toBe(true);

      const detachedSessionIds = h.transport.sentMessages
        .filter(msg => {
          return msg.method === 'Target.detachFromTarget';
        })
        .map(msg => {
          return (msg.params as {sessionId: string}).sessionId;
        });
      expect(detachedSessionIds).not.toContain('session-sw-1');
      expect(detachedSessionIds).toContain('session-tab-blocked');

      expect(targetIds(h.browser.targets())).not.toContain('sw-1');
      expect(targetIds(h.browser.targets())).not.toContain('tab-blocked');

      await h.browser.restrictNetwork(null);
      const cleared = h.transport.sentMessages.some(msg => {
        if (
          msg.sessionId !== 'session-sw-1' ||
          msg.method !== 'Network.emulateNetworkConditionsByRule'
        ) {
          return false;
        }
        const params = msg.params as {
          offline?: boolean;
          matchedNetworkConditions?: unknown[];
        };
        return (
          params.offline === false &&
          Array.isArray(params.matchedNetworkConditions) &&
          params.matchedNetworkConditions.length === 0
        );
      });
      expect(cleared).toBe(true);
    });

    it('should keep pre-existing service worker sessions outside the allowlist attached with network restrictions on connect', async () => {
      const h = createHarness({
        allowlist: ['*://example.com/app.html'],
      });
      h.transport.onBrowserAutoAttach = () => {
        const swInfo = makeTargetInfo('sw-1', 'service_worker', {
          url: 'https://example.com/sw.js',
        });
        h.transport.emitEvent('Target.targetCreated', {targetInfo: swInfo});
        h.transport.emitEvent('Target.attachedToTarget', {
          sessionId: 'session-sw-1',
          targetInfo: swInfo,
          waitingForDebugger: true,
        });
      };

      await h.attach();

      const swMessages = h.transport.sentMessages.filter(msg => {
        return msg.sessionId === 'session-sw-1';
      });
      expect(
        swMessages.some(msg => {
          return msg.method === 'Network.enable';
        }),
      ).toBe(true);
      expect(
        swMessages.some(msg => {
          if (msg.method !== 'Network.emulateNetworkConditionsByRule') {
            return false;
          }
          const params = msg.params as {
            offline?: boolean;
            matchedNetworkConditions?: Array<{
              urlPattern: string;
              offline: boolean;
            }>;
          };
          return (
            params.offline === undefined &&
            Boolean(
              params.matchedNetworkConditions?.some(rule => {
                return (
                  rule.urlPattern === '*://example.com/app.html' &&
                  rule.offline === false
                );
              }),
            ) &&
            Boolean(
              params.matchedNetworkConditions?.some(rule => {
                return rule.urlPattern === '' && rule.offline === true;
              }),
            )
          );
        }),
      ).toBe(true);

      const detachedSessionIds = h.transport.sentMessages
        .filter(msg => {
          return msg.method === 'Target.detachFromTarget';
        })
        .map(msg => {
          return (msg.params as {sessionId: string}).sessionId;
        });
      expect(detachedSessionIds).not.toContain('session-sw-1');
      expect(targetIds(h.browser.targets())).not.toContain('sw-1');
    });
  });

  describe('page initialization failure', () => {
    it('should retry page() after page initialization fails', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTab('main');
      await h.flush();

      let shouldFail = true;
      h.transport.errorFor = msg => {
        if (
          msg.method === 'Network.enable' &&
          msg.sessionId === 'session-page-main' &&
          shouldFail
        ) {
          shouldFail = false;
          return 'Network.enable timed out';
        }
        return undefined;
      };

      const pageTarget = findTarget(h, 'page-main');
      await expect(pageTarget.page()).rejects.toThrow(
        'Network.enable timed out',
      );

      const page = await pageTarget.page();
      expect(page).toBeTruthy();
      expect(page!.isClosed()).toBe(false);
      expect(await pageTarget.asPage()).toBe(page);
    });

    it('should retry asPage() after page initialization fails', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTab('main');
      await h.flush();

      let shouldFail = true;
      h.transport.errorFor = msg => {
        if (
          msg.method === 'Network.enable' &&
          msg.sessionId === 'session-page-main' &&
          shouldFail
        ) {
          shouldFail = false;
          return 'Network.enable timed out';
        }
        return undefined;
      };

      const pageTarget = findTarget(h, 'page-main');
      await expect(pageTarget.asPage()).rejects.toThrow(
        'Network.enable timed out',
      );

      const page = await pageTarget.asPage();
      expect(page).toBeTruthy();
      expect(page.isClosed()).toBe(false);
      expect(await pageTarget.page()).toBe(page);
    });

    it('should not emit duplicate browser or context network events after retry', async () => {
      const h = createHarness();
      await h.attach();
      h.attachTab('main');
      await h.flush();

      let shouldFail = true;
      h.transport.errorFor = msg => {
        if (
          msg.method === 'Network.enable' &&
          msg.sessionId === 'session-page-main' &&
          shouldFail
        ) {
          shouldFail = false;
          return 'Network.enable timed out';
        }
        return undefined;
      };

      const pageTarget = findTarget(h, 'page-main');
      const session = (pageTarget as CdpTarget)._session()!;
      const initialListenerCount = session.listenerCount('Page.frameAttached');
      await expect(pageTarget.page()).rejects.toThrow(
        'Network.enable timed out',
      );
      expect(session.listenerCount('Page.frameAttached')).toBe(
        initialListenerCount,
      );
      expect(session.listenerCount('Network.requestWillBeSent')).toBe(0);
      expect(session.listenerCount('WebMCP.toolsAdded')).toBe(0);
      await pageTarget.page();

      const browserRequests: string[] = [];
      const contextRequests: string[] = [];
      h.browser.on('request', req => {
        browserRequests.push(req.url());
      });
      h.browser.defaultBrowserContext().on('request', req => {
        contextRequests.push(req.url());
      });

      h.transport.onmessage?.(
        JSON.stringify({
          sessionId: 'session-page-main',
          method: 'Network.requestWillBeSent',
          params: {
            requestId: 'req-1',
            loaderId: 'loader-1',
            documentURL: 'https://example.com/',
            request: {
              url: 'https://example.com/data',
              method: 'GET',
              headers: {},
              initialPriority: 'High',
              referrerPolicy: 'no-referrer',
            },
            timestamp: 1,
            wallTime: 1,
            initiator: {type: 'other'},
            frameId: 'main-frame',
          },
        }),
      );
      await h.flush();

      expect(browserRequests).toEqual(['https://example.com/data']);
      expect(contextRequests).toEqual(['https://example.com/data']);
    });
  });
});
