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

const enum CharCode {
  Tab = 0x09,
  LF = 0x0a,
  FF = 0x0c,
  CR = 0x0d,
  Space = 0x20,
  DoubleQuote = 0x22,
  Hash = 0x23,
  Ampersand = 0x26,
  SingleQuote = 0x27,
  LeftParen = 0x28,
  RightParen = 0x29,
  Asterisk = 0x2a,
  Plus = 0x2b,
  Comma = 0x2c,
  Hyphen = 0x2d,
  Dot = 0x2e,
  Slash = 0x2f,
  Digit0 = 0x30,
  Digit9 = 0x39,
  Colon = 0x3a,
  GreaterThan = 0x3e,
  UpperA = 0x41,
  UpperF = 0x46,
  UpperZ = 0x5a,
  LeftBracket = 0x5b,
  Backslash = 0x5c,
  RightBracket = 0x5d,
  Underscore = 0x5f,
  LowerA = 0x61,
  LowerF = 0x66,
  LowerZ = 0x7a,
  Pipe = 0x7c,
  Tilde = 0x7e,
  NonAsciiStart = 0x80,
  HighSurrogateStart = 0xd800,
  HighSurrogateEnd = 0xdbff,
  LowSurrogateStart = 0xdc00,
  LowSurrogateEnd = 0xdfff,
}

const ESCAPE_REGEXP = /\\[\s\S]/gu;

const isHighSurrogate = (code: number): boolean => {
  return (
    code >= CharCode.HighSurrogateStart && code <= CharCode.HighSurrogateEnd
  );
};

const isLowSurrogate = (code: number): boolean => {
  return code >= CharCode.LowSurrogateStart && code <= CharCode.LowSurrogateEnd;
};

const skipEscapedChar = (selector: string, i: number, end: number): number => {
  if (
    i + 2 < end &&
    isHighSurrogate(selector.charCodeAt(i + 1)) &&
    isLowSurrogate(selector.charCodeAt(i + 2))
  ) {
    return i + 3;
  }
  return i + 2;
};

const findClosingQuote = (
  selector: string,
  quote: number,
  i: number,
  end: number,
): number => {
  while (i < end) {
    const code = selector.charCodeAt(i);
    if (code === CharCode.Backslash) {
      i = skipEscapedChar(selector, i, end);
    } else if (code === quote) {
      return i;
    } else {
      i++;
    }
  }
  return -1;
};

const unquote = (text: string): string => {
  if (text.length <= 1) {
    return text;
  }
  const first = text.charCodeAt(0);
  if (
    (first === CharCode.DoubleQuote || first === CharCode.SingleQuote) &&
    findClosingQuote(text, first, 1, text.length) === text.length - 1
  ) {
    text = text.slice(1, -1);
  }
  if (!text.includes('\\')) {
    return text;
  }
  return text.replace(ESCAPE_REGEXP, match => {
    return match.slice(1);
  });
};

const isNewline = (code: number): boolean => {
  return code === CharCode.LF || code === CharCode.CR || code === CharCode.FF;
};

// CSS Syntax Level 3 whitespace: SPACE, TAB, LF, FF, CR.
const isWhitespace = (code: number): boolean => {
  return code === CharCode.Space || code === CharCode.Tab || isNewline(code);
};

const isHexDigit = (code: number): boolean => {
  return (
    (code >= CharCode.Digit0 && code <= CharCode.Digit9) ||
    (code >= CharCode.UpperA && code <= CharCode.UpperF) ||
    (code >= CharCode.LowerA && code <= CharCode.LowerF)
  );
};

const isApostrophePrefix = (code: number): boolean => {
  return (
    (code >= CharCode.UpperA && code <= CharCode.UpperZ) ||
    (code >= CharCode.LowerA && code <= CharCode.LowerZ) ||
    (code >= CharCode.Digit0 && code <= CharCode.Digit9) ||
    code >= CharCode.NonAsciiStart
  );
};

