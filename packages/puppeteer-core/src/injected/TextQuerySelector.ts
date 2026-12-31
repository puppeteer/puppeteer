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

/**
 * The nodes visited by text queries for the same text, and whether they contain
 * a match. Queries that share it search nodes nested in each other only once
 * and yield each match only once.
 *
 * @internal
 */
export type VisitedNodes = Map<Node, boolean>;

const queryAll = function* (
  root: Node,
  selector: string,
  normalized: boolean,
  visited: VisitedNodes,
): Generator<Element, boolean> {
  // The matches in a visited node were already yielded.
  let matched = visited.get(root);
  if (matched !== undefined) {
    return matched;
  }
  matched = false;
  for (const node of root.childNodes) {
    if (node instanceof Element && isSuitableNodeForTextMatching(node)) {
      if (yield* queryAll(node, selector, normalized, visited)) {
        matched = true;
      }
    }
  }
  if (root instanceof Element && root.shadowRoot) {
    if (yield* queryAll(root.shadowRoot, selector, normalized, visited)) {
      matched = true;
    }
  }

  if (
    !matched &&
    root instanceof Element &&
    isSuitableNodeForTextMatching(root)
  ) {
    const text = normalized
      ? createNormalizedTextContent(root)
      : createTextContent(root).full;
    if (text.includes(selector)) {
      yield root;
      matched = true;
    }
  }
  visited.set(root, matched);
  return matched;
};

/**
 * Queries the given node for all nodes matching the given text selector.
 *
 * @internal
 */
export const textQuerySelectorAll = function* (
  root: Node,
  selector: string,
  visited: VisitedNodes = new Map(),
): Generator<Element> {
  yield* queryAll(root, selector, false, visited);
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
  visited: VisitedNodes = new Map(),
): Generator<Element> {
  yield* queryAll(root, normalizeWhitespace(selector), true, visited);
};
