/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  ComplexPSelector,
  ComplexPSelectorList,
  CompoundPSelector,
} from '../injected/PQuerySelector.js';
import {PCombinator} from '../injected/PQuerySelector.js';

const ESCAPE_REGEXP = /\\[\s\S]/g;

const unquote = (text: string): string => {
  if (text.length <= 1) {
    return text;
  }
  if ((text[0] === '"' || text[0] === "'") && text.endsWith(text[0])) {
    text = text.slice(1, -1);
  }
  if (!text.includes('\\')) {
    return text;
  }
  return text.replace(ESCAPE_REGEXP, match => {
    return match[1] as string;
  });
};

// CSS Syntax Level 3 whitespace: SPACE, TAB, LF, FF, CR.
const isWhitespace = (code: number): boolean => {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0c ||
    code === 0x0d
  );
};

const isHexDigit = (code: number): boolean => {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
};

const isAsciiLetter = (code: number): boolean => {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
};

const isIdentChar = (code: number): boolean => {
  return (
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x2d || // -
    code === 0x5f || // _
    code >= 0x80 // non-ASCII
  );
};

const isCombinatorStart = (
  selector: string,
  i: number,
  end: number,
): boolean => {
  const code = selector.charCodeAt(i);
  return (
    code === 0x3e || // >
    code === 0x2b || // +
    code === 0x7e || // ~
    (code === 0x7c && i + 1 < end && selector.charCodeAt(i + 1) === 0x7c) // ||
  );
};

const skipComment = (selector: string, i: number, end: number): number => {
  const close = selector.indexOf('*/', i + 2);
  if (close === -1 || close + 2 > end) {
    return end;
  }
  return close + 2;
};

const skipWhitespaceAndComments = (
  selector: string,
  i: number,
  end: number,
): number => {
  while (i < end) {
    const code = selector.charCodeAt(i);
    if (isWhitespace(code)) {
      i++;
    } else if (
      code === 0x2f &&
      i + 1 < end &&
      selector.charCodeAt(i + 1) === 0x2a
    ) {
      i = skipComment(selector, i, end);
    } else {
      break;
    }
  }
  return i;
};

const scanEscape = (selector: string, i: number, end: number): number => {
  if (i + 1 >= end) {
    throw new Error('Unexpected trailing backslash in selector');
  }
  const next = selector.charCodeAt(i + 1);
  if (next === 0x0a || next === 0x0d || next === 0x0c) {
    throw new Error('Unexpected newline after backslash in selector');
  }
  if (isHexDigit(next)) {
    let j = i + 2;
    const maxHexEnd = Math.min(i + 7, end);
    while (j < maxHexEnd && isHexDigit(selector.charCodeAt(j))) {
      j++;
    }
    if (j < end) {
      const ws = selector.charCodeAt(j);
      if (ws === 0x0d && j + 1 < end && selector.charCodeAt(j + 1) === 0x0a) {
        j += 2;
      } else if (isWhitespace(ws)) {
        j++;
      }
    }
    return j;
  }
  return i + 2;
};

const scanIdent = (selector: string, i: number, end: number): number => {
  while (i < end) {
    const code = selector.charCodeAt(i);
    if (isIdentChar(code)) {
      i++;
    } else if (code === 0x5c) {
      i = scanEscape(selector, i, end);
    } else {
      break;
    }
  }
  return i;
};

const scanCssString = (selector: string, i: number, end: number): number => {
  const quote = selector.charCodeAt(i);
  i++;
  while (i < end) {
    const code = selector.charCodeAt(i);
    if (code === 0x5c) {
      if (i + 1 >= end) {
        throw new Error('Unterminated string in selector');
      }
      if (
        selector.charCodeAt(i + 1) === 0x0d &&
        i + 2 < end &&
        selector.charCodeAt(i + 2) === 0x0a
      ) {
        i += 3;
      } else {
        i += 2;
      }
    } else if (code === quote) {
      return i + 1;
    } else if (code === 0x0a || code === 0x0d || code === 0x0c) {
      throw new Error('Unescaped newline in CSS string');
    } else {
      i++;
    }
  }
  throw new Error('Unterminated string in selector');
};

const scanAttribute = (selector: string, i: number, end: number): number => {
  i++; // skip '['
  while (i < end) {
    const code = selector.charCodeAt(i);
    if (code === 0x5d) {
      return i + 1;
    }
    if (code === 0x22 || code === 0x27) {
      i = scanCssString(selector, i, end);
    } else if (code === 0x5c) {
      i = scanEscape(selector, i, end);
    } else if (
      code === 0x2f &&
      i + 1 < end &&
      selector.charCodeAt(i + 1) === 0x2a
    ) {
      i = skipComment(selector, i, end);
    } else {
      i++;
    }
  }
  throw new Error('Unclosed attribute selector');
};

