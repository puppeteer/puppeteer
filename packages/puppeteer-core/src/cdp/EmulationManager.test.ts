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
  it('should apply the settings of the page to a prerendered page', async () => {
    const session = new MockCDPSession();
    const manager = new EmulationManager(
      session as unknown as CDPSession,
      () => {
        return undefined;
      },
    );
    await manager.setBypassCSP(true);
    await manager.setBypassServiceWorker(true);
    await manager.setDragInterception(true);
    const settings = [
      {method: 'Page.setBypassCSP', params: {enabled: true}},
      {method: 'Network.setBypassServiceWorker', params: {bypass: true}},
      {method: 'Input.setInterceptDrags', params: {enabled: true}},
    ];
    expect(session.sent).toEqual(settings);

    const prerenderSession = new MockCDPSession();
    void manager.registerSpeculativeSession(
      prerenderSession as unknown as CDPSession,
    );
    // The commands need to be sent before the target is unpaused.
    expect(prerenderSession.sent).toEqual(expect.arrayContaining(settings));

    manager.updateClient(prerenderSession as unknown as CDPSession);
    session.sent.length = 0;
    await manager.setBypassCSP(false);
    expect(session.sent).toEqual([]);
    expect(prerenderSession.sent.at(-1)).toEqual({
      method: 'Page.setBypassCSP',
      params: {enabled: false},
    });
    expect(manager.serviceWorkerBypassed).toBe(true);
    expect(manager.dragInterceptionEnabled).toBe(true);
  });
});
