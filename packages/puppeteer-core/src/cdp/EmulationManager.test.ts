/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';

import type {CDPSession, CDPSessionEvents} from '../api/CDPSession.js';
import {EventEmitter} from '../common/EventEmitter.js';

import {EmulationManager} from './EmulationManager.js';

class MockCDPSession extends EventEmitter<CDPSessionEvents> {
  readonly sent: Array<{method: string; params?: unknown}> = [];
  async send(method: string, params?: unknown): Promise<any> {
    this.sent.push({method, params});
  }
}

describe('EmulationManager', () => {
  it('should apply the CSP bypass to a prerendered page', async () => {
    const session = new MockCDPSession();
    const manager = new EmulationManager(
      session as unknown as CDPSession,
      () => {
        return undefined;
      },
    );
    await manager.setBypassCSP(true);
    const enableBypass = {
      method: 'Page.setBypassCSP',
      params: {enabled: true},
    };
    expect(session.sent).toEqual([enableBypass]);

    const prerenderSession = new MockCDPSession();
    void manager.registerSpeculativeSession(
      prerenderSession as unknown as CDPSession,
    );
    // The command needs to be sent before the target is unpaused.
    expect(prerenderSession.sent).toContainEqual(enableBypass);

    manager.updateClient(prerenderSession as unknown as CDPSession);
    session.sent.length = 0;
    await manager.setBypassCSP(false);
    expect(session.sent).toEqual([]);
    expect(prerenderSession.sent.at(-1)).toEqual({
      method: 'Page.setBypassCSP',
      params: {enabled: false},
    });
  });
});
