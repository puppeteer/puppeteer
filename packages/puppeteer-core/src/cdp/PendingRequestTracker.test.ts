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

  function sendNavigationRequest(
    tracker: PendingRequestTracker,
    frameId: string,
    loaderId: string,
  ) {
    sendRequest(tracker, loaderId, {frameId, loaderId, type: 'Document'});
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
    sendNavigationRequest(tracker, 'main', 'page-1');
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
    sendNavigationRequest(tracker, 'main', 'page-3');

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

  it('should suspend the navigation request of a frame that navigates again', () => {
    const tracker = createTracker();
    const requestIds = ['iframe-2', 'iframe-3'];
    sendNavigationRequest(tracker, 'iframe', 'iframe-2');
    sendNavigationRequest(tracker, 'iframe', 'iframe-3');
    tracker.frameNavigated('iframe', 'iframe-2', false);
    expect(suspendedOf(tracker, requestIds)).toEqual([]);

    tracker.frameNavigated('iframe', 'iframe-3', false);
    expect(suspendedOf(tracker, requestIds)).toEqual(['iframe-2']);

    // There is no request for about:blank.
    tracker.frameNavigated('iframe', 'about-blank', false);
    expect(suspendedOf(tracker, requestIds)).toEqual(requestIds);
  });

  it('should suspend the navigation requests of a prerendered page that was left', () => {
    const tracker = createTracker();
    sendNavigationRequest(tracker, 'prerendered', 'prerendered-1');
    // The page navigates before it is activated. Only its last document is
    // reported when it becomes the main frame.
    sendNavigationRequest(tracker, 'prerendered', 'prerendered-2');
    tracker.requestEnded('prerendered-2');
    tracker.frameNavigated('prerendered', 'prerendered-2', true);

    sendNavigationRequest(tracker, 'prerendered', 'page-2');
    tracker.frameNavigated('prerendered', 'page-2', true);
    expect(suspendedOf(tracker, ['prerendered-1', 'page-2'])).toEqual([
      'prerendered-1',
    ]);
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

  it('should resume a preflight request that arrives before the request that it is sent for', () => {
    const tracker = createTracker();
    sendPreflightRequest(tracker, 'preflight', 'main');
    expect(tracker.isSuspended('preflight')).toBe(true);

    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    expect(tracker.isSuspended('preflight')).toBe(false);

    leavePage(tracker);
    expect(tracker.isSuspended('preflight')).toBe(true);
  });

  it('should forget a request that ended', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    leavePage(tracker);
    tracker.requestEnded('main');
    expect(tracker.isSuspended('main')).toBe(false);
  });
});
