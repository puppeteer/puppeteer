/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type * as Bidi from 'webdriver-bidi-protocol';

import type {Logger} from '../common/Debug.js';
import {DEBUG_PREFIXES} from '../common/Debug.js';
/**
 * @internal
 */
export class BidiDeserializer {
  static deserialize(result: Bidi.Script.RemoteValue, logger?: Logger): any {
    return this.#deserialize(result, new Map(), logger);
  }

  // `seen` maps the `internalId` of the values deserialized so far to the
  // result. The remote end may send the contents of a value only the first
  // time it appears in a result; later occurrences then carry just the
  // `internalId`.
  static #deserialize(
    result: Bidi.Script.RemoteValue,
    seen: Map<string, unknown>,
    logger?: Logger,
  ): any {
    if (!result) {
      logger?.(DEBUG_PREFIXES.error)?.('Service did not produce a result.');
      return undefined;
    }

    const internalId = 'internalId' in result ? result.internalId : undefined;
    if (internalId !== undefined && seen.has(internalId)) {
      return seen.get(internalId);
    }
    const value = this.#deserializeValue(result, seen, logger);
    if (internalId !== undefined) {
      seen.set(internalId, value);
    }
    return value;
  }

  static #deserializeValue(
    result: Bidi.Script.RemoteValue,
    seen: Map<string, unknown>,
    logger?: Logger,
  ): any {
    switch (result.type) {
      case 'array':
        return result.value?.map(value => {
          return this.#deserialize(value, seen, logger);
        });
      case 'set':
        return result.value?.reduce((acc: Set<unknown>, value) => {
          return acc.add(this.#deserialize(value, seen, logger));
        }, new Set());
      case 'object':
        return result.value?.reduce((acc: Record<any, unknown>, tuple) => {
          const {key, value} = this.#deserializeTuple(tuple, seen, logger);
          acc[key as any] = value;
          return acc;
        }, {});
      case 'map':
        return result.value?.reduce((acc: Map<unknown, unknown>, tuple) => {
          const {key, value} = this.#deserializeTuple(tuple, seen, logger);
          return acc.set(key, value);
        }, new Map());
      case 'promise':
        return {};
      case 'regexp':
        return new RegExp(result.value.pattern, result.value.flags);
      case 'date':
        return new Date(result.value);
      case 'undefined':
        return undefined;
      case 'null':
        return null;
      case 'number':
        return this.#deserializeNumber(result.value);
      case 'bigint':
        return BigInt(result.value);
      case 'boolean':
        return Boolean(result.value);
      case 'string':
        return result.value;
    }

    logger?.(DEBUG_PREFIXES.error)?.(
      `Deserialization of type ${result.type} not supported.`,
    );
    return undefined;
  }

  static #deserializeNumber(value: Bidi.Script.SpecialNumber | number): number {
    switch (value) {
      case '-0':
        return -0;
      case 'NaN':
        return NaN;
      case 'Infinity':
        return Infinity;
      case '-Infinity':
        return -Infinity;
      default:
        return value;
    }
  }

  static #deserializeTuple(
    [serializedKey, serializedValue]: [
      Bidi.Script.RemoteValue | string,
      Bidi.Script.RemoteValue,
    ],
    seen: Map<string, unknown>,
    logger?: Logger,
  ): {key: unknown; value: unknown} {
    const key =
      typeof serializedKey === 'string'
        ? serializedKey
        : this.#deserialize(serializedKey, seen, logger);
    const value = this.#deserialize(serializedValue, seen, logger);

    return {key, value};
  }
}
