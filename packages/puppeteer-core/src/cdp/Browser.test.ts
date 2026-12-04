/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {afterEach, describe, it} from 'node:test';

import expect from 'expect';
import sinon from 'sinon';

import type {CDPSessionEvents, CommandOptions} from '../api/CDPSession.js';
import type {Page} from '../api/Page.js';
import {EventEmitter} from '../common/EventEmitter.js';
import {TimeoutSettings} from '../common/TimeoutSettings.js';
import {Deferred} from '../util/Deferred.js';

import {CdpBrowser} from './Browser.js';
import type {CdpCDPSession} from './CdpSession.js';
import type {Connection} from './Connection.js';
import {FrameManager} from './FrameManager.js';
import type {CdpPage} from './Page.js';
import type {CdpTarget} from './Target.js';

class MockConnection extends EventEmitter<CDPSessionEvents> {
  rejectEmulateNetworkConditionsCalls = false;
  readonly command = Deferred.create<{targetId: string}>();
  commandTimeout?: number;

  send(
    _method: string,
    _params: unknown,
    options?: CommandOptions,
  ): Promise<{targetId: string}> {
    this.commandTimeout = options?.timeout;
    return this.command.valueOrThrow();
  }

  dispose(): void {
    this.disposed = true;
  }

  disposed = false;
}