const scanCssParens = (selector: string, i: number, end: number): number => {
  let depth = 1;
  i++; // skip '('
  while (i < end && depth > 0) {
    const code = selector.charCodeAt(i);
    if (code === 0x28) {
      depth++;
      i++;
    } else if (code === 0x29) {
      depth--;
      i++;
    } else if (code === 0x22 || code === 0x27) {
      i = scanCssString(selector, i, end);
    } else if (code === 0x5c) {
      i = scanEscape(selector, i, end);
    } else if (
      code === 0x2f &&
      i + 1 < end &&
      selector.charCodeAt(i + 1) === 0x2a
    ) {
      i = skipComment(selector, i, end);
    } else {
      i++;
    }
  }
  if (depth !== 0) {
    throw new Error('Unclosed parenthesis in selector');
  }
  return i;
};

const findClosingQuote = (
  selector: string,
  quote: number,
  i: number,
  end: number,
): number => {
  while (i < end) {
    const code = selector.charCodeAt(i);
    if (code === 0x5c) {
      i += 2;
    } else if (code === quote) {
      return i;
    } else {
      i++;
    }
  }
  return -1;
};

const scanPParens = (selector: string, i: number, end: number): number => {
  let depth = 1;
  let noMoreDoubleQuote = false;
  let noMoreSingleQuote = false;
  const argStart = i + 1;
  i = argStart;

  while (i < end && depth > 0) {
    const code = selector.charCodeAt(i);
    if (code === 0x5c) {
      if (i + 1 >= end) {
        throw new Error('Unexpected trailing backslash in P-selector');
      }
      i += 2;
    } else if (code === 0x28) {
      depth++;
      i++;
    } else if (code === 0x29) {
      depth--;
      i++;
    } else if (code === 0x22 && !noMoreDoubleQuote) {
      const close = findClosingQuote(selector, 0x22, i + 1, end);
      if (close !== -1) {
        i = close + 1;
      } else {
        noMoreDoubleQuote = true;
        i++;
      }
    } else if (
      code === 0x27 &&
      !noMoreSingleQuote &&
      !(i > argStart && isAsciiLetter(selector.charCodeAt(i - 1)))
    ) {
      const close = findClosingQuote(selector, 0x27, i + 1, end);
      if (close !== -1) {
        i = close + 1;
      } else {
        noMoreSingleQuote = true;
        i++;
      }
    } else {
      i++;
    }
  }

  if (depth !== 0) {
    throw new Error('Unclosed parenthesis in P-selector');
  }
  return i;
};

/**
 * @internal
 */