const isIdentChar = (code: number): boolean => {
  return (
    (code >= CharCode.LowerA && code <= CharCode.LowerZ) ||
    (code >= CharCode.UpperA && code <= CharCode.UpperZ) ||
    (code >= CharCode.Digit0 && code <= CharCode.Digit9) ||
    code === CharCode.Hyphen ||
    code === CharCode.Underscore ||
    code >= CharCode.NonAsciiStart
  );
};

const isCommentStart = (selector: string, i: number, end: number): boolean => {
  return (
    selector.charCodeAt(i) === CharCode.Slash &&
    i + 1 < end &&
    selector.charCodeAt(i + 1) === CharCode.Asterisk
  );
};

const isCombinatorStart = (
  selector: string,
  i: number,
  end: number,
): boolean => {
  const code = selector.charCodeAt(i);
  return (
    code === CharCode.GreaterThan ||
    code === CharCode.Plus ||
    code === CharCode.Tilde ||
    (code === CharCode.Pipe &&
      i + 1 < end &&
      selector.charCodeAt(i + 1) === CharCode.Pipe)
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
    } else if (isCommentStart(selector, i, end)) {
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
  if (isNewline(next)) {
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
      if (
        ws === CharCode.CR &&
        j + 1 < end &&
        selector.charCodeAt(j + 1) === CharCode.LF
      ) {
        j += 2;
      } else if (isWhitespace(ws)) {
        j++;
      }
    }
    return j;
  }
  return skipEscapedChar(selector, i, end);
};

