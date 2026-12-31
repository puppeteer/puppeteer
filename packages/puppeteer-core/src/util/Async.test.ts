/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';

import {TimeoutError} from '../common/Errors.js';
import {EventEmitter} from '../common/EventEmitter.js';

import {
  abortError,
  combineSignals,
  listen,
  onAbort,
  race,
  raceWithTimeoutAndSignal,
  retry,
  scopedAbort,
  sleep,
  waitForEvent,
} from './Async.js';

describe('Async', () => {
  describe('abortError', () => {
    it('preserves a caller-provided Error and attaches cause when missing', () => {
      const reason = new Error('aborted');
      const cause = new Error('operation');
      const result = abortError(AbortSignal.abort(reason), cause);
      expect(result).toBe(reason);
      expect(result.cause).toBe(cause);
    });

    it('preserves an existing cause on the abort reason', () => {
      const originalCause = new Error('original');
      const reason = new Error('aborted', {cause: originalCause});
      const result = abortError(
        AbortSignal.abort(reason),
        new Error('operation'),
      );
      expect(result).toBe(reason);
      expect(result.cause).toBe(originalCause);
    });

    it('does not add an undefined cause property', () => {
      const reason = new Error('aborted');
      const result = abortError(AbortSignal.abort(reason));
      expect(result).toBe(reason);
      expect(Object.hasOwn(reason, 'cause')).toBe(false);
    });

    it('does not mask frozen or sealed Error reasons', () => {
      for (const reason of [
        Object.freeze(new Error('frozen')),
        Object.seal(new Error('sealed')),
      ]) {
        const result = abortError(
          AbortSignal.abort(reason),
          new Error('operation'),
        );
        expect(result).toBe(reason);
      }
    });

    it('does not mask an Error reason with a throwing cause getter', () => {
      const reason = new Error('aborted');
      Object.defineProperty(reason, 'cause', {
        get() {
          throw new Error('getter failed');
        },
      });
      const result = abortError(
        AbortSignal.abort(reason),
        new Error('operation'),
      );
      expect(result).toBe(reason);
    });

    it('wraps non-Error reasons in an Error with cause', () => {
      const cause = new Error('operation');
      const result = abortError(AbortSignal.abort('cancelled'), cause);
      expect(result).toBeInstanceOf(Error);
      expect(result.message).toBe('cancelled');
      expect(result.cause).toBe(cause);
    });
  });

  describe('combineSignals', () => {
    it('returns undefined when no signals are provided', () => {
      expect(combineSignals(undefined, undefined)).toBeUndefined();
    });

    it('returns the single signal directly', () => {
      const controller = new AbortController();
      expect(combineSignals(undefined, controller.signal)).toBe(
        controller.signal,
      );
    });

    it('aborts when any combined signal aborts', () => {
      const a = new AbortController();
      const b = new AbortController();
      const combined = combineSignals(a.signal, b.signal)!;
      expect(combined.aborted).toBe(false);
      const reason = new Error('from b');
      b.abort(reason);
      expect(combined.aborted).toBe(true);
      expect(combined.reason).toBe(reason);
    });
  });

  describe('disposable helpers', () => {
    it('scopedAbort aborts child on dispose and propagates outer abort', () => {
      const outer = new AbortController();
      let childSignal: AbortSignal;
      {
        using scope = scopedAbort(outer.signal);
        childSignal = scope.signal;
        expect(childSignal.aborted).toBe(false);
      }
      expect(childSignal.aborted).toBe(true);
      expect(outer.signal.aborted).toBe(false);
      using linked = scopedAbort(outer.signal);
      outer.abort(new Error('outer'));
      expect(linked.signal.aborted).toBe(true);
    });

    it('onAbort removes abort listener on dispose', () => {
      const controller = new AbortController();
      let aborted = 0;
      {
        using _ = onAbort(controller.signal, () => {
          aborted++;
        });
      }
      controller.abort();
      expect(aborted).toBe(0);
    });
  });

  describe('sleep', () => {
    it('resolves after the delay', async () => {
      await sleep(5);
    });

    it('rejects immediately if already aborted', async () => {
      const reason = new Error('already aborted');
      await expect(sleep(1000, AbortSignal.abort(reason))).rejects.toBe(reason);
    });

    it('rejects and clears timer when aborted mid-sleep', async () => {
      const controller = new AbortController();
      const reason = new Error('stop');
      const promise = sleep(60_000, controller.signal);
      controller.abort(reason);
      await expect(promise).rejects.toBe(reason);
    });
  });

  describe('race', () => {
    it('returns the first resolved value and aborts losing branches', async () => {
      let loserAborted = false;
      const result = await race<string>([
        async () => {
          return 'winner';
        },
        async signal => {
          signal.addEventListener('abort', () => {
            loserAborted = true;
          });
          await sleep(60_000, signal);
          return 'loser';
        },
      ]);
      expect(result).toBe('winner');
      expect(loserAborted).toBe(true);
    });

    it('propagates the first rejection and aborts losing branches', async () => {
      let loserAborted = false;
      const boom = new Error('boom');
      await expect(
        race<string>([
          async () => {
            throw boom;
          },
          async signal => {
            signal.addEventListener('abort', () => {
              loserAborted = true;
            });
            await sleep(60_000, signal);
            return 'loser';
          },
        ]),
      ).rejects.toBe(boom);
      expect(loserAborted).toBe(true);
    });

    it('rejects immediately if outerSignal is already aborted', async () => {
      const reason = new Error('cancelled');
      let called = false;
      await expect(
        race(
          [
            async () => {
              called = true;
              return 'x';
            },
          ],
          AbortSignal.abort(reason),
        ),
      ).rejects.toBe(reason);
      expect(called).toBe(false);
    });

    it('rejects when a task synchronously aborts outerSignal', async () => {
      const controller = new AbortController();
      const reason = new Error('sync abort');
      const cause = new Error('operation');
      let secondCalled = false;
      await expect(
        race<string>(
          [
            () => {
              controller.abort(reason);
              return new Promise<string>(() => {});
            },
            async () => {
              secondCalled = true;
              return 'never';
            },
          ],
          controller.signal,
          cause,
        ),
      ).rejects.toBe(reason);
      expect(reason.cause).toBe(cause);
      expect(secondCalled).toBe(false);
    });
  });

  describe('raceWithTimeoutAndSignal', () => {
    it('rejects with TimeoutError and cause when timeout expires', async () => {
      const cause = new Error('where it was called');
      let taskAborted = false;
      let caught: unknown;
      try {
        await raceWithTimeoutAndSignal(
          async signal => {
            signal.addEventListener('abort', () => {
              taskAborted = true;
            });
            await sleep(60_000, signal);
            return 'never';
          },
          {timeout: 10, cause},
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TimeoutError);
      expect((caught as TimeoutError).cause).toBe(cause);
      expect(taskAborted).toBe(true);
    });

    it('disables timeout when timeout is 0', async () => {
      const result = await raceWithTimeoutAndSignal(
        async () => {
          await sleep(10);
          return 'ok';
        },
        {timeout: 0},
      );
      expect(result).toBe('ok');
    });

    it('rejects with abort reason when signal aborts before timeout', async () => {
      const controller = new AbortController();
      const reason = new Error('user aborted');
      const cause = new Error('operation');
      const promise = raceWithTimeoutAndSignal(
        async signal => {
          await sleep(60_000, signal);
          return 'never';
        },
        {timeout: 60_000, signal: controller.signal, cause},
      );
      controller.abort(reason);
      await expect(promise).rejects.toBe(reason);
      expect(reason.cause).toBe(cause);
    });
  });

  describe('waitForEvent', () => {
    it('resolves on matching event and removes listener', async () => {
      const emitter = new EventEmitter<{msg: number}>();
      const promise = waitForEvent(emitter, 'msg', {
        predicate: n => {
          return n > 2;
        },
      });
      emitter.emit('msg', 1);
      emitter.emit('msg', 2);
      emitter.emit('msg', 3);
      await expect(promise).resolves.toBe(3);
      expect(emitter.listenerCount('msg')).toBe(0);
    });

    it('supports async predicates and ignores late resolutions', async () => {
      const emitter = new EventEmitter<{msg: string}>();
      const promise = waitForEvent(emitter, 'msg', {
        predicate: async value => {
          if (value === 'slow') {
            await sleep(30);
            return true;
          }
          return value === 'fast';
        },
      });
      emitter.emit('msg', 'slow');
      emitter.emit('msg', 'fast');
      await expect(promise).resolves.toBe('fast');
      expect(emitter.listenerCount('msg')).toBe(0);
    });

    it('propagates sync and async predicate errors and removes listener', async () => {
      const emitter = new EventEmitter<{msg: string}>();
      const syncErr = new Error('sync fail');
      const syncPromise = waitForEvent(emitter, 'msg', {
        predicate: () => {
          throw syncErr;
        },
      });
      emitter.emit('msg', 'a');
      await expect(syncPromise).rejects.toBe(syncErr);
      expect(emitter.listenerCount('msg')).toBe(0);

      const asyncErr = new Error('async fail');
      const asyncPromise = waitForEvent(emitter, 'msg', {
        predicate: async () => {
          throw asyncErr;
        },
      });
      emitter.emit('msg', 'b');
      await expect(asyncPromise).rejects.toBe(asyncErr);
      expect(emitter.listenerCount('msg')).toBe(0);
    });

    it('does not register a listener when signal is already aborted', async () => {
      const emitter = new EventEmitter<{msg: string}>();
      const reason = new Error('aborted');
      await expect(
        waitForEvent(emitter, 'msg', {signal: AbortSignal.abort(reason)}),
      ).rejects.toBe(reason);
      expect(emitter.listenerCount('msg')).toBe(0);
    });

    it('removes listener when aborted mid-wait', async () => {
      const emitter = new EventEmitter<{msg: string}>();
      const controller = new AbortController();
      const reason = new Error('aborted');
      const promise = waitForEvent(emitter, 'msg', {signal: controller.signal});
      expect(emitter.listenerCount('msg')).toBe(1);
      controller.abort(reason);
      await expect(promise).rejects.toBe(reason);
      expect(emitter.listenerCount('msg')).toBe(0);
    });

    it('cascades cancellation through nested races and cleans up listeners', async () => {
      const emitter = new EventEmitter<{a: string; b: string}>();
      const result = await race<string>([
        async () => {
          await sleep(5);
          return 'done';
        },
        async signal => {
          return await race<string>(
            [
              innerSignal => {
                return waitForEvent(emitter, 'a', {signal: innerSignal});
              },
              innerSignal => {
                return waitForEvent(emitter, 'b', {signal: innerSignal});
              },
            ],
            signal,
          );
        },
      ]);
      expect(result).toBe('done');
      expect(emitter.listenerCount('a')).toBe(0);
      expect(emitter.listenerCount('b')).toBe(0);
    });
  });

  describe('listen', () => {
    it('unsubscribes event listener on dispose', () => {
      const emitter = new EventEmitter<{ping: number}>();
      const received: number[] = [];
      {
        using _ = listen(emitter, 'ping', n => {
          received.push(n);
        });
        emitter.emit('ping', 1);
      }
      emitter.emit('ping', 2);
      expect(received).toEqual([1]);
    });
  });

  describe('retry', () => {
    it('retries until the task succeeds and reports errors', async () => {
      let attempts = 0;
      const errors: unknown[] = [];
      const result = await retry(
        async () => {
          attempts++;
          if (attempts < 3) {
            throw new Error(`attempt ${attempts}`);
          }
          return 'success';
        },
        {
          delay: 5,
          onError: err => {
            errors.push(err);
          },
        },
      );
      expect(result).toBe('success');
      expect(attempts).toBe(3);
      expect(errors).toHaveLength(2);
    });

    it('aborts during an in-flight attempt', async () => {
      const controller = new AbortController();
      const reason = new Error('stop now');
      let attemptAborted = false;
      const promise = retry(
        async signal => {
          signal.addEventListener('abort', () => {
            attemptAborted = true;
          });
          await sleep(60_000, signal);
          return 'never';
        },
        {delay: 5, signal: controller.signal},
      );
      controller.abort(reason);
      await expect(promise).rejects.toBe(reason);
      expect(attemptAborted).toBe(true);
    });

    it('aborts during the retry delay without starting another attempt', async () => {
      const controller = new AbortController();
      const reason = new Error('stop during delay');
      let attempts = 0;
      const promise = retry(
        async () => {
          attempts++;
          throw new Error('fail');
        },
        {
          delay: 60_000,
          signal: controller.signal,
          onError: () => {
            controller.abort(reason);
          },
        },
      );
      await expect(promise).rejects.toBe(reason);
      expect(attempts).toBe(1);
    });

    it('yields to the event loop when delay is 0 so timers can fire', async () => {
      await expect(
        raceWithTimeoutAndSignal(
          signal => {
            return retry(
              () => {
                throw new Error('always fails');
              },
              {delay: 0, signal},
            );
          },
          {timeout: 15},
        ),
      ).rejects.toThrow(TimeoutError);
    });
  });
});
