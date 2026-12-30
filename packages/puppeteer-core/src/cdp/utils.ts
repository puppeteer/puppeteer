/**
 * @license
 * Copyright 2017 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

import type {Frame} from '../api/Frame.js';
import type {JSHandle} from '../api/JSHandle.js';
import type {WebWorker} from '../api/WebWorker.js';
import {
  ConsoleMessage,
  type ConsoleMessageType,
} from '../common/ConsoleMessage.js';
import {type CallFrame, RemoteException} from '../common/RemoteException.js';
import {PuppeteerURL, evaluationString} from '../common/util.js';
import {assert} from '../util/assert.js';

/**
 * @internal
 */
export function createConsoleMessage(
  event: Protocol.Runtime.ConsoleAPICalledEvent,
  values: JSHandle[],
  targetId?: string,
  frame?: Frame,
  worker?: WebWorker,
): ConsoleMessage {
  const textTokens = [];
  // eslint-disable-next-line max-len -- The comment is long.
  // eslint-disable-next-line @puppeteer/use-using -- These are not owned by this function.
  for (const arg of values) {
    // `join()` would turn `null` and `undefined` into empty strings.
    textTokens.push(String(valueFromJSHandle(arg)));
  }
  const stackTraceLocations = [];
  if (event.stackTrace) {
    for (const callFrame of event.stackTrace.callFrames) {
      stackTraceLocations.push({
        url: callFrame.url,
        lineNumber: callFrame.lineNumber,
        columnNumber: callFrame.columnNumber,
        scriptId: callFrame.scriptId,
      });
    }
  }

  return new ConsoleMessage(
    convertConsoleMessageLevel(event.type),
    textTokens.join(' '),
    values,
    stackTraceLocations,
    frame,
    event.stackTrace,
    targetId,
    worker,
  );
}

/**
 * @internal
 */
export function createEvaluationError(
  details: Protocol.Runtime.ExceptionDetails,
): unknown {
  let name: string;
  let message: string;
  if (!details.exception) {
    name = 'Error';
    message = details.text;
  } else if (
    (details.exception.type !== 'object' ||
      details.exception.subtype !== 'error') &&
    !details.exception.objectId
  ) {
    return valueFromPrimitiveRemoteObject(details.exception);
  } else {
    const detail = getErrorDetails(details);
    name = detail.name;
    message = detail.message;
  }
  const messageHeight = message.split('\n').length;
  const error = new Error(message);
  error.name = name;
  const stackLines = error.stack!.split('\n');
  const messageLines = stackLines.splice(0, messageHeight);

  // The first line is this function which we ignore.
  stackLines.shift();
  if (details.stackTrace && stackLines.length < Error.stackTraceLimit) {
    for (const frame of details.stackTrace.callFrames.reverse()) {
      if (
        PuppeteerURL.isPuppeteerURL(frame.url) &&
        frame.url !== PuppeteerURL.INTERNAL_URL
      ) {
        const url = PuppeteerURL.parse(frame.url);
        stackLines.unshift(
          `    at ${frame.functionName || url.functionName} (${
            url.functionName
          } at ${url.siteString}, <anonymous>:${frame.lineNumber}:${
            frame.columnNumber
          })`,
        );
      } else {
        stackLines.push(
          `    at ${frame.functionName || '<anonymous>'} (${frame.url}:${
            frame.lineNumber
          }:${frame.columnNumber})`,
        );
      }
      if (stackLines.length >= Error.stackTraceLimit) {
        break;
      }
    }
  }

  error.stack = [...messageLines, ...stackLines].join('\n');
  return error;
}

const getErrorDetails = (details: Protocol.Runtime.ExceptionDetails) => {
  let name = '';
  // The description contains the message followed by the stack, if any. The
  // stack can have more lines than `details.stackTrace` has call frames, because
  // the latter does not include built-in functions and async frames.
  let message = (details.exception?.description ?? '').split('\n    at ')[0]!;
  if (details.exception?.className) {
    name = details.exception.className;
  }
  if (name && message.startsWith(`${name}: `)) {
    message = message.slice(name.length + 2);
  }
  return {message, name};
};

/**
 * @internal
 */
export function createRemoteException(
  details: Protocol.Runtime.ExceptionDetails,
  handle?: JSHandle,
): RemoteException {
  let text: string;
  let name: string;
  const exception = details.exception;
  if (!exception) {
    // The browser reports no exception value for exceptions thrown by code
    // that Puppeteer injected, e.g. a callback scheduled inside
    // `Page.evaluate`. Report them like `createClientError` does.
    text = details.text;
    name = 'Error';
  } else if (exception.type === 'object' && exception.subtype === 'error') {
    // The description is the error as rendered by the browser
    // (`${error.name}: ${error.message}`) followed by the stack, if any.
    text = (exception.description ?? '').split('\n    at ')[0]!;
    const header = text.split('\n')[0]!;
    const separator = header.indexOf(': ');
    name = separator === -1 ? header : header.slice(0, separator);
  } else if (exception.objectId) {
    // A non-error object or a symbol was thrown.
    text = exception.description ?? '';
    name = '';
  } else {
    // A primitive value was thrown.
    text =
      exception.description ??
      String(valueFromPrimitiveRemoteObject(exception));
    name = '';
  }

  const stackTrace: CallFrame[] = (details.stackTrace?.callFrames ?? []).map(
    frame => {
      return {
        url: frame.url,
        lineNumber: frame.lineNumber,
        columnNumber: frame.columnNumber,
        functionName: frame.functionName,
      };
    },
  );

  return new RemoteException({
    text,
    name,
    stackTrace,
    location: {
      url: details.url,
      lineNumber: details.lineNumber,
      columnNumber: details.columnNumber,
    },
    handle,
    rawExceptionDetails: details,
  });
}

