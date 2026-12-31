/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';

import {
  abortError,
  combineSignals,
  onAbort,
  scopedAbort,
  sleep,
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
});
