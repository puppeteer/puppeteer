/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import type {Protocol} from 'devtools-protocol';
import expect from 'expect';

import {PendingRequestTracker} from './PendingRequestTracker.js';

describe('PendingRequestTracker', () => {
  /**
   * The main frame shows the document `page-1`, which contains `iframe` with
   * the document `iframe-1`.
   */
  function createTracker() {
    const tracker = new PendingRequestTracker();
    tracker.frameNavigated('main', 'page-1', true);
    tracker.frameNavigated('iframe', 'iframe-1', false);
    return tracker;
  }

  function sendRequest(
    tracker: PendingRequestTracker,
    requestId: string,
    event: Partial<Protocol.Network.RequestWillBeSentEvent>,
  ) {
    tracker.requestSent({
      requestId,
      loaderId: '',
      type: 'Fetch',
      initiator: {type: 'script'},
      ...event,
    } as Protocol.Network.RequestWillBeSentEvent);
  }

  function sendPreflightRequest(
    tracker: PendingRequestTracker,
    requestId: string,
    preflightedId: string,
  ) {
    sendRequest(tracker, requestId, {
      initiator: {type: 'preflight', requestId: preflightedId},
    });
  }

  /**
   * `FrameManager` detaches the iframe after it reports the navigation.
   */
  function leavePage(tracker: PendingRequestTracker) {
    tracker.frameNavigated('main', 'page-2', true);
    tracker.frameDetached('iframe');
  }

  function suspendedOf(tracker: PendingRequestTracker, requestIds: string[]) {
    return requestIds.filter(requestId => {
      return tracker.isSuspended(requestId);
    });
  }

  it('should suspend the requests of a page that was left', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'page-1', {
      frameId: 'main',
      loaderId: 'page-1',
      type: 'Document',
    });
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendRequest(tracker, 'iframe', {frameId: 'iframe', loaderId: 'iframe-1'});
    // Chrome does not report the document of a worker script.
    sendRequest(tracker, 'worker', {frameId: 'main', type: 'Script'});
    const requestIds = ['page-1', 'main', 'iframe', 'worker'];
    expect(suspendedOf(tracker, requestIds)).toEqual([]);

    leavePage(tracker);
    expect(suspendedOf(tracker, requestIds)).toEqual(requestIds);
  });

  it('should not suspend requests of the new page and of the next navigation', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'early', {frameId: 'main', loaderId: 'page-2'});
    sendRequest(tracker, 'page-3', {
      frameId: 'main',
      loaderId: 'page-3',
      type: 'Document',
    });

    leavePage(tracker);
    expect(suspendedOf(tracker, ['early', 'page-3'])).toEqual([]);
  });

  it('should suspend the requests of a frame that navigates or is detached', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendRequest(tracker, 'old', {frameId: 'iframe', loaderId: 'iframe-1'});
    tracker.frameNavigated('iframe', 'iframe-2', false);
    sendRequest(tracker, 'new', {frameId: 'iframe', loaderId: 'iframe-2'});
    const requestIds = ['main', 'old', 'new'];
    expect(suspendedOf(tracker, requestIds)).toEqual(['old']);

    tracker.frameDetached('iframe');
    expect(suspendedOf(tracker, requestIds)).toEqual(['old', 'new']);
  });

  it('should resume the requests of a restored page', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'removed', {frameId: 'removed', loaderId: 'iframe-2'});
    tracker.frameDetached('removed');
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendRequest(tracker, 'iframe', {frameId: 'iframe', loaderId: 'iframe-1'});
    leavePage(tracker);
    sendRequest(tracker, 'new', {frameId: 'main', loaderId: 'page-2'});
    const requestIds = ['removed', 'main', 'iframe', 'new'];
    expect(suspendedOf(tracker, requestIds)).toEqual([
      'removed',
      'main',
      'iframe',
    ]);

    tracker.frameNavigated('main', 'page-1', true);
    expect(suspendedOf(tracker, requestIds)).toEqual(['removed', 'new']);
  });

  it('should suspend a preflight request with the request that it is sent for', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendPreflightRequest(tracker, 'main-preflight', 'main');
    sendRequest(tracker, 'iframe', {frameId: 'iframe', loaderId: 'iframe-1'});
    sendPreflightRequest(tracker, 'iframe-preflight', 'iframe');
    const requestIds = ['main-preflight', 'iframe-preflight'];
    expect(suspendedOf(tracker, requestIds)).toEqual([]);

    tracker.frameNavigated('iframe', 'iframe-2', false);
    expect(suspendedOf(tracker, requestIds)).toEqual(['iframe-preflight']);

    leavePage(tracker);
    expect(suspendedOf(tracker, requestIds)).toEqual(requestIds);
  });

  it('should suspend a preflight request that arrives after its page was left', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    leavePage(tracker);
    sendPreflightRequest(tracker, 'preflight-1', 'main');
    sendPreflightRequest(tracker, 'preflight-2', 'not-reported');
    expect(tracker.isSuspended('preflight-1')).toBe(true);
    expect(tracker.isSuspended('preflight-2')).toBe(true);
  });

  it('should forget a request that ended', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    leavePage(tracker);
    tracker.requestEnded('main');
    expect(tracker.isSuspended('main')).toBe(false);
  });
});
