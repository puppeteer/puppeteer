/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';
import {runInNewContext} from 'node:vm';

import expect from 'expect';
import sinon from 'sinon';

import {NEVER, firstValueFrom, of, race} from '../../third_party/rxjs/rxjs.js';
import type {CDPSession} from '../api/CDPSession.js';

import {
  evaluationString,
  fromAbortSignal,
  getEvaluationStackLines,
  getReadableAsTypedArray,
  getReadableFromProtocolStream,
  getSourcePuppeteerURLIfAvailable,
  parsePDFOptions,
  timeout,
  unitToPixels,
  withSourcePuppeteerURLIfNone,
} from './util.js';

describe('util', () => {
  describe('getEvaluationStackLines', () => {
    const createCallFrame = (functionName: string, url: string) => {
      return {functionName, url, lineNumber: 0, columnNumber: 6};
    };

    it('formats 0-based positions as 1-based ones in call order', () => {
      expect(
        getEvaluationStackLines([
          createCallFrame('inner', 'http://localhost/app.js'),
          createCallFrame('', 'http://localhost/app.js'),
          createCallFrame('poll', 'pptr:internal'),
          createCallFrame('named', 'pptr:evaluate;test.js%3A1%3A2'),
          createCallFrame('', 'pptr:evaluate;test.js%3A1%3A2'),
        ]),
      ).toEqual([
        '    at inner (http://localhost/app.js:1:7)',
        '    at <anonymous> (http://localhost/app.js:1:7)',
        '    at poll (pptr:internal:1:7)',
        '    at named (evaluate at test.js:1:2, <anonymous>:1:7)',
        '    at evaluate (evaluate at test.js:1:2, <anonymous>:1:7)',
      ]);
    });

    it('keeps the innermost frames if there are more than the limit', () => {
      const callFrames = Array.from(
        {length: Error.stackTraceLimit + 5},
        (_, index) => {
          return createCallFrame(`f${index}`, 'http://localhost/app.js');
        },
      );
      const lines = getEvaluationStackLines(callFrames);
      expect(lines).toHaveLength(Error.stackTraceLimit);
      expect(lines[0]).toContain('at f0 ');
    });

    it('returns no lines without call frames', () => {
      expect(getEvaluationStackLines()).toEqual([]);
    });
  });

  describe('parsePDFOptions', () => {
    it('returns default options when none are provided', () => {
      const parsed = parsePDFOptions();
      expect(parsed.width).toBe(8.5);
      expect(parsed.height).toBe(11);
      expect(parsed.margin).toEqual({
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
      });

      const parsedCm = parsePDFOptions({}, 'cm');
      expect(parsedCm.width).toBe(21.59);
      expect(parsedCm.height).toBe(27.94);
      expect(parsedCm.margin).toEqual({
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
      });
    });

    it('uses the defaults for options that are explicitly undefined', () => {
      const parsed = parsePDFOptions({
        scale: undefined,
        displayHeaderFooter: undefined,
        headerTemplate: undefined,
        footerTemplate: undefined,
        printBackground: undefined,
        landscape: undefined,
        pageRanges: undefined,
        preferCSSPageSize: undefined,
        omitBackground: undefined,
        outline: undefined,
        tagged: undefined,
        waitForFonts: undefined,
      });
      expect(parsed).toEqual(parsePDFOptions());
      expect(parsed.tagged).toBe(true);
      expect(parsed.waitForFonts).toBe(true);
    });

    it('does not send empty header and footer templates (#2027)', () => {
      const parsed = parsePDFOptions({
        displayHeaderFooter: true,
        headerTemplate: '',
        footerTemplate: '',
      });
      expect(parsed.headerTemplate).not.toBe('');
      expect(parsed.footerTemplate).not.toBe('');
    });

    it('uses default dimension in lengthUnit when only width or height is omitted', () => {
      expect(parsePDFOptions({width: '5in'})).toMatchObject({
        width: 5,
        height: 11,
      });
      expect(parsePDFOptions({height: '5in'})).toMatchObject({
        width: 8.5,
        height: 5,
      });
      expect(parsePDFOptions({width: '10cm'}, 'cm')).toMatchObject({
        width: 10,
        height: 27.94,
      });
      expect(parsePDFOptions({height: '10cm'}, 'cm')).toMatchObject({
        width: 21.59,
        height: 10,
      });
    });

    it('converts CSS units using exact specification ratios', () => {
      expect(unitToPixels).toEqual({
        px: 1,
        in: 96,
        cm: 96 / 2.54,
        mm: 96 / 25.4,
        pt: 96 / 72,
        pc: 16,
      });

      expect(parsePDFOptions({width: 96, height: '96'}).width).toBe(1);
      expect(parsePDFOptions({width: 96, height: '96'}).height).toBe(1);
      expect(parsePDFOptions({width: '96px', height: '1in'}).width).toBe(1);
      expect(parsePDFOptions({width: '96px', height: '1in'}).height).toBe(1);
      expect(
        parsePDFOptions({width: '2.54cm', height: '25.4mm'}).width,
      ).toBeCloseTo(1, 12);
      expect(
        parsePDFOptions({width: '2.54cm', height: '25.4mm'}).height,
      ).toBeCloseTo(1, 12);
      expect(parsePDFOptions({width: '72pt', height: '6pc'}).width).toBeCloseTo(
        1,
        12,
      );
      expect(
        parsePDFOptions({width: '72pt', height: '6pc'}).height,
      ).toBeCloseTo(1, 12);
    });

    it('does not inflate mm dimensions across integer point boundaries (#2278)', () => {
      const parsed = parsePDFOptions({
        width: '556.27mm',
        height: '145.27mm',
      });
      expect(parsed.width * 72).toBeCloseTo((556.27 / 25.4) * 72, 10);
      expect(parsed.width * 72).toBeLessThan(1577);
    });

    it('supports lengthUnit in cm', () => {
      const parsed = parsePDFOptions(
        {
          width: '10cm',
          height: '100mm',
          margin: {
            top: '2.54cm',
            bottom: '25.4mm',
            left: '72pt',
            right: '6pc',
          },
        },
        'cm',
      );
      expect(parsed.width).toBeCloseTo(10, 12);
      expect(parsed.height).toBeCloseTo(10, 12);
      expect(parsed.margin.top).toBeCloseTo(2.54, 12);
      expect(parsed.margin.bottom).toBeCloseTo(2.54, 12);
      expect(parsed.margin.left).toBeCloseTo(2.54, 12);
      expect(parsed.margin.right).toBeCloseTo(2.54, 12);
    });

    it('handles case-insensitive unit suffixes', () => {
      expect(
        parsePDFOptions({width: '2.54CM', height: '25.4MM'}).width,
      ).toBeCloseTo(1, 12);
      expect(
        parsePDFOptions({width: '2.54CM', height: '25.4MM'}).height,
      ).toBeCloseTo(1, 12);
      expect(parsePDFOptions({width: '72PT', height: '6PC'}).width).toBeCloseTo(
        1,
        12,
      );
      expect(
        parsePDFOptions({width: '72PT', height: '6PC'}).height,
      ).toBeCloseTo(1, 12);
    });

    it('supports paper formats and enables tagged when outline is true', () => {
      const parsed = parsePDFOptions({
        format: 'a4',
        tagged: false,
        outline: true,
      });
      expect(parsed.width).toBe(8.2677);
      expect(parsed.height).toBe(11.6929);
      expect(parsed.tagged).toBe(true);

      const parsedCm = parsePDFOptions({format: 'a4'}, 'cm');
      expect(parsedCm.width).toBe(21);
      expect(parsedCm.height).toBe(29.7);
    });

    it('does not modify the options', () => {
      const options = Object.freeze({tagged: false, outline: true});
      const parsed = parsePDFOptions(options);
      expect(parsed.tagged).toBe(true);
      expect(options).toEqual({tagged: false, outline: true});
    });

    it('throws on invalid unit values and unknown paper formats', () => {
      expect(() => {
        return parsePDFOptions({width: '10invalid'});
      }).toThrow('Failed to parse parameter value: 10invalid');
      expect(() => {
        return parsePDFOptions({width: {} as never});
      }).toThrow('page.pdf() Cannot handle parameter type: object');
      expect(() => {
        return parsePDFOptions({format: 'unknown' as never});
      }).toThrow('Unknown paper format: unknown');
    });
  });

  describe('evaluationString', () => {
    // Evaluates the generated source and returns what the page function sees.
    const roundTrip = (value: unknown): unknown => {
      return runInNewContext(
        evaluationString((arg: unknown) => {
          return arg;
        }, value),
      );
    };

    it('returns a string unchanged and rejects arguments for it', () => {
      expect(evaluationString('1 + 1')).toBe('1 + 1');
      expect(() => {
        return evaluationString('1 + 1', 2);
      }).toThrow('Cannot evaluate a string with arguments');
    });

    it('serializes JSON compatible arguments', () => {
      const fn = (..._args: unknown[]) => {};
      expect(evaluationString(fn, 'a', 1, true, null, [1, 2], {b: 3})).toBe(
        `(${fn})("a",1,true,null,[1,2],{"b":3})`,
      );
    });

    it('keeps undefined arguments in place', () => {
      expect(roundTrip(undefined)).toBe(undefined);
      const fn = (..._args: unknown[]) => {};
      expect(evaluationString(fn, undefined, 1)).toBe(`(${fn})(undefined,1)`);
    });

    it('preserves NaN, Infinity and -Infinity', () => {
      expect(roundTrip(NaN)).toBe(NaN);
      expect(roundTrip(Infinity)).toBe(Infinity);
      expect(roundTrip(-Infinity)).toBe(-Infinity);
    });

    it('preserves negative zero', () => {
      expect(Object.is(roundTrip(-0), -0)).toBe(true);
      expect(Object.is(roundTrip(0), 0)).toBe(true);
    });

    it('preserves bigint arguments', () => {
      expect(roundTrip(10n)).toBe(10n);
      expect(roundTrip(-5n)).toBe(-5n);
      expect(roundTrip(2n ** 70n)).toBe(2n ** 70n);
    });

    it('keeps the position of every argument', () => {
      const fn = (..._args: unknown[]) => {};
      expect(evaluationString(fn, NaN, 1, -0, 2n)).toBe(`(${fn})(NaN,1,-0,2n)`);
    });
  });

  describe('fromAbortSignal', () => {
    it('errors immediately if the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort(new Error('aborted'));
      await expect(
        firstValueFrom(
          race(fromAbortSignal(controller.signal), of('pending' as const)),
        ),
      ).rejects.toThrow('aborted');
    });

    it('errors if the signal is aborted after subscribing', async () => {
      const controller = new AbortController();
      const result = firstValueFrom(
        race(fromAbortSignal(controller.signal), NEVER),
      );
      controller.abort(new Error('aborted'));
      await expect(result).rejects.toThrow('aborted');
    });

    it('preserves the original cause of an already aborted signal', async () => {
      const cause = new Error('original cause');
      const reason = new Error('aborted', {cause});
      await expect(
        firstValueFrom(fromAbortSignal(AbortSignal.abort(reason))),
      ).rejects.toBe(reason);
      expect(reason.cause).toBe(cause);
    });

    it('preserves the original cause when aborted after subscribing', async () => {
      const cause = new Error('original cause');
      const reason = new Error('aborted', {cause});
      const controller = new AbortController();
      const result = firstValueFrom(
        fromAbortSignal(controller.signal, new Error('operation')),
      );
      controller.abort(reason);
      await expect(result).rejects.toBe(reason);
      expect(reason.cause).toBe(cause);
    });

    it('attaches the operation cause if the reason has no cause', async () => {
      const cause = new Error('operation');
      const reason = new Error('aborted');
      await expect(
        firstValueFrom(fromAbortSignal(AbortSignal.abort(reason), cause)),
      ).rejects.toBe(reason);
      expect(reason.cause).toBe(cause);
    });

    it('does not add an undefined cause to the reason', async () => {
      const reason = new Error('aborted');
      await expect(
        firstValueFrom(fromAbortSignal(AbortSignal.abort(reason))),
      ).rejects.toBe(reason);
      expect(Object.hasOwn(reason, 'cause')).toBe(false);
    });

    it('does not emit while the signal is not aborted', async () => {
      const controller = new AbortController();
      await expect(
        firstValueFrom(
          race(fromAbortSignal(controller.signal), of('pending' as const)),
        ),
      ).resolves.toBe('pending');
    });
  });

  describe('getReadableAsTypedArray', () => {
    it('closes the protocol stream if the output file cannot be opened', async () => {
      const commands: string[] = [];
      const client = {
        send: async (method: string) => {
          commands.push(method);
          if (method === 'IO.read') {
            return {data: 'abc', base64Encoded: false, eof: false};
          }
          return {};
        },
      } as unknown as CDPSession;

      const readable = await getReadableFromProtocolStream(client, 'handle');
      // The default environment cannot open files for writing.
      await expect(
        getReadableAsTypedArray(readable, 'some-path', () => {
          return undefined;
        }),
      ).rejects.toThrow('openFileForWriting is not available');
      expect(commands).toContain('IO.close');
    });
  });

  describe('withSourcePuppeteerURLIfNone', () => {
    it('does not throw when the caller frame is not available', () => {
      const original = Error.stackTraceLimit;
      Error.stackTraceLimit = 2;
      try {
        const fn = () => {
          return 1;
        };
        expect(withSourcePuppeteerURLIfNone('evaluate', fn)).toBe(fn);
        expect(getSourcePuppeteerURLIfAvailable(fn)).toBeUndefined();
      } finally {
        Error.stackTraceLimit = original;
      }
    });
  });

  describe('timeout', () => {
    it('should throw after the given time', () => {
      const clock = sinon.useFakeTimers();
      try {
        const onError = sinon.spy();
        timeout(1000).subscribe({error: onError});

        clock.tick(999);
        expect(onError.called).toBe(false);

        clock.tick(1);
        expect(onError.calledOnce).toBe(true);
      } finally {
        clock.restore();
      }
    });

    it('should not throw early if the timeout is longer than a timer supports', () => {
      const clock = sinon.useFakeTimers();
      try {
        for (const ms of [2 ** 31, Infinity]) {
          const onError = sinon.spy();
          const subscription = timeout(ms).subscribe({error: onError});

          clock.tick(60_000);

          expect(onError.called).toBe(false);
          subscription.unsubscribe();
        }
      } finally {
        clock.restore();
      }
    });
  });
});
