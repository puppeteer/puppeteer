/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @internal
 */
export function stringToTypedArray(
  string: string,
  base64Encoded = false,
): Uint8Array<ArrayBuffer> {
  if (base64Encoded) {
    if ('fromBase64' in Uint8Array) {
      // @ts-expect-error fromBase64 is newer than the types we use.
      return Uint8Array.fromBase64(string);
    }
    // TODO: remove Buffer in v26 when it becomes LTS.
    if (typeof Buffer === 'function') {
      return Buffer.from(string, 'base64');
    }
    return Uint8Array.from(atob(string), m => {
      return m.codePointAt(0)!;
    });
  }
  return new TextEncoder().encode(string);
}

/**
 * @internal
 */
export function stringToBase64(str: string): string {
  return typedArrayToBase64(new TextEncoder().encode(str));
}

/**
 * @internal
 */
export function typedArrayToBase64(typedArray: Uint8Array): string {
  // chunkSize should be less V8 limit on number of arguments!
  // https://github.com/v8/v8/blob/d3de848bea727518aee94dd2fd42ba0b62037a27/src/objects/code.h#L444
  const chunkSize = 65534;
  const chunks = [];

  for (let i = 0; i < typedArray.length; i += chunkSize) {
    const chunk = typedArray.subarray(i, i + chunkSize);
    chunks.push(String.fromCodePoint.apply(null, chunk as unknown as number[]));
  }

  const binaryString = chunks.join('');
  return btoa(binaryString);
}

/**
 * @internal
 */
export function mergeUint8Arrays(items: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let length = 0;
  for (const item of items) {
    length += item.length;
  }

  // Create a new array with total length and merge all source arrays.
  const result = new Uint8Array(length);
  let offset = 0;
  for (const item of items) {
    result.set(item, offset);
    offset += item.length;
  }

  return result;
}

const BINARY_RESULT_MARKER = `__puppeteer_binary_${
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : Math.random().toString(36).slice(2)
}__`;

type TypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array
  | BigInt64Array
  | BigUint64Array;

interface TypedArrayConstructor {
  new (
    buffer: ArrayBufferLike,
    byteOffset?: number,
    length?: number,
  ): TypedArray;
  readonly BYTES_PER_ELEMENT: number;
}

const TYPED_ARRAY_CONSTRUCTORS: Record<string, TypedArrayConstructor> = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
};

/**
 * Wraps a serialized page function so top-level TypedArray, DataView, and
 * ArrayBuffer return values are base64-encoded instead of JSON-serialized as
 * index-keyed objects.
 *
 * @internal
 */
export function wrapBinaryTransferFunction(
  functionDeclaration: string,
): string {
  const markerLiteral = JSON.stringify(BINARY_RESULT_MARKER);
  return `async (...__puppeteerArgs) => {
  const __result = await (\n${functionDeclaration}\n).apply(this, __puppeteerArgs);
  if (
    __result !== null &&
    typeof __result === 'object' &&
    (ArrayBuffer.isView(__result) ||
      __result instanceof ArrayBuffer ||
      (typeof __result.byteLength === 'number' &&
        Object.prototype.toString.call(__result) === '[object ArrayBuffer]'))
  ) {
    const __kind = __result.constructor ? __result.constructor.name : 'Uint8Array';
    const __isArrayBuffer =
      __result instanceof ArrayBuffer ||
      Object.prototype.toString.call(__result) === '[object ArrayBuffer]';
    const __bytes = __isArrayBuffer
      ? new Uint8Array(__result)
      : new Uint8Array(__result.buffer, __result.byteOffset, __result.byteLength);
    let __base64;
    if (typeof __bytes.toBase64 === 'function') {
      __base64 = __bytes.toBase64();
    } else {
      const __chunkSize = 65534;
      const __chunks = [];
      for (let __i = 0; __i < __bytes.length; __i += __chunkSize) {
        __chunks.push(
          String.fromCharCode.apply(null, __bytes.subarray(__i, __i + __chunkSize)),
        );
      }
      __base64 = btoa(__chunks.join(''));
    }
    return {[${markerLiteral}]: __kind, data: __base64};
  }
  return __result;
}`;
}

/**
 * Decodes a binary marker object produced by {@link wrapBinaryTransferFunction}
 * back into its corresponding TypedArray, DataView, or ArrayBuffer.
 *
 * @internal
 */
export function decodeBinaryTransferResult(value: unknown): unknown {
  if (
    value !== null &&
    typeof value === 'object' &&
    BINARY_RESULT_MARKER in value
  ) {
    const record = value as Record<string, unknown>;
    const kind = record[BINARY_RESULT_MARKER];
    const data = record['data'];
    if (typeof kind === 'string' && typeof data === 'string') {
      const rawBytes = stringToTypedArray(data, true);
      // Node's Buffer.from(..., 'base64') may return a view over a shared pool
      // slab whose buffer is larger than the decoded payload and whose
      // Buffer#slice() does not copy. Ensure a tightly-sized, aligned buffer.
      const bytes =
        rawBytes.byteOffset === 0 &&
        rawBytes.byteLength === rawBytes.buffer.byteLength &&
        !(typeof Buffer === 'function' && rawBytes instanceof Buffer)
          ? rawBytes
          : new Uint8Array(rawBytes);

      if (kind === 'ArrayBuffer') {
        return bytes.buffer;
      }
      if (kind === 'DataView') {
        return new DataView(bytes.buffer);
      }
      const Ctor = TYPED_ARRAY_CONSTRUCTORS[kind];
      if (Ctor && bytes.byteLength % Ctor.BYTES_PER_ELEMENT === 0) {
        return new Ctor(
          bytes.buffer,
          0,
          bytes.byteLength / Ctor.BYTES_PER_ELEMENT,
        );
      }
      return bytes;
    }
  }
  return value;
}
