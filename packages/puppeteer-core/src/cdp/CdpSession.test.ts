/**
 * @license
 * Copyright 2027 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';

import {createIncrementalIdGenerator} from '../util/incremental-id-generator.js';

import {CdpCDPSession} from './CdpSession.js';
import {Connection} from './Connection.js';

describe('CdpCDPSession', () => {
  function createSession(targetType: string) {
    const ids = new Map<string, number>();
    const logger = () => {
      return undefined;
    };
    const connection = new Connection(
      'ws://127.0.0.1',
      {
        send(message: string) {
          const {id, method} = JSON.parse(message);
          ids.set(method, id);
        },
        close() {},
      },
      0,
      /* timeout= */ 1000,
      false,
      createIncrementalIdGenerator(),
      logger,
    );
    const session = new CdpCDPSession(
      connection,
      targetType,
      'session-id',
      undefined,
      false,
      logger,
    );
    return {
      session,
      emit(method: string) {
        session.onMessage({method, params: {}} as any);
      },
      respond(method: string, result: object) {
        session.onMessage({id: ids.get(method), result} as any);
      },
    };
  }

  it('should reject pending commands when the target crashes', async () => {
    const {session, emit, respond} = createSession('page');
    const evaluate = session.send('Runtime.evaluate', {expression: '1'});
    const click = session.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: 0,
      y: 0,
    });
    const navigate = session.send('Page.navigate', {url: 'about:blank'});

    emit('Inspector.targetCrashed');

    await expect(evaluate).rejects.toThrow(
      'Protocol error (Runtime.evaluate): Target crashed',
    );
    await expect(click).rejects.toThrow(
      'Protocol error (Input.dispatchMouseEvent): Target crashed',
    );
    respond('Page.navigate', {frameId: 'frame-id'});
    await expect(navigate).resolves.toEqual({frameId: 'frame-id'});
  });

  it('should reject new commands until the target is reloaded', async () => {
    const {session, emit, respond} = createSession('page');

    emit('Inspector.targetCrashed');
    await expect(session.send('Page.getFrameTree')).rejects.toThrow(
      'Protocol error (Page.getFrameTree): Target crashed',
    );
    const cookies = session.send('Network.getCookies');
    respond('Network.getCookies', {cookies: []});
    await expect(cookies).resolves.toEqual({cookies: []});
    const frameAck = session.send('Page.screencastFrameAck', {sessionId: 1});
    respond('Page.screencastFrameAck', {});
    await expect(frameAck).resolves.toEqual({});

    emit('Inspector.targetReloadedAfterCrash');
    const frameTree = session.send('Page.getFrameTree');
    respond('Page.getFrameTree', {frameTree: {}});
    await expect(frameTree).resolves.toEqual({frameTree: {}});
  });

  it('should keep the commands of a service worker that stops', async () => {
    const {session, emit, respond} = createSession('service_worker');

    emit('Inspector.targetCrashed');
    const evaluate = session.send('Runtime.evaluate', {expression: '1'});
    emit('Inspector.targetReloadedAfterCrash');

    respond('Runtime.evaluate', {result: {type: 'undefined'}});
    await expect(evaluate).resolves.toEqual({result: {type: 'undefined'}});
  });
});
