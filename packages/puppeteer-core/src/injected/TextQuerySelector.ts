/**
 * @license
 * Copyright 2022 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  createNormalizedTextContent,
  createTextContent,
  isSuitableNodeForTextMatching,
  normalizeWhitespace,
} from './TextContent.js';

const queryAll = function* (
  root: Node,
  selector: string,
  normalized: boolean,
): Generator<Element> {
  let yielded = false;
  for (const node of root.childNodes) {
    if (node instanceof Element && isSuitableNodeForTextMatching(node)) {
      for (const match of queryAll(node, selector, normalized)) {
        yield match;
        yielded = true;
      }
    }
  }
  if (root instanceof Element && root.shadowRoot) {
    for (const match of queryAll(root.shadowRoot, selector, normalized)) {
      yield match;
      yielded = true;
    }
  }
  if (yielded) {
    return;
  }

  if (root instanceof Element && isSuitableNodeForTextMatching(root)) {
    const text = normalized
      ? createNormalizedTextContent(root)
      : createTextContent(root).full;
    if (text.includes(selector)) {
      yield root;
    }
  }
};

/**
 * Queries the given node for all nodes matching the given text selector.
 *
 * @internal
 */
export const textQuerySelectorAll = function* (
  root: Node,
  selector: string,
): Generator<Element> {
  yield* queryAll(root, selector, false);
};

/**
 * Queries the given node for all nodes matching the given text selector.
 * Runs of ASCII whitespace in the text of the nodes and in the selector are
 * collapsed into a single space before matching.
 *
 * @internal
 */
export const normalizedTextQuerySelectorAll = function* (
  root: Node,
  selector: string,
): Generator<Element> {
  yield* queryAll(root, normalizeWhitespace(selector), true);
};
