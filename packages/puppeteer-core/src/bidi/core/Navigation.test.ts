/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {describe, it} from 'node:test';

import expect from 'expect';
import type * as Bidi from 'webdriver-bidi-protocol';

import {EventEmitter} from '../../common/EventEmitter.js';

import type {BrowsingContext} from './BrowsingContext.js';
import {Navigation} from './Navigation.js';
import {Request} from './Request.js';

const CONTEXT_ID = 'context';
const NAVIGATION_ID = 'nav-1';
const REQUEST_ID = 'req-1';

function createBrowsingContext() {
  const session = new EventEmitter<Record<string, any>>();
  const navigationRequests = new Map<string, Request>();
  const browsingContext = Object.assign(new EventEmitter(), {
    id: CONTEXT_ID,
    url: 'about:blank',
    userContext: {browser: {session}},
    getNavigationRequest(navigationId: string) {
      return navigationRequests.get(navigationId);
    },
  });
  return {
    browsingContext: browsingContext as unknown as BrowsingContext,
    navigationRequests,
    session,
  };
}

function requestEvent(
  navigation: string | null,
): Bidi.Network.BeforeRequestSentParameters {
  return {
    context: CONTEXT_ID,
    isBlocked: false,
    navigation,
    redirectCount: 0,
    request: {
      request: REQUEST_ID,
      url: 'http://localhost/',
      method: 'GET',
      headers: [],
      cookies: [],
      headersSize: 0,
      bodySize: 0,
      destination: '',
      initiatorType: null,
      timings: {} as Bidi.Network.FetchTimingInfo,
    },
    timestamp: 0,
  };
}

function navigationInfo(
  navigation: string | null,
): Bidi.BrowsingContext.NavigationInfo {
  return {
    context: CONTEXT_ID,
    navigation,
    timestamp: 0,
    url: 'http://localhost/',
  };
}

describe('Navigation', () => {
  it('should resolve request when beforeRequestSent arrives after navigationCommitted', () => {
    const {browsingContext, navigationRequests, session} =
      createBrowsingContext();
    const navigation = Navigation.from(browsingContext, NAVIGATION_ID);

    session.emit(
      'browsingContext.navigationCommitted',
      navigationInfo(NAVIGATION_ID),
    );
    expect(navigation.disposed).toBe(true);
    expect(navigation.request).toBeUndefined();

    const request = Request.from(browsingContext, requestEvent(NAVIGATION_ID));
    navigationRequests.set(NAVIGATION_ID, request);
    browsingContext.emit('request', request);

    expect(navigation.request).toBe(request);
  });

  it('should resolve request when beforeRequestSent arrives before navigationStarted', () => {
    const {browsingContext, navigationRequests} = createBrowsingContext();
    const request = Request.from(browsingContext, requestEvent(NAVIGATION_ID));
    navigationRequests.set(NAVIGATION_ID, request);

    const navigation = Navigation.from(browsingContext, NAVIGATION_ID);

    expect(navigation.request).toBe(request);
  });
});
