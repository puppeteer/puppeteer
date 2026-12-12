/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import type {ProtocolMapping} from 'devtools-protocol/types/protocol-mapping.js';
import expect from 'expect';

import {CDPSession} from '../api/CDPSession.js';
import type {Connection} from '../cdp/Connection.js';
import {Deferred} from '../util/Deferred.js';

import {CSSCoverage, JSCoverage} from './Coverage.js';

class MockCDPSession extends CDPSession {
  onSend?: (method: string, params?: unknown) => Promise<unknown>;

  override id(): string {
    return '1';
  }

  override connection(): Connection | undefined {
    return undefined;
  }

  override get detached(): boolean {
    return false;
  }

  override async send<T extends keyof ProtocolMapping.Commands>(
    method: T,
    params?: ProtocolMapping.Commands[T]['paramsType'][0],
  ): Promise<ProtocolMapping.Commands[T]['returnType']> {
    if (this.onSend) {
      return (await this.onSend(
        method,
        params,
      )) as ProtocolMapping.Commands[T]['returnType'];
    }
    return {} as ProtocolMapping.Commands[T]['returnType'];
  }

  override async detach(): Promise<void> {}
}

describe('Coverage', () => {
  describe('JSCoverage', () => {
    it('resets state and cleans up listeners when start() fails', async () => {
      const client = new MockCDPSession();
      let shouldFail = true;
      client.onSend = async method => {
        if (method === 'Profiler.startPreciseCoverage' && shouldFail) {
          throw new Error('Failed to start precise coverage');
        }
        return {result: []};
      };
      const coverage = new JSCoverage(client);

      await expect(coverage.start()).rejects.toThrow(
        'Failed to start precise coverage',
      );
      expect(client.listenerCount('Debugger.scriptParsed')).toBe(0);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(0);

      shouldFail = false;
      await coverage.start();
      const entries = await coverage.stop();
      expect(entries).toEqual([]);
      expect(client.listenerCount('Debugger.scriptParsed')).toBe(0);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(0);
    });

    it('cleans up listeners when stop() fails', async () => {
      const client = new MockCDPSession();
      client.onSend = async method => {
        if (method === 'Profiler.takePreciseCoverage') {
          throw new Error('Target closed');
        }
        return {};
      };
      const coverage = new JSCoverage(client);

      await coverage.start();
      await expect(coverage.stop()).rejects.toThrow('Target closed');
      expect(client.listenerCount('Debugger.scriptParsed')).toBe(0);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(0);

      await coverage.start();
    });

    it('does not clobber a subsequent start() when an earlier start() fails after stop()', async () => {
      const client = new MockCDPSession();
      const pendingStart = Deferred.create<unknown>();
      let firstStart = true;
      client.onSend = async method => {
        if (method === 'Profiler.startPreciseCoverage' && firstStart) {
          firstStart = false;
          return await pendingStart.valueOrThrow();
        }
        return {result: []};
      };
      const coverage = new JSCoverage(client);

      const firstStartPromise = coverage.start();
      await coverage.stop();
      await coverage.start();

      pendingStart.reject(new Error('CDP error'));
      await expect(firstStartPromise).rejects.toThrow('CDP error');

      expect(client.listenerCount('Debugger.scriptParsed')).toBe(1);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(1);
      await coverage.stop();
      expect(client.listenerCount('Debugger.scriptParsed')).toBe(0);
    });

    it('ignores stale Debugger.getScriptSource responses after navigation reset', async () => {
      const client = new MockCDPSession();
      const staleSource = Deferred.create<{scriptSource: string}>();
      client.onSend = async (method, params: any) => {
        if (method === 'Debugger.getScriptSource') {
          if (params.scriptId === 'old-script') {
            return await staleSource.valueOrThrow();
          }
          return {scriptSource: 'console.log("new");'};
        }
        if (method === 'Profiler.takePreciseCoverage') {
          return {
            result: [
              {
                scriptId: 'old-script',
                url: 'https://example.com/old.js',
                functions: [],
              },
              {
                scriptId: 'new-script',
                url: 'https://example.com/new.js',
                functions: [],
              },
            ],
          };
        }
        return {};
      };
      const coverage = new JSCoverage(client);
      await coverage.start({resetOnNavigation: true});

      client.emit('Debugger.scriptParsed', {
        scriptId: 'old-script',
        url: 'https://example.com/old.js',
        startLine: 0,
        startColumn: 0,
        endLine: 0,
        endColumn: 10,
        executionContextId: 1,
        hash: 'h1',
        buildId: '',
      });
      client.emit('Runtime.executionContextsCleared', undefined);
      client.emit('Debugger.scriptParsed', {
        scriptId: 'new-script',
        url: 'https://example.com/new.js',
        startLine: 0,
        startColumn: 0,
        endLine: 0,
        endColumn: 10,
        executionContextId: 2,
        hash: 'h2',
        buildId: '',
      });

      staleSource.resolve({scriptSource: 'console.log("stale");'});
      await new Promise(resolve => {
        return setTimeout(resolve, 10);
      });

      const entries = await coverage.stop();
      expect(
        entries.map(entry => {
          return entry.url;
        }),
      ).toEqual(['https://example.com/new.js']);
    });

    it('does not clobber a subsequent start() while stop() is pending', async () => {
      const client = new MockCDPSession();
      const pendingStop = Deferred.create<unknown>();
      const pendingSource = Deferred.create<{scriptSource: string}>();
      let stopCount = 0;
      client.onSend = async (method, params: any) => {
        if (method === 'Profiler.takePreciseCoverage') {
          stopCount++;
          if (stopCount === 1) {
            return await pendingStop.valueOrThrow();
          }
          return {
            result: [
              {
                scriptId: 'script-2',
                url: 'https://example.com/2.js',
                functions: [],
              },
            ],
          };
        }
        if (
          method === 'Debugger.getScriptSource' &&
          params.scriptId === 'script-2'
        ) {
          return await pendingSource.valueOrThrow();
        }
        return {};
      };
      const coverage = new JSCoverage(client);

      await coverage.start();
      const firstStopPromise = coverage.stop();

      await coverage.start();
      client.emit('Debugger.scriptParsed', {
        scriptId: 'script-2',
        url: 'https://example.com/2.js',
        startLine: 0,
        startColumn: 0,
        endLine: 0,
        endColumn: 10,
        executionContextId: 1,
        hash: 'h2',
        buildId: '',
      });

      pendingStop.resolve({result: []});
      await firstStopPromise;

      expect(client.listenerCount('Debugger.scriptParsed')).toBe(1);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(1);

      pendingSource.resolve({scriptSource: 'console.log(2);'});
      await new Promise(resolve => {
        return setTimeout(resolve, 10);
      });

      const entries = await coverage.stop();
      expect(
        entries.map(entry => {
          return entry.url;
        }),
      ).toEqual(['https://example.com/2.js']);
      expect(client.listenerCount('Debugger.scriptParsed')).toBe(0);
    });
  });

  describe('CSSCoverage', () => {
    it('resets state and cleans up listeners when start() fails', async () => {
      const client = new MockCDPSession();
      let shouldFail = true;
      client.onSend = async method => {
        if (method === 'CSS.startRuleUsageTracking' && shouldFail) {
          throw new Error('Failed to start rule usage tracking');
        }
        return {ruleUsage: []};
      };
      const coverage = new CSSCoverage(client);

      await expect(coverage.start()).rejects.toThrow(
        'Failed to start rule usage tracking',
      );
      expect(client.listenerCount('CSS.styleSheetAdded')).toBe(0);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(0);

      shouldFail = false;
      await coverage.start();
      const entries = await coverage.stop();
      expect(entries).toEqual([]);
      expect(client.listenerCount('CSS.styleSheetAdded')).toBe(0);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(0);
    });

    it('cleans up listeners when stop() fails', async () => {
      const client = new MockCDPSession();
      client.onSend = async method => {
        if (method === 'CSS.stopRuleUsageTracking') {
          throw new Error('Target closed');
        }
        return {};
      };
      const coverage = new CSSCoverage(client);

      await coverage.start();
      await expect(coverage.stop()).rejects.toThrow('Target closed');
      expect(client.listenerCount('CSS.styleSheetAdded')).toBe(0);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(0);

      await coverage.start();
    });

    it('does not clobber a subsequent start() when an earlier start() fails after stop()', async () => {
      const client = new MockCDPSession();
      const pendingStart = Deferred.create<unknown>();
      let firstStart = true;
      client.onSend = async method => {
        if (method === 'CSS.startRuleUsageTracking' && firstStart) {
          firstStart = false;
          return await pendingStart.valueOrThrow();
        }
        return {ruleUsage: []};
      };
      const coverage = new CSSCoverage(client);

      const firstStartPromise = coverage.start();
      await coverage.stop();
      await coverage.start();

      pendingStart.reject(new Error('CDP error'));
      await expect(firstStartPromise).rejects.toThrow('CDP error');

      expect(client.listenerCount('CSS.styleSheetAdded')).toBe(1);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(1);
      await coverage.stop();
      expect(client.listenerCount('CSS.styleSheetAdded')).toBe(0);
    });

    it('ignores stale CSS.getStyleSheetText responses after navigation reset', async () => {
      const client = new MockCDPSession();
      const staleText = Deferred.create<{text: string}>();
      client.onSend = async (method, params: any) => {
        if (method === 'CSS.getStyleSheetText') {
          if (params.styleSheetId === 'old-sheet') {
            return await staleText.valueOrThrow();
          }
          return {text: 'body { color: blue; }'};
        }
        if (method === 'CSS.stopRuleUsageTracking') {
          return {ruleUsage: []};
        }
        return {};
      };
      const coverage = new CSSCoverage(client);
      await coverage.start({resetOnNavigation: true});

      client.emit('CSS.styleSheetAdded', {
        header: {
          styleSheetId: 'old-sheet',
          frameId: 'f1',
          sourceURL: 'https://example.com/old.css',
          origin: 'regular',
          title: '',
          disabled: false,
          isInline: false,
          isMutable: false,
          isConstructed: false,
          startLine: 0,
          startColumn: 0,
          length: 10,
          endLine: 0,
          endColumn: 10,
        },
      });
      client.emit('Runtime.executionContextsCleared', undefined);
      client.emit('CSS.styleSheetAdded', {
        header: {
          styleSheetId: 'new-sheet',
          frameId: 'f1',
          sourceURL: 'https://example.com/new.css',
          origin: 'regular',
          title: '',
          disabled: false,
          isInline: false,
          isMutable: false,
          isConstructed: false,
          startLine: 0,
          startColumn: 0,
          length: 10,
          endLine: 0,
          endColumn: 10,
        },
      });

      staleText.resolve({text: 'body { color: red; }'});
      await new Promise(resolve => {
        return setTimeout(resolve, 10);
      });

      const entries = await coverage.stop();
      expect(
        entries.map(entry => {
          return entry.url;
        }),
      ).toEqual(['https://example.com/new.css']);
    });

    it('does not clobber a subsequent start() while stop() is pending', async () => {
      const client = new MockCDPSession();
      const pendingStop = Deferred.create<unknown>();
      const pendingText = Deferred.create<{text: string}>();
      let stopCount = 0;
      client.onSend = async (method, params: any) => {
        if (method === 'CSS.stopRuleUsageTracking') {
          stopCount++;
          if (stopCount === 1) {
            return await pendingStop.valueOrThrow();
          }
          return {
            ruleUsage: [
              {
                styleSheetId: 'sheet-2',
                startOffset: 0,
                endOffset: 10,
                used: true,
              },
            ],
          };
        }
        if (
          method === 'CSS.getStyleSheetText' &&
          params.styleSheetId === 'sheet-2'
        ) {
          return await pendingText.valueOrThrow();
        }
        return {};
      };
      const coverage = new CSSCoverage(client);

      await coverage.start();
      const firstStopPromise = coverage.stop();

      await coverage.start();
      client.emit('CSS.styleSheetAdded', {
        header: {
          styleSheetId: 'sheet-2',
          frameId: 'f1',
          sourceURL: 'https://example.com/2.css',
          origin: 'regular',
          title: '',
          disabled: false,
          isInline: false,
          isMutable: false,
          isConstructed: false,
          startLine: 0,
          startColumn: 0,
          length: 10,
          endLine: 0,
          endColumn: 10,
        },
      });

      pendingStop.resolve({ruleUsage: []});
      await firstStopPromise;

      expect(client.listenerCount('CSS.styleSheetAdded')).toBe(1);
      expect(client.listenerCount('Runtime.executionContextsCleared')).toBe(1);

      pendingText.resolve({text: 'body { color: green; }'});
      await new Promise(resolve => {
        return setTimeout(resolve, 10);
      });

      const entries = await coverage.stop();
      expect(
        entries.map(entry => {
          return entry.url;
        }),
      ).toEqual(['https://example.com/2.css']);
      expect(client.listenerCount('CSS.styleSheetAdded')).toBe(0);
    });
  });
});
