/**
 * @license
 * Copyright 2018 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';

import {
  decodeBinaryTransferResult,
  mergeUint8Arrays,
  stringToTypedArray,
  wrapBinaryTransferFunction,
} from './encoding.js';

describe('Typed Array helpers', function () {
  describe('stringToTypedArray', function () {
    it('should get body length from empty string', async () => {
      const result = stringToTypedArray('');

      expect(Buffer.from('').compare(Buffer.from(result))).toBe(0);
    });
    it('should get body length from latin string', async () => {
      const body = 'Lorem ipsum dolor sit amet';
      const result = stringToTypedArray(body);

      expect(Buffer.from(body).compare(Buffer.from(result))).toBe(0);
    });
    it('should get body length from string with emoji', async () => {
      const body = 'How Long is this string in bytes 📏?';
      const result = stringToTypedArray(body);

      expect(Buffer.from(body).compare(Buffer.from(result))).toBe(0);
    });

    it('should get body length from base64', async () => {
      const body = btoa('Lorem ipsum dolor sit amet');
      const result = stringToTypedArray(body, true);

      expect(Buffer.from(body, 'base64').compare(Buffer.from(result))).toBe(0);
    });

    it('should get body length from base64 containing emoji', async () => {
      // 'How Long is this string in bytes 📏?';
      const base64 = 'SG93IExvbmcgaXMgdGhpcyBzdHJpbmcgaW4gYnl0ZXMg8J+Tjz8=';
      const result = stringToTypedArray(base64, true);

      expect(Buffer.from(base64, 'base64').compare(Buffer.from(result))).toBe(
        0,
      );
    });
  });

  describe('mergeUint8Arrays', () => {
    it('should work', () => {
      const one = new Uint8Array([1]);
      const two = new Uint8Array([12]);
      const three = new Uint8Array([123]);

      expect(mergeUint8Arrays([one, two, three])).toEqual(
        new Uint8Array([1, 12, 123]),
      );
    });

    it('should work with empty arrays', () => {
      const one = new Uint8Array([1]);
      const two = new Uint8Array([]);
      const three = new Uint8Array([]);

      expect(mergeUint8Arrays([one, two, three])).toEqual(new Uint8Array([1]));
    });
  });

  describe('binary transfer helpers', () => {
    it('round-trips Uint8Array, subarrays, Float64Array, DataView, and ArrayBuffer', async () => {
      const cases = [
        new Uint8Array([0, 1, 127, 255]),
        new Uint8Array(0),
        new Uint8Array([10, 20, 30, 40]).subarray(1, 3),
        new Int32Array([-100000, 0, 100000]),
        new Float64Array([1.5, -2.25, Math.PI]),
        new BigInt64Array([BigInt(-123), BigInt(456)]),
        new DataView(new Uint8Array([1, 2, 3, 4]).buffer, 1, 2),
        new Uint8Array([7, 8, 9]).buffer,
      ];

      for (const expected of cases) {
        const wrappedSource = wrapBinaryTransferFunction('x => x');
        const wrappedFn = new Function(`return ${wrappedSource}`)() as (
          val: unknown,
        ) => Promise<unknown>;
        const encoded = await wrappedFn(expected);
        const decoded = decodeBinaryTransferResult(encoded);

        expect(decoded?.constructor?.name).toBe(expected.constructor.name);
        if (expected instanceof ArrayBuffer) {
          expect(new Uint8Array(decoded as ArrayBuffer)).toEqual(
            new Uint8Array(expected),
          );
        } else if (expected instanceof DataView) {
          const dv = decoded as DataView;
          expect(
            new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength),
          ).toEqual(
            new Uint8Array(
              expected.buffer,
              expected.byteOffset,
              expected.byteLength,
            ),
          );
        } else {
          expect(decoded).toEqual(expected);
        }
      }
    });

    it('passes through non-binary values untouched', async () => {
      const wrappedSource = wrapBinaryTransferFunction('x => x');
      const wrappedFn = new Function(`return ${wrappedSource}`)() as (
        val: unknown,
      ) => Promise<unknown>;
      for (const value of [null, undefined, 42, 'hello', {a: 1}, [1, 2]]) {
        expect(decodeBinaryTransferResult(await wrappedFn(value))).toEqual(
          value,
        );
      }
    });
  });
});
