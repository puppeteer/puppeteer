/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import type {Protocol} from 'devtools-protocol';
import expect from 'expect';
import sinon from 'sinon';

import type {CDPSessionEvents} from '../api/CDPSession.js';
import {EventEmitter} from '../common/EventEmitter.js';

import type {CdpCDPSession} from './CdpSession.js';
import type {Connection} from './Connection.js';
import type {CdpTarget} from './Target.js';
import {TargetManager} from './TargetManager.js';

function createMockSession() {
  const session =
    new EventEmitter<CDPSessionEvents>() as EventEmitter<CDPSessionEvents> & {
      detached: boolean;
      send: sinon.SinonStub;
      id: () => string;
    };
  session.detached = false;
  session.send = sinon.stub().resolves({});
  session.id = () => {
    return 'session-1';
  };
  return session;
}

function createTargetManager(options?: {
  blocklist?: string[];
  allowlist?: string[];
}) {
  const session = createMockSession();
  const connection =
    new EventEmitter<CDPSessionEvents>() as EventEmitter<CDPSessionEvents> & {
      send: sinon.SinonStub;
      _session: (id: string) => CdpCDPSession | undefined;
      isAutoAttached: () => boolean;
    };
  connection.send = sinon.stub().resolves({});
  connection._session = (id: string) => {
    return id === 'session-1'
      ? (session as unknown as CdpCDPSession)
      : undefined;
  };
  connection.isAutoAttached = () => {
    return false;
  };

  const targetManager = new TargetManager(
    connection as unknown as Connection,
    () => {
      return {} as CdpTarget;
    },
    undefined,
    false,
    options?.blocklist,
    options?.allowlist,
  );

  const targetInfo: Protocol.Target.TargetInfo = {
    targetId: 'target-1',
    type: 'page',
    title: '',
    url: 'https://example.com/',
    attached: true,
    canAccessOpener: false,
  };

  connection.emit('Target.attachedToTarget', {
    sessionId: 'session-1',
    targetInfo,
    waitingForDebugger: false,
  });

  return {targetManager, session};
}

describe('TargetManager', function () {
  describe('network restrictions', function () {
    it('sends blockP2P: true when a blocklist is configured', async () => {
      const {session} = createTargetManager({
        blocklist: ['*://blocked.example/*'],
      });

      await Promise.resolve();

      expect(session.send.calledOnce).toBe(true);
      expect(session.send.firstCall.args).toEqual([
        'Network.emulateNetworkConditionsByRule',
        {
          offline: true,
          matchedNetworkConditions: [
            {
              urlPattern: '*://blocked.example/*',
              offline: true,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            },
          ],
          blockP2P: true,
        },
      ]);
    });

    it('sends blockP2P: true when an allowlist is configured', async () => {
      const {session} = createTargetManager({
        allowlist: ['*://allowed.example/*'],
      });

      await Promise.resolve();

      expect(session.send.calledOnce).toBe(true);
      expect(session.send.firstCall.args).toEqual([
        'Network.emulateNetworkConditionsByRule',
        {
          offline: undefined,
          matchedNetworkConditions: [
            {
              urlPattern: '*://allowed.example/*',
              offline: false,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            },
            {
              urlPattern: '',
              offline: true,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            },
          ],
          blockP2P: true,
        },
      ]);
    });

    it('toggles blockP2P via setNetworkConditions', async () => {
      const {targetManager, session} = createTargetManager();

      expect(session.send.called).toBe(false);

      await targetManager.setNetworkConditions({
        blocklist: ['*://blocked.example/*'],
      });
      expect(session.send.lastCall.args).toEqual([
        'Network.emulateNetworkConditionsByRule',
        {
          offline: true,
          matchedNetworkConditions: [
            {
              urlPattern: '*://blocked.example/*',
              offline: true,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            },
          ],
          blockP2P: true,
        },
      ]);

      await targetManager.setNetworkConditions({
        allowlist: ['*://allowed.example/*'],
      });
      expect(session.send.lastCall.args).toEqual([
        'Network.emulateNetworkConditionsByRule',
        {
          offline: undefined,
          matchedNetworkConditions: [
            {
              urlPattern: '*://allowed.example/*',
              offline: false,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            },
            {
              urlPattern: '',
              offline: true,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            },
          ],
          blockP2P: true,
        },
      ]);

      await targetManager.setNetworkConditions(null);
      expect(session.send.lastCall.args).toEqual([
        'Network.emulateNetworkConditionsByRule',
        {
          offline: false,
          matchedNetworkConditions: [],
          blockP2P: false,
        },
      ]);
    });
  });
});
