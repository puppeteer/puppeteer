/**
 * @license
 * Copyright 2026 Google LLC.
 * SPDX-License-Identifier: Apache-2.0
 */
import {describe, it} from 'node:test';

import expect from 'expect';

import {BidiSerializer} from './Serializer.js';

describe('BidiSerializer', () => {
  it('should serialize plain objects containing BigInt', () => {
    expect(BidiSerializer.serialize({a: 1n})).toEqual({
      type: 'object',
      value: [
        [
          {type: 'string', value: 'a'},
          {type: 'bigint', value: '1'},
        ],
      ],
    });
  });

  it('should serialize nested objects and arrays containing BigInt', () => {
    expect(BidiSerializer.serialize({a: {b: 1n}, c: [2n]})).toEqual({
      type: 'object',
      value: [
        [
          {type: 'string', value: 'a'},
          {
            type: 'object',
            value: [
              [
                {type: 'string', value: 'b'},
                {type: 'bigint', value: '1'},
              ],
            ],
          },
        ],
        [
          {type: 'string', value: 'c'},
          {
            type: 'array',
            value: [{type: 'bigint', value: '2'}],
          },
        ],
      ],
    });
  });

  it('should serialize shared non-circular references', () => {
    const sharedObj = {x: 1n};
    const expectedSharedObj = {
      type: 'object',
      value: [
        [
          {type: 'string', value: 'x'},
          {type: 'bigint', value: '1'},
        ],
      ],
    };

    expect(BidiSerializer.serialize({a: sharedObj, b: sharedObj})).toEqual({
      type: 'object',
      value: [
        [{type: 'string', value: 'a'}, expectedSharedObj],
        [{type: 'string', value: 'b'}, expectedSharedObj],
      ],
    });

    expect(BidiSerializer.serialize([sharedObj, sharedObj])).toEqual({
      type: 'array',
      value: [expectedSharedObj, expectedSharedObj],
    });

    const sharedArr = [1n];
    const expectedSharedArr = {
      type: 'array',
      value: [{type: 'bigint', value: '1'}],
    };

    expect(BidiSerializer.serialize({a: sharedArr, b: sharedArr})).toEqual({
      type: 'object',
      value: [
        [{type: 'string', value: 'a'}, expectedSharedArr],
        [{type: 'string', value: 'b'}, expectedSharedArr],
      ],
    });

    expect(BidiSerializer.serialize([sharedArr, sharedArr])).toEqual({
      type: 'array',
      value: [expectedSharedArr, expectedSharedArr],
    });
  });

  it('should reject circular objects', () => {
    const obj: Record<string, unknown> = {};
    obj['self'] = obj;

    expect(() => {
      return BidiSerializer.serialize(obj);
    }).toThrow('Recursive objects are not allowed.');
  });

  it('should reject circular arrays', () => {
    const arr: unknown[] = [];
    arr.push(arr);

    expect(() => {
      return BidiSerializer.serialize(arr);
    }).toThrow('Recursive objects are not allowed.');
  });
});
