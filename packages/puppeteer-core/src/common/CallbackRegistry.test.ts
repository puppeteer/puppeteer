/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';
import sinon from 'sinon';

import {createIncrementalIdGenerator} from '../util/incremental-id-generator.js';

import {CallbackRegistry} from './CallbackRegistry.js';

describe('CallbackRegistry', () => {
  it('should not time out early if the timeout is longer than a timer supports', () => {
    const clock = sinon.useFakeTimers();

    try {
      for (const timeout of [2 ** 31, Infinity]) {
        const callbacks = new CallbackRegistry(
          createIncrementalIdGenerator(),
          () => {
            return undefined;
          },
        );
        void callbacks.create('Test.method', timeout, () => {});

        clock.tick(60_000);

        expect(callbacks.getPendingProtocolErrors()).toHaveLength(1);
      }
    } finally {
      clock.restore();
    }
  });
});
