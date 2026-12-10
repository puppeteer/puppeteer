/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type * as Bidi from 'webdriver-bidi-protocol';

import {isDate, isPlainObject, isRegExp} from '../common/util.js';

/**
 * @internal
 */
class UnserializableError extends Error {}

/**
 * @internal
 */
export class BidiSerializer {
  static serialize(arg: unknown): Bidi.Script.LocalValue {
    return this.#serialize(arg);
  }

  static #serialize(
    arg: unknown,
    seen = new Set<object>(),
  ): Bidi.Script.LocalValue {
    switch (typeof arg) {
      case 'symbol':
      case 'function':
        throw new UnserializableError(`Unable to serializable ${typeof arg}`);
      case 'object':
        return this.#serializeObject(arg, seen);

      case 'undefined':
        return {
          type: 'undefined',
        };
      case 'number':
        return this.#serializeNumber(arg);
      case 'bigint':
        return {
          type: 'bigint',
          value: arg.toString(),
        };
      case 'string':
        return {
          type: 'string',
          value: arg,
        };
      case 'boolean':
        return {
          type: 'boolean',
          value: arg,
        };
    }
  }

  static #serializeNumber(arg: number): Bidi.Script.LocalValue {
    let value: Bidi.Script.SpecialNumber | number;
    if (Object.is(arg, -0)) {
      value = '-0';
    } else if (Object.is(arg, Infinity)) {
      value = 'Infinity';
    } else if (Object.is(arg, -Infinity)) {
      value = '-Infinity';
    } else if (Object.is(arg, NaN)) {
      value = 'NaN';
    } else {
      value = arg;
    }
    return {
      type: 'number',
      value,
    };
  }

  static #serializeObject(
    arg: object | null,
    seen: Set<object>,
  ): Bidi.Script.LocalValue {
    if (arg === null) {
      return {
        type: 'null',
      };
    }
    if (seen.has(arg)) {
      throw new UnserializableError('Recursive objects are not allowed.');
    }
    if (Array.isArray(arg)) {
      seen.add(arg);
      try {
        const parsedArray = Array.from(arg, subArg => {
          return this.#serialize(subArg, seen);
        });

        return {
          type: 'array',
          value: parsedArray,
        };
      } finally {
        seen.delete(arg);
      }
    } else if (isPlainObject(arg)) {
      seen.add(arg);
      try {
        const parsedObject: Bidi.Script.MappingLocalValue = [];
        for (const key in arg) {
          parsedObject.push([
            this.#serialize(key, seen),
            this.#serialize(arg[key], seen),
          ]);
        }

        return {
          type: 'object',
          value: parsedObject,
        };
      } finally {
        seen.delete(arg);
      }
    } else if (isRegExp(arg)) {
      return {
        type: 'regexp',
        value: {
          pattern: arg.source,
          flags: arg.flags,
        },
      };
    } else if (isDate(arg)) {
      return {
        type: 'date',
        value: arg.toISOString(),
      };
    }

    throw new UnserializableError(
      'Custom object serialization not possible. Use plain objects instead.',
    );
  }
}
