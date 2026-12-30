/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';
import type * as Bidi from 'webdriver-bidi-protocol';

import {BidiDeserializer} from './Deserializer.js';

function deserialize(value: object): any {
  return BidiDeserializer.deserialize(value as Bidi.Script.RemoteValue);
}

const one = {type: 'number', value: 1};

describe('BidiDeserializer', () => {
  describe('repeated values', () => {
    it('should resolve a repeated object', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {type: 'object', internalId: '1', value: [['x', one]]},
          {type: 'object', internalId: '1'},
        ],
      });
      expect(result).toEqual([{x: 1}, {x: 1}]);
      expect(result[1]).toBe(result[0]);
    });

    it('should resolve a repeated array', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {type: 'array', internalId: '1', value: [one]},
          {type: 'array', internalId: '1'},
        ],
      });
      expect(result).toEqual([[1], [1]]);
      expect(result[1]).toBe(result[0]);
    });

    it('should resolve a repeated map', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {type: 'map', internalId: '1', value: [['k', one]]},
          {type: 'map', internalId: '1'},
        ],
      });
      expect(result[0]).toEqual(new Map([['k', 1]]));
      expect(result[1]).toBe(result[0]);
    });

    it('should resolve a repeated set', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {type: 'set', internalId: '1', value: [one]},
          {type: 'set', internalId: '1'},
        ],
      });
      expect(result[0]).toEqual(new Set([1]));
      expect(result[1]).toBe(result[0]);
    });

    it('should resolve a repeated date', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {type: 'date', internalId: '1', value: '1970-01-01T00:00:00.000Z'},
          {type: 'date', internalId: '1'},
        ],
      });
      expect(result[0].getTime()).toBe(0);
      expect(result[1]).toBe(result[0]);
    });

    it('should resolve a repeated regular expression', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {
            type: 'regexp',
            internalId: '1',
            value: {pattern: 'a', flags: 'g'},
          },
          {type: 'regexp', internalId: '1'},
        ],
      });
      expect(result[0]).toEqual(/a/g);
      expect(result[1]).toBe(result[0]);
    });

    it('should resolve a repeated object at a different depth', () => {
      const result = deserialize({
        type: 'object',
        value: [
          [
            'a',
            {
              type: 'object',
              value: [
                [
                  'b',
                  {
                    type: 'object',
                    value: [
                      [
                        'c',
                        {type: 'object', internalId: '1', value: [['x', one]]},
                      ],
                    ],
                  },
                ],
              ],
            },
          ],
          ['d', {type: 'object', internalId: '1'}],
        ],
      });
      expect(result).toEqual({a: {b: {c: {x: 1}}}, d: {x: 1}});
      expect(result.d).toBe(result.a.b.c);
    });

    it('should resolve a repeated object used as a map key', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {type: 'object', internalId: '1', value: [['x', one]]},
          {
            type: 'map',
            value: [[{type: 'object', internalId: '1'}, one]],
          },
        ],
      });
      expect([...result[1].keys()][0]).toBe(result[0]);
    });

    it('should resolve a repeated object inside a set', () => {
      const result = deserialize({
        type: 'array',
        value: [
          {type: 'object', internalId: '1', value: [['x', one]]},
          {type: 'set', value: [{type: 'object', internalId: '1'}]},
        ],
      });
      expect([...result[1]][0]).toBe(result[0]);
    });

    it('should keep a circular reference undefined', () => {
      const result = deserialize({
        type: 'object',
        internalId: '1',
        value: [
          ['c', one],
          ['self', {type: 'object', internalId: '1'}],
        ],
      });
      expect(result).toEqual({c: 1, self: undefined});
    });
  });
});
