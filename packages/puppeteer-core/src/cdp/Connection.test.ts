/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {afterEach, describe, it} from 'node:test';

import expect from 'expect';

import type {ConnectionTransport} from '../common/ConnectionTransport.js';
import {createIncrementalIdGenerator} from '../util/incremental-id-generator.js';

import {Connection} from './Connection.js';

interface SentCommand {
  id: number;
  method: string;
  sessionId?: string;
  params?: {targetId?: string; sessionId?: string};
}

/**
 * Records the commands a {@link Connection} sends and lets a test reply to
 * them in place of the browser.
 */
class MockTransport implements ConnectionTransport {
  onmessage?: (message: string) => void;
  onclose?: () => void;
  readonly sent: SentCommand[] = [];
  closed = false;

  send(message: string): void {
    this.sent.push(JSON.parse(message));
  }

  close(): void {
    this.closed = true;
  }

  /**
   * Completes a `Target.attachToTarget` command the way Chrome does: the
   * `Target.attachedToTarget` event first, then the command response.
   */
  acceptAttach(command: SentCommand, sessionId: string): void {
    this.#receive({
      method: 'Target.attachedToTarget',
      params: {
        sessionId,
        targetInfo: {targetId: command.params?.targetId, type: 'page'},
        waitingForDebugger: false,
      },
    });
    this.#receive({id: command.id, result: {sessionId}});
  }

  rejectAttach(command: SentCommand): void {
    this.#receive({
      id: command.id,
      error: {code: -32602, message: 'No target with given id found'},
    });
  }

  attachSession(sessionId: string, parentSessionId?: string): void {
    this.#receive({
      method: 'Target.attachedToTarget',
      sessionId: parentSessionId,
      params: {sessionId, targetInfo: {targetId: sessionId, type: 'other'}},
    });
  }

  acceptDetach(emitEvent = true): void {
    const {id, sessionId, params} = this.sent.at(-1)!;
    if (emitEvent) {
      this.#receive({method: 'Target.detachedFromTarget', sessionId, params});
    }
    this.#receive({id, sessionId, result: {}});
  }

  #receive(message: object): void {
    this.onmessage?.(JSON.stringify(message));
  }
}

describe('Connection', () => {
  const targetId = 'target-id';
  const connections: Connection[] = [];

  function createConnection(): {
    connection: Connection;
    transport: MockTransport;
  } {
    const transport = new MockTransport();
    const connection = new Connection(
      'ws://127.0.0.1',
      transport,
      0,
      undefined,
      false,
      createIncrementalIdGenerator(),
      () => {
        return undefined;
      },
    );
    connections.push(connection);
    return {connection, transport};
  }

  afterEach(() => {
    // Rejects anything a failed test left pending, so its timers don't keep
    // the process alive.
    for (const connection of connections.splice(0)) {
      connection.dispose();
    }
  });

  describe('isAutoAttached', () => {
    it('should report the target as auto-attached again after a manual attach is rejected', async () => {
      const {connection, transport} = createConnection();

      const attach = connection._createSession({targetId}, false);
      expect(connection.isAutoAttached(targetId)).toBe(false);

      transport.rejectAttach(transport.sent[0]!);
      await expect(attach).rejects.toThrow('No target with given id found');

      expect(connection.isAutoAttached(targetId)).toBe(true);
    });

    it('should not let an emulated attach clear a pending manual attach', async () => {
      const {connection, transport} = createConnection();

      const manual = connection._createSession({targetId}, false);
      const emulated = connection._createSession({targetId}, true);
      const [manualCommand, emulatedCommand] = transport.sent;

      transport.acceptAttach(emulatedCommand!, 'emulated-session');
      await emulated;
      expect(connection.isAutoAttached(targetId)).toBe(false);

      transport.acceptAttach(manualCommand!, 'manual-session');
      await manual;
      expect(connection.isAutoAttached(targetId)).toBe(true);
    });
  });

  describe('CDPSession.detach', () => {
    function attachSessions() {
      const {connection, transport} = createConnection();
      transport.attachSession('page');
      transport.attachSession('iframe', 'page');
      transport.attachSession('worker', 'iframe');
      return {
        transport,
        page: connection._session('page')!,
        iframe: connection._session('iframe')!,
        worker: connection._session('worker')!,
      };
    }

    it('should detach a child session through its parent session', async () => {
      const {transport, iframe, worker} = attachSessions();
      const detached = worker.detach();
      expect(transport.sent[0]!.method).toBe('Target.detachFromTarget');
      expect(transport.sent[0]!.sessionId).toBe('iframe');
      expect(transport.sent[0]!.params).toEqual({sessionId: 'worker'});
      transport.acceptDetach();
      await detached;
      expect(worker.detached).toBe(true);
      expect(iframe.detached).toBe(false);
    });

    it('should detach a top-level session through the connection', async () => {
      const {transport, page} = attachSessions();
      const detached = page.detach();
      expect(transport.sent[0]!.method).toBe('Target.detachFromTarget');
      expect(transport.sent[0]!.sessionId).toBeUndefined();
      expect(transport.sent[0]!.params).toEqual({sessionId: 'page'});
      transport.acceptDetach(false);
      await detached;
      expect(page.detached).toBe(true);
    });

    it('should reject detaching a child session when its parent is detached', async () => {
      const {transport, page, iframe, worker} = attachSessions();
      const pageDetached = page.detach();
      transport.acceptDetach();
      await pageDetached;
      await expect(iframe.detach()).rejects.toThrow('Session already detached');
      iframe.onClosed();
      await expect(worker.detach()).rejects.toThrow('Session already detached');
      await expect(page.detach()).rejects.toThrow('Session already detached');
      expect(transport.sent.length).toBe(1);
    });
  });
});