describe('CdpBrowser', function () {
  afterEach(() => {
    sinon.restore();
  });

  describe('launchPWA', function () {
    it('should apply the timeout while waiting for the page target', async () => {
      const connection = new MockConnection();
      const browser = new CdpBrowser(
        connection as unknown as Connection,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => {
          return undefined;
        },
      );
      const page = {} as Page;
      const target = {
        page: async () => {
          return page;
        },
      } as unknown as CdpTarget;
      const waitForTarget = sinon
        .stub(browser, 'waitForTarget')
        .resolves(target);
      connection.command.resolve({targetId: 'tab'});

      const result = await browser.launchPWA({
        manifestId: 'https://example.com/',
        timeout: 123,
      });

      expect(result).toBe(page);
      expect(connection.commandTimeout).toBeUndefined();
      expect(waitForTarget.calledOnce).toBe(true);
      expect(waitForTarget.firstCall.args[1]).toEqual({timeout: 123});
    });
  });

  describe('close', function () {
    it('should disconnect even when the close callback throws', async () => {
      const connection = new MockConnection();
      const browser = new CdpBrowser(
        connection as unknown as Connection,
        [],
        undefined,
        undefined,
        async () => {
          throw new Error('closeBrowser failed');
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => {
          return undefined;
        },
      );

      await expect(browser.close()).resolves.toBeUndefined();
      expect(connection.disposed).toBe(true);
    });
  });

  describe('installExtension', function () {
    it('should destroy pre-existing service_worker target for the same extension id', async () => {
      const connection = new MockConnection() as MockConnection & {
        isAutoAttached: (targetId: string) => boolean;
        _session: (sessionId: string) => unknown;
        _createSession: () => Promise<unknown>;
      };
      connection.isAutoAttached = () => {
        return true;
      };
      connection._session = (sessionId: string) => {
        return {
          id: () => {
            return sessionId;
          },
          send: async () => {
            return {};
          },
        };
      };
      connection._createSession = async () => {
        return {};
      };

      const browser = new CdpBrowser(
        connection as unknown as Connection,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => {
          return undefined;
        },
      );
      const extId = 'abcdefghijklmnopabcdefghijklmnop';
      sinon.stub(connection, 'send').callsFake(async (method: string) => {
        if (method === 'Extensions.loadUnpacked') {
          const newTargetInfo = {
            targetId: 'new-sw',
            type: 'service_worker',
            title: '',
            url: `chrome-extension://${extId}/background.js`,
            attached: true,
            canAccessOpener: false,
          };
          connection.emit('Target.targetCreated', {targetInfo: newTargetInfo});
          connection.emit('Target.attachedToTarget', {
            sessionId: 'session-new',
            targetInfo: newTargetInfo,
            waitingForDebugger: false,
          });
          return {id: extId} as unknown as {targetId: string};
        }
        if (method === 'Extensions.getExtensions') {
          return {
            extensions: [
              {
                id: extId,
                name: 'Test Extension',
                version: '1.0',
                path: '/path/to/ext',
                enabled: true,
              },
            ],
          } as unknown as {targetId: string};
        }
        return {targetId: ''};
      });

      await browser._attach(undefined);

      const oldTargetInfo = {
        targetId: 'old-sw',
        type: 'service_worker',
        title: '',
        url: `chrome-extension://${extId}/background.js`,
        attached: true,
        canAccessOpener: false,
      };
      connection.emit('Target.targetCreated', {targetInfo: oldTargetInfo});
      connection.emit('Target.attachedToTarget', {
        sessionId: 'session-old',
        targetInfo: oldTargetInfo,
        waitingForDebugger: false,
      });

      const oldTarget = await browser.waitForTarget(target => {
        return target.type() === 'service_worker';
      });
      expect(browser.targets()).toContain(oldTarget);

      const destroyedTargets: CdpTarget[] = [];
      browser.on('targetdestroyed', target => {
        destroyedTargets.push(target as CdpTarget);
      });

      const extension = await browser.installExtension('/path/to/ext');
      expect(extension.id).toBe(extId);
      expect(extension.name).toBe('Test Extension');
      expect(extension.version).toBe('1.0');
      expect(browser._extension(extId)).toBe(extension);
      expect(destroyedTargets).toEqual([oldTarget]);
      expect(
        browser.targets().map(target => {
          return target._targetId;
        }),
      ).toEqual(['new-sw']);
    });
  });

  describe('extensions', function () {
    function createBrowser(handler: (method: string) => Promise<unknown>): {
      browser: CdpBrowser;
      getExtensionsCalls: () => number;
    } {
      const connection = new MockConnection();
      let getExtensionsCalls = 0;
      sinon.stub(connection, 'send').callsFake(async (method: string) => {
        if (method === 'Extensions.getExtensions') {
          getExtensionsCalls++;
        }
        return (await handler(method)) as {targetId: string};
      });
      const browser = new CdpBrowser(
        connection as unknown as Connection,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => {
          return undefined;
        },
      );
      return {
        browser,
        getExtensionsCalls: () => {
          return getExtensionsCalls;
        },
      };
    }

    function extensionInfo(id: string) {
      return {id, name: 'Ext', version: '1.0', path: '/ext', enabled: true};
    }

    async function flush(): Promise<void> {
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
    }

    it('should share one Extensions.getExtensions request between concurrent calls', async () => {
      const {browser, getExtensionsCalls} = createBrowser(async () => {
        return {extensions: [extensionInfo('a')]};
      });

      browser._prefetchExtension('a');
      const [first, second] = await Promise.all([
        browser.extensions(),
        browser.extensions(),
      ]);

      expect(getExtensionsCalls()).toBe(1);
      expect(first.get('a')).toBe(second.get('a'));
      expect(browser._extension('a')).toBe(first.get('a'));
    });

    it('should return a copy of the internal cache', async () => {
      const {browser} = createBrowser(async () => {
        return {extensions: [extensionInfo('a')]};
      });

      const extensions = await browser.extensions();
      extensions.clear();

      expect(browser._extension('a')).toBeDefined();
    });

    it('should not re-insert an extension uninstalled while a fetch was in flight', async () => {
      const staleResponse = Deferred.create<unknown>();
      let fetches = 0;
      const {browser, getExtensionsCalls} = createBrowser(async method => {
        if (method === 'Extensions.getExtensions') {
          fetches++;
          if (fetches === 1) {
            return await staleResponse.valueOrThrow();
          }
          return {extensions: []};
        }
        return {};
      });

      const pending = browser.extensions();
      await browser.uninstallExtension('a');
      staleResponse.resolve({extensions: [extensionInfo('a')]});

      expect((await pending).has('a')).toBe(false);
      expect(browser._extension('a')).toBeUndefined();
      expect(getExtensionsCalls()).toBe(2);
    });

    it('should prefetch an unknown extension at most once', async () => {
      const {browser, getExtensionsCalls} = createBrowser(async () => {
        throw new Error('Extensions domain unavailable');
      });

      browser._prefetchExtension('a');
      await flush();
      browser._prefetchExtension('a');
      await flush();

      expect(getExtensionsCalls()).toBe(1);
      expect(browser._extension('a')).toBeUndefined();
    });

    it('should allow prefetching again after uninstall', async () => {
      const {browser, getExtensionsCalls} = createBrowser(async method => {
        if (method === 'Extensions.getExtensions') {
          return {extensions: []};
        }
        return {};
      });

      browser._prefetchExtension('a');
      await flush();
      await browser.uninstallExtension('a');
      browser._prefetchExtension('a');
      await flush();

      expect(getExtensionsCalls()).toBe(2);
    });
  });

  describe('visualizeInput', function () {
    class MockFrameSession extends EventEmitter<CDPSessionEvents> {
      readonly sent: Array<{method: string; params?: unknown}> = [];

      constructor(private readonly frameId = 'main') {
        super();
      }

      id(): string {
        return this.frameId;
      }

      target(): {
        _targetId: string;
        _targetManager: () => {getFrameTarget: () => undefined};
      } {
        return {
          _targetId: this.frameId,
          _targetManager: () => {
            return {
              getFrameTarget: () => {
                return undefined;
              },
            };
          },
        };
      }

      async send(method: string, params?: unknown): Promise<unknown> {
        this.sent.push({method, params});
        if (method === 'Page.getFrameTree') {
          return {
            frameTree: {
              frame: {
                id: this.frameId,
                loaderId: 'loader-1',
                url: 'https://example.com/',
                domainAndRegistry: 'example.com',
                securityOrigin: 'https://example.com',
                mimeType: 'text/html',
                secureContextType: 'Secure',
                crossOriginIsolatedContextType: 'NotIsolated',
                gatedAPIFeatures: [],
              },
              childFrames:
                this.frameId === 'main'
                  ? [
                      {
                        frame: {
                          id: 'child-1',
                          parentId: 'main',
                          loaderId: 'loader-2',
                          url: 'https://example.com/child',
                          domainAndRegistry: 'example.com',
                          securityOrigin: 'https://example.com',
                          mimeType: 'text/html',
                          secureContextType: 'Secure',
                          crossOriginIsolatedContextType: 'NotIsolated',
                          gatedAPIFeatures: [],
                        },
                      },
                    ]
                  : undefined,
            },
          };
        }
        if (method === 'Page.createIsolatedWorld') {
          return {executionContextId: 1};
        }
        return {};
      }
    }

    function createBrowser(): CdpBrowser {
      const connection = new MockConnection();
      return new CdpBrowser(
        connection as unknown as Connection,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        false,
        undefined,
        undefined,
        undefined,
        () => {
          return undefined;
        },
      );
    }

    function createFrameManager(
      browser: CdpBrowser,
      client: MockFrameSession,
    ): FrameManager {
      const page = {
        browser: () => {
          return browser;
        },
        _inputVisualization: () => {
          return browser._inputVisualization();
        },
        isClosed: () => {
          return false;
        },
      } as unknown as CdpPage;
      return new FrameManager(
        client as unknown as CdpCDPSession,
        page,
        new TimeoutSettings(),
        () => {
          return undefined;
        },
      );
    }

    it('should update the browser default and forward to all open pages', async () => {
      const browser = createBrowser();
      const page1 = {
        visualizeInput: sinon.stub().resolves(),
      } as unknown as Page;
      const page2 = {
        visualizeInput: sinon.stub().resolves(),
      } as unknown as Page;
      sinon.stub(browser, 'pages').resolves([page1, page2]);

      expect(browser._inputVisualization()).toEqual({clicks: false});

      await browser.visualizeInput({clicks: true});
      expect(browser._inputVisualization()).toEqual({clicks: true});
      expect((page1.visualizeInput as sinon.SinonStub).firstCall.args).toEqual([
        {clicks: true},
      ]);
      expect((page2.visualizeInput as sinon.SinonStub).firstCall.args).toEqual([
        {clicks: true},
      ]);

      await browser.visualizeInput(null);
      expect(browser._inputVisualization()).toEqual({clicks: false});
      expect((page1.visualizeInput as sinon.SinonStub).secondCall.args).toEqual(
        [null],
      );
    });

    it('should apply input visualization to new and existing frames and OOPIFs', async () => {
      const browser = createBrowser();
      sinon.stub(browser, 'pages').resolves([]);
      await browser.visualizeInput({clicks: true});

      const mainSession = new MockFrameSession('main');
      const frameManager = createFrameManager(browser, mainSession);
      await frameManager.initialize(mainSession as unknown as CdpCDPSession);

      expect(
        mainSession.sent.filter(c => {
          return c.method === 'Page.setInputVisualization';
        }),
      ).toEqual([
        {method: 'Page.setInputVisualization', params: {clicks: true}},
      ]);

      // Attach an out-of-process iframe for child-1; it should inherit the
      // page's setting on initialize.
      const oopifSession = new MockFrameSession('child-1');
      const childFrame = frameManager.frame('child-1')!;
      childFrame.updateClient(oopifSession as unknown as CdpCDPSession);
      await frameManager.initialize(
        oopifSession as unknown as CdpCDPSession,
        childFrame,
      );
      expect(
        oopifSession.sent.filter(c => {
          return c.method === 'Page.setInputVisualization';
        }),
      ).toEqual([
        {method: 'Page.setInputVisualization', params: {clicks: true}},
      ]);

      // Disabling via setInputVisualization(null) sends {clicks: false} to
      // both the main frame session and the OOPIF session.
      await frameManager.setInputVisualization(null);
      expect(
        mainSession.sent.filter(c => {
          return c.method === 'Page.setInputVisualization';
        }),
      ).toEqual([
        {method: 'Page.setInputVisualization', params: {clicks: true}},
        {method: 'Page.setInputVisualization', params: {clicks: false}},
      ]);
      expect(
        oopifSession.sent.filter(c => {
          return c.method === 'Page.setInputVisualization';
        }),
      ).toEqual([
        {method: 'Page.setInputVisualization', params: {clicks: true}},
        {method: 'Page.setInputVisualization', params: {clicks: false}},
      ]);
    });
  });
});