/**
 * @internal
 */
export function createClientError(
  details: Protocol.Runtime.ExceptionDetails,
): Error | unknown {
  let name: string;
  let message: string;
  if (!details.exception) {
    name = 'Error';
    message = details.text;
  } else if (
    (details.exception.type !== 'object' ||
      details.exception.subtype !== 'error') &&
    !details.exception.objectId
  ) {
    return valueFromPrimitiveRemoteObject(details.exception);
  } else {
    const detail = getErrorDetails(details);
    name = detail.name;
    message = detail.message;
  }
  const error = new Error(message);
  error.name = name;

  const messageHeight = error.message.split('\n').length;
  const messageLines = error.stack!.split('\n').splice(0, messageHeight);

  const stackLines = [];
  if (details.stackTrace) {
    for (const frame of details.stackTrace.callFrames) {
      // Note we need to add `1` because the values are 0-indexed.
      stackLines.push(
        `    at ${frame.functionName || '<anonymous>'} (${frame.url}:${
          frame.lineNumber + 1
        }:${frame.columnNumber + 1})`,
      );
      if (stackLines.length >= Error.stackTraceLimit) {
        break;
      }
    }
  }

  error.stack = [...messageLines, ...stackLines].join('\n');
  return error;
}

/**
 * @internal
 */
export function valueFromJSHandle(handle: JSHandle): unknown {
  const remoteObject = handle.remoteObject();
  if (remoteObject.objectId) {
    return valueFromRemoteObjectReference(handle);
  } else {
    return valueFromPrimitiveRemoteObject(remoteObject);
  }
}

/**
 * @internal
 */
export function valueFromRemoteObjectReference(handle: JSHandle): string {
  const remoteObject = handle.remoteObject();
  assert(
    remoteObject.objectId,
    'Cannot extract value when no objectId is given',
  );
  const description = remoteObject.description ?? '';
  if (remoteObject.subtype === 'error' && description) {
    const newlineIdx = description.indexOf('\n');
    if (newlineIdx === -1) {
      return description;
    }
    return description.slice(0, newlineIdx);
  }
  return `[${remoteObject.subtype || remoteObject.type} ${remoteObject.className}]`;
}

/**
 * @internal
 */
export function valueFromPrimitiveRemoteObject(
  remoteObject: Protocol.Runtime.RemoteObject,
): unknown {
  assert(!remoteObject.objectId, 'Cannot extract value when objectId is given');
  if (remoteObject.unserializableValue) {
    if (remoteObject.type === 'bigint') {
      return BigInt(remoteObject.unserializableValue.replace('n', ''));
    }
    switch (remoteObject.unserializableValue) {
      case '-0':
        return -0;
      case 'NaN':
        return NaN;
      case 'Infinity':
        return Infinity;
      case '-Infinity':
        return -Infinity;
      default:
        throw new Error(
          'Unsupported unserializable value: ' +
            remoteObject.unserializableValue,
        );
    }
  }
  return remoteObject.value;
}

/**
 * @internal
 */
export function addPageBinding(
  type: string,
  name: string,
  prefix: string,
): void {
  // Depending on the frame loading state either Runtime.evaluate or
  // Page.addScriptToEvaluateOnNewDocument might succeed. Let's check that we
  // don't re-wrap Puppeteer's binding. Other globals with the same name, such
  // as `window.print` or an element with that id, have to be replaced.
  // @ts-expect-error: In a different context.
  if (globalThis[name]?.isPuppeteerBinding) {
    return;
  }

  // We replace the CDP binding with a Puppeteer binding.
  Object.assign(globalThis, {
    [name](...args: unknown[]): Promise<unknown> {
      // This is the Puppeteer binding.
      // @ts-expect-error: In a different context.
      // Needs to be the same as CDP_BINDING_PREFIX.
      const callPuppeteer = globalThis[prefix + name];
      callPuppeteer.args ??= new Map();
      callPuppeteer.callbacks ??= new Map();

      const seq = (callPuppeteer.lastSeq ?? 0) + 1;
      callPuppeteer.lastSeq = seq;
      callPuppeteer.args.set(seq, args);

      callPuppeteer(
        JSON.stringify({
          type,
          name,
          seq,
          args,
          isTrivial: !args.some(value => {
            return value instanceof Node;
          }),
        }),
      );

      return new Promise((resolve, reject) => {
        callPuppeteer.callbacks.set(seq, {
          resolve(value: unknown) {
            callPuppeteer.args.delete(seq);
            resolve(value);
          },
          reject(value?: unknown) {
            callPuppeteer.args.delete(seq);
            reject(value);
          },
        });
      });
    },
  });
  // @ts-expect-error: In a different context.
  globalThis[name].isPuppeteerBinding = true;
}

/**
 * @internal
 */
export const CDP_BINDING_PREFIX = 'puppeteer_';

/**
 * @internal
 */
export function pageBindingInitString(type: string, name: string): string {
  return evaluationString(addPageBinding, type, name, CDP_BINDING_PREFIX);
}

/**
 * @internal
 */
export function convertConsoleMessageLevel(method: string): ConsoleMessageType {
  switch (method) {
    case 'warning':
      return 'warn';
    default:
      return method as ConsoleMessageType;
  }
}