export function parsePSelectors(
  selector: string,
): [
  selector: ComplexPSelectorList,
  isPureCSS: boolean,
  hasPseudoClasses: boolean,
  hasAria: boolean,
] {
  const end = selector.length;
  let i = skipWhitespaceAndComments(selector, 0, end);
  if (i >= end) {
    return [[], true, false, false];
  }

  let isPureCSS = true;
  let hasAria = false;
  let hasPseudoClasses = false;

  let compoundSelector: CompoundPSelector = [];
  let complexSelector: ComplexPSelector = [compoundSelector];
  const selectors: ComplexPSelectorList = [complexSelector];

  let cssParts = '';
  let sliceStart = -1;
  let sliceEnd = -1;

  const appendRaw = (start: number, stop: number): void => {
    if (sliceStart === -1) {
      sliceStart = start;
      sliceEnd = stop;
    } else if (sliceEnd === start) {
      sliceEnd = stop;
    } else {
      cssParts += selector.slice(sliceStart, sliceEnd);
      sliceStart = start;
      sliceEnd = stop;
    }
  };

  const appendChar = (char: string): void => {
    if (sliceStart !== -1) {
      cssParts += selector.slice(sliceStart, sliceEnd);
      sliceStart = -1;
      sliceEnd = -1;
    }
    cssParts += char;
  };

  const flushCSS = (): void => {
    if (sliceStart !== -1) {
      cssParts = cssParts
        ? cssParts + selector.slice(sliceStart, sliceEnd)
        : selector.slice(sliceStart, sliceEnd);
      sliceStart = -1;
      sliceEnd = -1;
    }
    if (cssParts.length > 0) {
      compoundSelector.push(cssParts);
      cssParts = '';
    }
  };

  while (i < end) {
    const code = selector.charCodeAt(i);

    // CSS comment: discarded without producing whitespace.
    if (code === 0x2f && i + 1 < end && selector.charCodeAt(i + 1) === 0x2a) {
      i = skipComment(selector, i, end);
      continue;
    }

    // CSS whitespace: collapses into a single ' ' unless adjacent to EOF, ',',
    // or a combinator.
    if (isWhitespace(code)) {
      i = skipWhitespaceAndComments(selector, i + 1, end);
      if (
        i < end &&
        selector.charCodeAt(i) !== 0x2c &&
        !isCombinatorStart(selector, i, end)
      ) {
        appendChar(' ');
      }
      continue;
    }

    // Comma: starts a new ComplexPSelector branch.
    if (code === 0x2c) {
      flushCSS();
      compoundSelector = [];
      complexSelector = [compoundSelector];
      selectors.push(complexSelector);
      i = skipWhitespaceAndComments(selector, i + 1, end);
      continue;
    }

    // Child or deep combinators: '>', '>>>', '>>>>'.
    if (code === 0x3e) {
      if (
        i + 2 < end &&
        selector.charCodeAt(i + 1) === 0x3e &&
        selector.charCodeAt(i + 2) === 0x3e
      ) {
        isPureCSS = false;
        flushCSS();
        compoundSelector = [];
        if (i + 3 < end && selector.charCodeAt(i + 3) === 0x3e) {
          complexSelector.push(PCombinator.Child);
          i = skipWhitespaceAndComments(selector, i + 4, end);
        } else {
          complexSelector.push(PCombinator.Descendent);
          i = skipWhitespaceAndComments(selector, i + 3, end);
        }
        complexSelector.push(compoundSelector);
      } else {
        appendRaw(i, i + 1);
        i = skipWhitespaceAndComments(selector, i + 1, end);
      }
      continue;
    }

    // Sibling combinators: '+', '~'.
    if (code === 0x2b || code === 0x7e) {
      appendRaw(i, i + 1);
      i = skipWhitespaceAndComments(selector, i + 1, end);
      continue;
    }

    // Column combinator '||' or namespace prefix '|'.
    if (code === 0x7c) {
      if (i + 1 < end && selector.charCodeAt(i + 1) === 0x7c) {
        appendRaw(i, i + 2);
        i = skipWhitespaceAndComments(selector, i + 2, end);
        continue;
      }
      if (
        i + 1 >= end ||
        (selector.charCodeAt(i + 1) !== 0x2a &&
          !isIdentChar(selector.charCodeAt(i + 1)) &&
          selector.charCodeAt(i + 1) !== 0x5c)
      ) {
        throw new Error(`Unexpected '|' at index ${i}`);
      }
      appendRaw(i, i + 1);
      i++;
      continue;
    }

    // Attribute selector '[...]'.
    if (code === 0x5b) {
      const next = scanAttribute(selector, i, end);
      appendRaw(i, next);
      i = next;
      continue;
    }

    // Pseudo-element '::...' or pseudo-class ':...'.
    if (code === 0x3a) {
      if (i + 1 < end && selector.charCodeAt(i + 1) === 0x3a) {
        const nameStart = i + 2;
        const nameEnd = scanIdent(selector, nameStart, end);
        if (nameEnd === nameStart) {
          throw new Error(`Unexpected '::' at index ${i}`);
        }
        const name = selector.slice(nameStart, nameEnd);
        if (name.startsWith('-p-')) {
          isPureCSS = false;
          flushCSS();
          const pName = name.slice(3);
          if (pName === 'aria') {
            hasAria = true;
          }
          let rawArg = '';
          if (nameEnd < end && selector.charCodeAt(nameEnd) === 0x28) {
            const parensEnd = scanPParens(selector, nameEnd, end);
            rawArg = selector.slice(nameEnd + 1, parensEnd - 1);
            i = parensEnd;
          } else {
            i = nameEnd;
          }
          compoundSelector.push({
            name: pName,
            value: unquote(rawArg),
          });
        } else {
          let tokenEnd = nameEnd;
          if (tokenEnd < end && selector.charCodeAt(tokenEnd) === 0x28) {
            tokenEnd = scanCssParens(selector, tokenEnd, end);
          }
          appendRaw(i, tokenEnd);
          i = tokenEnd;
        }
      } else {
        const nameStart = i + 1;
        const nameEnd = scanIdent(selector, nameStart, end);
        if (nameEnd === nameStart) {
          throw new Error(`Unexpected ':' at index ${i}`);
        }
        hasPseudoClasses = true;
        let tokenEnd = nameEnd;
        if (tokenEnd < end && selector.charCodeAt(tokenEnd) === 0x28) {
          tokenEnd = scanCssParens(selector, tokenEnd, end);
        }
        appendRaw(i, tokenEnd);
        i = tokenEnd;
      }
      continue;
    }

    // ID '#' or class '.' selector.
    if (code === 0x23 || code === 0x2e) {
      const nameStart = i + 1;
      const nameEnd = scanIdent(selector, nameStart, end);
      if (nameEnd === nameStart) {
        throw new Error(`Unexpected '${selector[i]}' at index ${i}`);
      }
      appendRaw(i, nameEnd);
      i = nameEnd;
      continue;
    }

    // Nesting '&' or universal '*' selector.
    if (code === 0x26 || code === 0x2a) {
      appendRaw(i, i + 1);
      i++;
      continue;
    }

    // Type selector (ident or escape).
    if (isIdentChar(code) || code === 0x5c) {
      const next = scanIdent(selector, i, end);
      appendRaw(i, next);
      i = next;
      continue;
    }

    throw new Error(`Unexpected character '${selector[i]}' at index ${i}`);
  }

  flushCSS();
  return [selectors, isPureCSS, hasPseudoClasses, hasAria];
}
