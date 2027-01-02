/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {afterEach, describe, it, mock} from 'node:test';

import expect from 'expect';

import {BidiMapper} from '../../third_party/chromium-bidi/chromium-bidi.js';
import {CDPSessionEvent} from '../api/CDPSession.js';
import {Connection as CdpConnection} from '../cdp/Connection.js';
import type {ConnectionTransport} from '../common/ConnectionTransport.js';
import {DEBUG_PREFIXES} from '../common/Debug.js';
import {Deferred} from '../util/Deferred.js';
import {createIncrementalIdGenerator} from '../util/incremental-id-generator.js';

import {connectBidiOverCdp} from './BidiOverCdp.js';

class TestCdpTransport implements ConnectionTransport {
  onmessage?: (message: string) => void;
  onclose?: () => void;

  send(_message: string): void {}

  close(): void {
    this.onclose?.();
  }
}

const noopLogger = () => {
  return undefined;
};

describe('connectBidiOverCdp', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('closes BidiServer and BiDi connection if CDP disconnects during startup', async () => {
    const transport = new TestCdpTransport();
    const cdp = new CdpConnection(
      'ws://127.0.0.1',
      transport,
      0,
      undefined,
      false,
      createIncrementalIdGenerator(),
      noopLogger,
    );

    let serverClosed = false;
    const startupDeferred = Deferred.create<BidiMapper.BidiServer>();
    mock.method(BidiMapper.BidiServer, 'createAndStart', () => {
      return startupDeferred.valueOrThrow();
    });

    const connectPromise = connectBidiOverCdp(cdp, noopLogger);

    // Trigger CDP disconnect while createAndStart is still pending.
    transport.onclose?.();

    startupDeferred.resolve({
      close() {
        serverClosed = true;
      },
    } as unknown as BidiMapper.BidiServer);

    const bidiConnection = await connectPromise;
    expect(serverClosed).toBe(true);
    expect(bidiConnection.closed).toBe(true);
  });

  it('handles already-closed CDP connection without starting BidiServer', async () => {
    const transport = new TestCdpTransport();
    const cdp = new CdpConnection(
      'ws://127.0.0.1',
      transport,
      0,
      undefined,
      false,
      createIncrementalIdGenerator(),
      noopLogger,
    );
    cdp.dispose();

    let createCalled = false;
    mock.method(BidiMapper.BidiServer, 'createAndStart', async () => {
      createCalled = true;
      return {close() {}} as unknown as BidiMapper.BidiServer;
    });

    const bidiConnection = await connectBidiOverCdp(cdp, noopLogger);
    expect(createCalled).toBe(false);
    expect(bidiConnection.closed).toBe(true);
    expect(cdp.listenerCount(CDPSessionEvent.Disconnected)).toBe(0);
  });

  it('removes the CDP disconnect listener when createAndStart fails', async () => {
    const transport = new TestCdpTransport();
    const cdp = new CdpConnection(
      'ws://127.0.0.1',
      transport,
      0,
      undefined,
      false,
      createIncrementalIdGenerator(),
      noopLogger,
    );

    mock.method(BidiMapper.BidiServer, 'createAndStart', async () => {
      throw new Error('startup failed');
    });

    await expect(connectBidiOverCdp(cdp, noopLogger)).rejects.toThrow(
      'startup failed',
    );
    expect(cdp.listenerCount(CDPSessionEvent.Disconnected)).toBe(0);
    cdp.dispose();
  });

  it('delivers queued bidiResponse messages before closing on CDP disconnect', async () => {
    const transport = new TestCdpTransport();
    const cdp = new CdpConnection(
      'ws://127.0.0.1',
      transport,
      0,
      undefined,
      false,
      createIncrementalIdGenerator(),
      noopLogger,
    );

    let capturedTransport:
      {sendMessage(message: object): Promise<void>} | undefined;
    mock.method(
      BidiMapper.BidiServer,
      'createAndStart',
      async (bidiTransport: {sendMessage(message: object): Promise<void>}) => {
        capturedTransport = bidiTransport;
        return {close() {}} as unknown as BidiMapper.BidiServer;
      },
    );

    const bidiConnection = await connectBidiOverCdp(cdp, noopLogger);
    const events: string[] = [];
    bidiConnection.on('log.entryAdded', () => {
      events.push('log.entryAdded');
    });
    const closedPromise = new Promise<void>(resolve => {
      bidiConnection.once('closed', () => {
        events.push('closed');
        resolve();
      });
    });

    // Emit a BiDi event and disconnect CDP in the same tick.
    void capturedTransport!.sendMessage({
      type: 'event',
      method: 'log.entryAdded',
      params: {},
    });
    transport.onclose?.();

    await closedPromise;
    expect(events).toEqual(['log.entryAdded', 'closed']);
  });

  describe('CDP event handlers of the BiDi mapper', () => {
    async function setup() {
      const transport = new TestCdpTransport();
      const errors: unknown[] = [];
      const logger = (prefix: string) => {
        return prefix === DEBUG_PREFIXES.error
          ? (...args: unknown[]) => {
              errors.push(...args);
            }
          : undefined;
      };
      const cdp = new CdpConnection(
        'ws://127.0.0.1',
        transport,
        0,
        undefined,
        false,
        createIncrementalIdGenerator(),
        logger,
      );
      let browserClient!: BidiMapper.CdpClient;
      let getCdpClient!: (sessionId: string) => BidiMapper.CdpClient;
      mock.method(
        BidiMapper.BidiServer,
        'createAndStart',
        async (
          _transport: unknown,
          connection: {getCdpClient(id: string): BidiMapper.CdpClient},
          client: BidiMapper.CdpClient,
        ) => {
          browserClient = client;
          getCdpClient = connection.getCdpClient.bind(connection);
          return {close() {}} as unknown as BidiMapper.BidiServer;
        },
      );
      const bidiConnection = await connectBidiOverCdp(cdp, logger);
      const receive = async (message: object) => {
        await transport.onmessage?.(JSON.stringify(message));
      };
      return {
        cdp,
        errors,
        browserClient,
        getCdpClient,
        bidiConnection,
        receive,
      };
    }

    it('logs errors and keeps running the other handlers', async () => {
      const {cdp, errors, browserClient, bidiConnection, receive} =
        await setup();
      const syncError = new Error('sync');
      const asyncError = new Error('async');
      const calls: string[] = [];
      browserClient.on('Target.targetCreated', () => {
        calls.push('sync');
        throw syncError;
      });
      browserClient.on('Target.targetCreated', async () => {
        calls.push('async');
        throw asyncError;
      });
      browserClient.on('Target.targetCreated', () => {
        calls.push('last');
      });

      const message = {method: 'Target.targetCreated', params: {}};
      await receive(message);
      await receive(message);

      expect(calls).toEqual(['sync', 'async', 'last', 'sync', 'async', 'last']);
      expect(errors).toHaveLength(4);
      expect(new Set(errors)).toEqual(new Set([syncError, asyncError]));
      expect(bidiConnection.closed).toBe(false);
      cdp.dispose();
    });

    it('logs errors of session clients', async () => {
      const {cdp, errors, getCdpClient, receive} = await setup();
      await receive({
        method: 'Target.attachedToTarget',
        params: {sessionId: 'session', targetInfo: {type: 'page'}},
      });
      const error = new Error('mapper failed');
      getCdpClient('session').on('Network.requestWillBeSent', () => {
        throw error;
      });

      await receive({
        method: 'Network.requestWillBeSent',
        params: {},
        sessionId: 'session',
      });

      expect(errors).toEqual([error]);
      cdp.dispose();
    });

    it('logs errors of `once` handlers and removes them', async () => {
      const {cdp, errors, browserClient, receive} = await setup();
      const unhandled: unknown[] = [];
      const onUnhandledRejection = (error: unknown) => {
        unhandled.push(error);
      };
      process.on('unhandledRejection', onUnhandledRejection);
      try {
        const syncError = new Error('sync');
        const asyncError = new Error('async');
        browserClient.once('Target.targetCreated', () => {
          throw syncError;
        });
        browserClient.once('Target.targetCreated', async () => {
          throw asyncError;
        });

        const message = {method: 'Target.targetCreated', params: {}};
        await receive(message);
        await receive(message);
        await new Promise(resolve => {
          setImmediate(resolve);
        });

        expect(errors).toHaveLength(2);
        expect(new Set(errors)).toEqual(new Set([syncError, asyncError]));
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandledRejection);
        cdp.dispose();
      }
    });

    it('run synchronously and receive all arguments', async () => {
      const {cdp, browserClient, receive} = await setup();
      const calls: unknown[][] = [];
      browserClient.on('*', (...args: unknown[]) => {
        calls.push(args);
      });

      const received = receive({
        method: 'Target.targetCreated',
        params: {targetId: '1'},
      });

      expect(calls).toEqual([['Target.targetCreated', {targetId: '1'}]]);
      await received;
      cdp.dispose();
    });

    it('can be removed', async () => {
      const {cdp, browserClient, receive} = await setup();
      const calls: string[] = [];
      const handler = () => {
        calls.push('handler');
      };
      browserClient.on('Target.targetCreated', handler);
      browserClient.on('Target.targetDestroyed', handler);
      browserClient.off('Target.targetCreated', handler);
      browserClient.once('Target.targetInfoChanged', () => {
        calls.push('once');
      });

      for (const method of [
        'Target.targetCreated',
        'Target.targetDestroyed',
        'Target.targetInfoChanged',
        'Target.targetInfoChanged',
      ]) {
        await receive({method, params: {}});
      }

      expect(calls).toEqual(['handler', 'once']);
      cdp.dispose();
    });
  });
});