const scanIdent = (selector: string, i: number, end: number): number => {
  while (i < end) {
    const code = selector.charCodeAt(i);
    if (isIdentChar(code)) {
      i++;
    } else if (code === CharCode.Backslash) {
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
    if (code === CharCode.Backslash) {
      if (i + 1 >= end) {
        throw new Error('Unterminated string in selector');
      }
      if (
        selector.charCodeAt(i + 1) === CharCode.CR &&
        i + 2 < end &&
        selector.charCodeAt(i + 2) === CharCode.LF
      ) {
        i += 3;
      } else {
        i = skipEscapedChar(selector, i, end);
      }
    } else if (code === quote) {
      return i + 1;
    } else if (isNewline(code)) {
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
    if (code === CharCode.RightBracket) {
      return i + 1;
    }
    if (code === CharCode.DoubleQuote || code === CharCode.SingleQuote) {
      i = scanCssString(selector, i, end);
    } else if (code === CharCode.Backslash) {
      i = scanEscape(selector, i, end);
    } else if (isCommentStart(selector, i, end)) {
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
    if (code === CharCode.LeftParen) {
      depth++;
      i++;
    } else if (code === CharCode.RightParen) {
      depth--;
      i++;
    } else if (code === CharCode.LeftBracket) {
      i = scanAttribute(selector, i, end);
    } else if (code === CharCode.DoubleQuote || code === CharCode.SingleQuote) {
      i = scanCssString(selector, i, end);
    } else if (code === CharCode.Backslash) {
      i = scanEscape(selector, i, end);
    } else if (isCommentStart(selector, i, end)) {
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

const scanPParens = (selector: string, i: number, end: number): number => {
  let depth = 1;
  let noMoreDoubleQuote = false;
  let noMoreSingleQuote = false;
  const argStart = i + 1;
  i = argStart;

  while (i < end && depth > 0) {
    const code = selector.charCodeAt(i);
    if (code === CharCode.Backslash) {
      if (i + 1 >= end) {
        throw new Error('Unexpected trailing backslash in P-selector');
      }
      i = skipEscapedChar(selector, i, end);
    } else if (code === CharCode.LeftParen) {
      depth++;
      i++;
    } else if (code === CharCode.RightParen) {
      depth--;
      i++;
    } else if (code === CharCode.DoubleQuote && !noMoreDoubleQuote) {
      const close = findClosingQuote(
        selector,
        CharCode.DoubleQuote,
        i + 1,
        end,
      );
      if (close !== -1) {
        i = close + 1;
      } else {
        noMoreDoubleQuote = true;
        i++;
      }
    } else if (
      code === CharCode.SingleQuote &&
      !noMoreSingleQuote &&
      !(i > argStart && isApostrophePrefix(selector.charCodeAt(i - 1)))
    ) {
      const close = findClosingQuote(
        selector,
        CharCode.SingleQuote,
        i + 1,
        end,
      );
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
    if (isCommentStart(selector, i, end)) {
      const commentStart = i;
      while (isCommentStart(selector, i, end)) {
        i = skipComment(selector, i, end);
      }
      if (
        commentStart > 0 &&
        i < end &&
        isIdentChar(selector.charCodeAt(commentStart - 1)) &&
        (isIdentChar(selector.charCodeAt(i)) ||
          selector.charCodeAt(i) === CharCode.Backslash)
      ) {
        throw new Error(`Unexpected token after comment at index ${i}`);
      }
      continue;
    }

    // CSS whitespace: collapses into a single ' ' unless adjacent to EOF, ',',
    // or a combinator.
    if (isWhitespace(code)) {
      i = skipWhitespaceAndComments(selector, i + 1, end);
      if (
        i < end &&
        selector.charCodeAt(i) !== CharCode.Comma &&
        !isCombinatorStart(selector, i, end)
      ) {
        appendChar(' ');
      }
      continue;
    }

    // Comma: starts a new ComplexPSelector branch.
    if (code === CharCode.Comma) {
      flushCSS();
      compoundSelector = [];
      complexSelector = [compoundSelector];
      selectors.push(complexSelector);
      i = skipWhitespaceAndComments(selector, i + 1, end);
      continue;
    }

    // Child or deep combinators: '>', '>>>', '>>>>'.
    if (code === CharCode.GreaterThan) {
      if (
        i + 2 < end &&
        selector.charCodeAt(i + 1) === CharCode.GreaterThan &&
        selector.charCodeAt(i + 2) === CharCode.GreaterThan
      ) {
        isPureCSS = false;
        flushCSS();
        compoundSelector = [];
        if (
          i + 3 < end &&
          selector.charCodeAt(i + 3) === CharCode.GreaterThan
        ) {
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
    if (code === CharCode.Plus || code === CharCode.Tilde) {
      appendRaw(i, i + 1);
      i = skipWhitespaceAndComments(selector, i + 1, end);
      continue;
    }

    // Column combinator '||' or namespace prefix '|'.
    if (code === CharCode.Pipe) {
      if (i + 1 < end && selector.charCodeAt(i + 1) === CharCode.Pipe) {
        appendRaw(i, i + 2);
        i = skipWhitespaceAndComments(selector, i + 2, end);
        continue;
      }
      if (
        i + 1 >= end ||
        (selector.charCodeAt(i + 1) !== CharCode.Asterisk &&
          !isIdentChar(selector.charCodeAt(i + 1)) &&
          selector.charCodeAt(i + 1) !== CharCode.Backslash)
      ) {
        throw new Error(`Unexpected '|' at index ${i}`);
      }
      appendRaw(i, i + 1);
      i++;
      continue;
    }

    // Attribute selector '[...]'.
    if (code === CharCode.LeftBracket) {
      const next = scanAttribute(selector, i, end);
      appendRaw(i, next);
      i = next;
      continue;
    }

    // Pseudo-element '::...' or pseudo-class ':...'.
    if (code === CharCode.Colon) {
      if (i + 1 < end && selector.charCodeAt(i + 1) === CharCode.Colon) {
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
          if (
            nameEnd < end &&
            selector.charCodeAt(nameEnd) === CharCode.LeftParen
          ) {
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
          if (
            tokenEnd < end &&
            selector.charCodeAt(tokenEnd) === CharCode.LeftParen
          ) {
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
        if (
          tokenEnd < end &&
          selector.charCodeAt(tokenEnd) === CharCode.LeftParen
        ) {
          tokenEnd = scanCssParens(selector, tokenEnd, end);
        }
        appendRaw(i, tokenEnd);
        i = tokenEnd;
      }
      continue;
    }

    // ID '#' or class '.' selector.
    if (code === CharCode.Hash || code === CharCode.Dot) {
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
    if (code === CharCode.Ampersand || code === CharCode.Asterisk) {
      appendRaw(i, i + 1);
      i++;
      continue;
    }

    // Type selector (ident or escape).
    if (isIdentChar(code) || code === CharCode.Backslash) {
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
