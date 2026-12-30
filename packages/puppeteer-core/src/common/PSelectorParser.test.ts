/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';

import type {
  CompoundPSelector,
  PCombinator,
} from '../injected/PQuerySelector.js';

import {parsePSelectors} from './PSelectorParser.js';

type ExpectedPSelectorList = Array<Array<CompoundPSelector | `${PCombinator}`>>;

function expectPureCss(
  input: string,
  expected = input,
  hasPseudoClasses = false,
): void {
  expect(parsePSelectors(input)).toEqual([
    [[[expected]]],
    true,
    hasPseudoClasses,
    false,
  ]);
}

function expectParsed(
  input: string,
  expected: ExpectedPSelectorList,
  {
    isPureCSS = false,
    hasPseudoClasses = false,
    hasAria = false,
  }: {
    isPureCSS?: boolean;
    hasPseudoClasses?: boolean;
    hasAria?: boolean;
  } = {},
): void {
  expect(parsePSelectors(input)).toEqual([
    expected,
    isPureCSS,
    hasPseudoClasses,
    hasAria,
  ]);
}

function expectPValue(
  input: string,
  name: string,
  value: string,
  hasAria = name === 'aria',
): void {
  expectParsed(input, [[[{name, value}]]], {hasAria});
}

describe('PSelectorParser', () => {
  describe('parsePSelectors', () => {
    describe('empty and whitespace selectors', () => {
      it('returns empty list for empty and whitespace-only strings', () => {
        for (const input of ['', '   ', '\t\n\r ']) {
          expectParsed(input, [], {isPureCSS: true});
        }
      });

      it('trims leading and trailing whitespace around selectors', () => {
        expectPureCss('  div  ', 'div');
        expectPureCss('\n\t div > span \t\n', 'div>span');
      });
    });

    describe('pure CSS selectors', () => {
      it('parses standard CSS selectors and normalizes combinator whitespace', () => {
        const cases: Array<[input: string, expected?: string]> = [
          ['div'],
          ['*'],
          ['#my-id'],
          ['.foo.bar'],
          ['custom-element#id.a.b'],
          ['svg|rect'],
          ['div span'],
          ['div    span', 'div span'],
          ['div > span', 'div>span'],
          ['a > b + c ~ d e', 'a>b+c~d e'],
          ['[disabled]'],
          ['input[type="text"]'],
          ['[title*="hello" i]'],
        ];
        for (const [input, expected] of cases) {
          expectPureCss(input, expected);
        }
      });

      it('does not treat P-selector syntax inside attribute values as custom syntax', () => {
        const cases = [
          '[data-x=">>>"]',
          '[data-x=">>>>"]',
          '[data-x="::-p-text(foo)"]',
          '[data-x="::-p-aria(Submit)"]',
          '[data-x="a, b"]',
          '[data-x=":hover"]',
          '[data-x="a \\"quoted\\" b"]',
        ];
        for (const input of cases) {
          expectPureCss(input);
        }
      });

      it('treats standard and non-p vendor pseudo-elements as pure CSS', () => {
        const cases = [
          'div::before',
          '::part(button)',
          '::slotted(div > span)',
          '::-webkit-scrollbar',
          '::-pfoo(bar)',
          '::-p',
        ];
        for (const input of cases) {
          expectPureCss(input);
        }
      });

      it('parses escaped characters and non-ASCII identifiers as pure CSS', () => {
        const cases = [
          '.hover\\:bg-red-500',
          '.w-1\\/2',
          '#a\\.b\\>c',
          '.a\\>\\>\\>b',
          '.日本語#über',
          '.\\31 23',
          '.🚀#🎉',
          '.\\🚀',
          '[data-x="\\🚀"]',
        ];
        for (const input of cases) {
          expectPureCss(input);
        }
        expectPureCss(
          '::part(foo)::before:hover',
          '::part(foo)::before:hover',
          true,
        );
      });

      it('parses column combinator || and relative selectors', () => {
        const cases: Array<[input: string, expected: string]> = [
          ['col.selected || td', 'col.selected||td'],
          ['> div', '>div'],
          ['+ span', '+span'],
          ['~ p', '~p'],
        ];
        for (const [input, expected] of cases) {
          expectPureCss(input, expected);
        }
      });

      it('discards CSS comments without treating comment content as syntax', () => {
        expectParsed('/* only comment */', [], {isPureCSS: true});
        expectPureCss('div/*comment*/.foo', 'div.foo');
        expectPureCss('div /* comment */ .foo', 'div .foo');
        expectPureCss('div /* >>> ::-p-aria(x) :hover , */ > span', 'div>span');
      });
    });

    describe('nesting selectors', () => {
      it('parses pure CSS nesting selectors', () => {
        expectPureCss('& > div', '&>div');
        expectPureCss('&');
        expectPureCss('&.active');
        expectPureCss('div & span');
      });

      it('parses nested selectors with p-selector syntax', () => {
        expectParsed('& > div >>> button', [[['&>div'], '>>>', ['button']]]);
      });

      it('parses nested selectors with pseudo classes and p-selector syntax', () => {
        expectParsed(
          '& > div:focus >>>> button:focus',
          [[['&>div:focus'], '>>>>', ['button:focus']]],
          {hasPseudoClasses: true},
        );
      });
    });

    describe('pseudo-classes', () => {
      it('parses simple and functional pseudo-classes without splitting on inner commas', () => {
        const cases = [
          'div:focus',
          ':is(div, span)',
          'div:not(.a, .b)',
          'li:nth-child(2n+1 of .item)',
          'div:has(> span:not(.hidden))',
        ];
        for (const input of cases) {
          expectPureCss(input, input, true);
        }
      });

      it('does not expand P-selector tokens inside functional pseudo-class arguments', () => {
        expectPureCss(':is(a >>> b)', ':is(a >>> b)', true);
        expectPureCss(':not(::-p-aria(foo))', ':not(::-p-aria(foo))', true);
      });
    });

    describe('deep combinators (>>> and >>>>)', () => {
      it('parses descendant deep combinator >>> with and without spaces', () => {
        for (const input of [
          'div >>> span',
          'div>>>span',
          'div \t\n >>> \t\n span',
        ]) {
          expectParsed(input, [[['div'], '>>>', ['span']]]);
        }
      });

      it('parses child deep combinator >>>> with and without spaces', () => {
        for (const input of ['div >>>> span', 'div>>>>span']) {
          expectParsed(input, [[['div'], '>>>>', ['span']]]);
        }
      });

      it('parses chained and mixed deep combinators', () => {
        expectParsed('a >>> b >>> c', [[['a'], '>>>', ['b'], '>>>', ['c']]]);
        expectParsed('a >>>> b >>>> c', [
          [['a'], '>>>>', ['b'], '>>>>', ['c']],
        ]);
        expectParsed('a >>> b >>>> c >>> d', [
          [['a'], '>>>', ['b'], '>>>>', ['c'], '>>>', ['d']],
        ]);
      });

      it('combines deep combinators with standard CSS combinators', () => {
        expectParsed('div > .a >>> span + p', [
          [['div>.a'], '>>>', ['span+p']],
        ]);
        expectParsed('div span >>>> p ~ a', [[['div span'], '>>>>', ['p~a']]]);
      });

      // Characterization tests: these pin legacy parsel-js tokenization
      // quirks rather than intended behavior. Future parser changes may reject
      // or parse these invalid sequences differently.
      it('handles leading, trailing, standalone, and consecutive deep combinators', () => {
        expectParsed('>>> div', [[[], '>>>', ['div']]]);
        expectParsed('>>>> div', [[[], '>>>>', ['div']]]);
        expectParsed('div >>>', [[['div'], '>>>', []]]);
        expectParsed('>>>', [[[], '>>>', []]]);
        expectParsed('div >>> >>>> span', [
          [['div'], '>>>', [], '>>>>', ['span']],
        ]);
      });

      it('handles angle-bracket counts outside 3 and 4', () => {
        // Two `>` characters are parsed as two standard child combinators.
        expectPureCss('div >> span', 'div>>span');
        // Five `>` characters match `>>>>` followed by a standard `>` combinator.
        expectParsed('div >>>>> span', [[['div'], '>>>>', ['>span']]]);
        // Seven `>` characters match `>>>>` followed by `>>>`.
        expectParsed('div >>>>>>> span', [
          [['div'], '>>>>', [], '>>>', ['span']],
        ]);
      });
    });

    describe('P-pseudo-elements (::-p-*)', () => {
      it('parses built-in and custom P-pseudo-elements', () => {
        const cases: Array<[input: string, name: string, value: string]> = [
          ['::-p-text(hello)', 'text', 'hello'],
          [
            '::-p-text-normalized(hello world)',
            'text-normalized',
            'hello world',
          ],
          ['::-p-xpath(//div[@id="a"])', 'xpath', '//div[@id="a"]'],
          ['::-p-aria(Submit)', 'aria', 'Submit'],
          [
            '::-p-aria([name="Submit"][role="button"])',
            'aria',
            '[name="Submit"][role="button"]',
          ],
          ['::-p-custom_1(arg)', 'custom_1', 'arg'],
        ];
        for (const [input, name, value] of cases) {
          expectPValue(input, name, value);
        }
      });

      it('handles empty or omitted arguments on P-pseudo-elements', () => {
        expectPValue('::-p-text()', 'text', '');
        expectPValue('::-p-text', 'text', '');
        expectPValue('::-p-aria()', 'aria', '');
        expectPValue('::-p-aria', 'aria', '');
      });

      it('parses P-pseudo-elements interleaved with CSS selectors and combinators', () => {
        const textHello = {name: 'text', value: 'hello'};
        const cases: Array<[input: string, expected: ExpectedPSelectorList]> = [
          ['div::-p-text(hello)', [[['div', textHello]]]],
          ['::-p-text(hello).active', [[[textHello, '.active']]]],
          ['div.a::-p-text(hello).b', [[['div.a', textHello, '.b']]]],
          ['div ::-p-text(hello)', [[['div ', textHello]]]],
          ['::-p-text(hello) span', [[[textHello, ' span']]]],
          ['div > ::-p-text(hello) > span', [[['div>', textHello, '>span']]]],
          ['div::before::-p-text(hello)', [[['div::before', textHello]]]],
        ];
        for (const [input, expected] of cases) {
          expectParsed(input, expected);
        }
      });

      it('parses multiple P-pseudo-elements in one compound selector and across deep combinators', () => {
        expectParsed(
          '::-p-text(a)::-p-aria(b)',
          [
            [
              [
                {name: 'text', value: 'a'},
                {name: 'aria', value: 'b'},
              ],
            ],
          ],
          {hasAria: true},
        );
        expectParsed(
          'div:hover >>> ::-p-text(hi) >>>> ::-p-aria(ok):focus',
          [
            [
              ['div:hover'],
              '>>>',
              [{name: 'text', value: 'hi'}],
              '>>>>',
              [{name: 'aria', value: 'ok'}, ':focus'],
            ],
          ],
          {hasPseudoClasses: true, hasAria: true},
        );
      });
    });

    describe('argument unquoting and escaping', () => {
      it('unquotes matching single and double quotes', () => {
        const cases: Array<[input: string, value: string]> = [
          ['::-p-text("hello world")', 'hello world'],
          ["::-p-text('hello world')", 'hello world'],
          ['::-p-text("")', ''],
          ["::-p-text('')", ''],
        ];
        for (const [input, value] of cases) {
          expectPValue(input, 'text', value);
        }
      });

      it('preserves single-character, mismatched, and whitespace-padded quotes', () => {
        const cases: Array<[input: string, value: string]> = [
          ['::-p-text(a)', 'a'],
          ['::-p-text(")', '"'],
          ["::-p-text(')", "'"],
          ['::-p-text("hello\')', '"hello\''],
          ['::-p-text(\'hello")', '\'hello"'],
          ['::-p-text( "hello" )', ' "hello" '],
        ];
        for (const [input, value] of cases) {
          expectPValue(input, 'text', value);
        }
      });

      it('unescapes escaped quotes, backslashes, and parentheses', () => {
        const cases: Array<[input: string, value: string]> = [
          ['::-p-text("say \\"hi\\"")', 'say "hi"'],
          ["::-p-text('it\\'s')", "it's"],
          ['::-p-text("a\\\\b")', 'a\\b'],
          ['::-p-text(foo\\(bar\\))', 'foo(bar)'],
          ['::-p-text(\\🚀)', '🚀'],
          ['::-p-text("a" and "b")', '"a" and "b"'],
          ['::-p-text("foo\\")', '"foo"'],
        ];
        for (const [input, value] of cases) {
          expectPValue(input, 'text', value);
        }
      });

      it('preserves opposite quotes, balanced parentheses, and unbalanced quoted parentheses', () => {
        const cases: Array<[input: string, name: string, value: string]> = [
          ['::-p-text("it\'s")', 'text', "it's"],
          ['::-p-text(\'say "hi"\')', 'text', 'say "hi"'],
          ['::-p-text(foo(bar))', 'text', 'foo(bar)'],
          [
            '::-p-xpath(//div[contains(text(), "foo")])',
            'xpath',
            '//div[contains(text(), "foo")]',
          ],
          ['::-p-text("(unbalanced")', 'text', '(unbalanced'],
          ['::-p-text("unbalanced)")', 'text', 'unbalanced)'],
        ];
        for (const [input, name, value] of cases) {
          expectPValue(input, name, value);
        }
      });

      it('does not interpret commas, combinators, pseudo-classes, or aria inside arguments', () => {
        const cases: Array<[input: string, name: string, value: string]> = [
          ['::-p-text(a, b)', 'text', 'a, b'],
          ['::-p-text(a >>> b)', 'text', 'a >>> b'],
          ['::-p-text(:hover)', 'text', ':hover'],
          ['::-p-text(::-p-aria(Submit))', 'text', '::-p-aria(Submit)'],
          ['::-p-xpath(//div/*)', 'xpath', '//div/*'],
        ];
        for (const [input, name, value] of cases) {
          expectPValue(input, name, value);
        }
      });

      it('handles unquoted apostrophes across selector lists', () => {
        expectParsed("::-p-text(Don't click), ::-p-text(It's fine)", [
          [[{name: 'text', value: "Don't click"}]],
          [[{name: 'text', value: "It's fine"}]],
        ]);
        expectParsed("::-p-text(café's), ::-p-text(it's)", [
          [[{name: 'text', value: "café's"}]],
          [[{name: 'text', value: "it's"}]],
        ]);
        expectParsed("::-p-text(90's), ::-p-text(80's)", [
          [[{name: 'text', value: "90's"}]],
          [[{name: 'text', value: "80's"}]],
        ]);
        expectParsed("::-p-text(🚀's), ::-p-text(🎉's)", [
          [[{name: 'text', value: "🚀's"}]],
          [[{name: 'text', value: "🎉's"}]],
        ]);
      });

      it('preserves line breaks inside P-pseudo-element arguments (#15982)', () => {
        for (const sep of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
          const text = `Order${sep}confirmed`;
          expectPValue(`::-p-text(${text})`, 'text', text);
          expectPValue(`::-p-text("${text}")`, 'text', text);
          expectPValue(`::-p-text('${text}')`, 'text', text);
          expectPValue(
            `::-p-xpath(//p${sep}[@id="a"])`,
            'xpath',
            `//p${sep}[@id="a"]`,
          );
          expectPValue(`::-p-aria(${text})`, 'aria', text);
          expectPValue(`::-p-custom(${text})`, 'custom', text);
        }
      });
    });

    describe('selector lists (commas)', () => {
      it('parses pure CSS selector lists', () => {
        expectParsed('div, span, p', [[['div']], [['span']], [['p']]], {
          isPureCSS: true,
        });
        expectParsed('div, span:hover', [[['div']], [['span:hover']]], {
          isPureCSS: true,
          hasPseudoClasses: true,
        });
      });

      it('parses mixed CSS and P-selector lists', () => {
        expectParsed('div, span >>> p', [[['div']], [['span'], '>>>', ['p']]]);
        expectParsed('div >>> span, p', [[['div'], '>>>', ['span']], [['p']]]);
        expectParsed(
          'a >>> b, c >>>> d, ::-p-text(e), ::-p-aria(f)',
          [
            [['a'], '>>>', ['b']],
            [['c'], '>>>>', ['d']],
            [[{name: 'text', value: 'e'}]],
            [[{name: 'aria', value: 'f'}]],
          ],
          {hasAria: true},
        );
      });

      // Characterization test: pins legacy parsel-js behavior for empty
      // comma-separated branches rather than intended behavior. Future parser
      // changes may reject these invalid sequences.
      it('handles leading, trailing, standalone, and consecutive commas', () => {
        expectParsed(', div', [[[]], [['div']]], {isPureCSS: true});
        expectParsed('div,', [[['div']], [[]]], {isPureCSS: true});
        expectParsed('div,, span', [[['div']], [[]], [['span']]], {
          isPureCSS: true,
        });
        expectParsed(',', [[[]], [[]]], {isPureCSS: true});
      });
    });

    describe('hasAria', () => {
      it('returns false if no aria query is present', () => {
        expect(parsePSelectors('div:focus')[3]).toBe(false);
      });

      it('returns true if an aria query is present', () => {
        expect(parsePSelectors('div:focus >>> ::-p-aria(Text)')[3]).toBe(true);
      });

      it('requires exact lowercase aria name', () => {
        expect(parsePSelectors('::-p-aria-custom(Text)')[3]).toBe(false);
        expect(parsePSelectors('::-p-ARIA(Text)')[3]).toBe(false);
      });

      it('detects aria in any branch of a selector list', () => {
        expect(parsePSelectors('div, span, ::-p-aria(Submit)')[3]).toBe(true);
      });
    });

    describe('malformed selectors', () => {
      it('throws on unexpected token sequences', () => {
        const cases = [
          'div$span',
          '@media',
          'div..class',
          'div##id',
          'div[unclosed',
          'div::',
          'div:',
        ];
        for (const input of cases) {
          expect(() => {
            return parsePSelectors(input);
          }).toThrow();
        }
      });

      it('throws on unclosed parentheses or unterminated attribute strings', () => {
        const cases = [
          '::-p-text(unclosed',
          ':is(div',
          ':is(div[unclosed)',
          'div[data-x="unclosed]',
          'div[data-x="line1\nline2"]',
          'div/*comment*/span',
          'div/*a*//*b*/span',
        ];
        for (const input of cases) {
          expect(() => {
            return parsePSelectors(input);
          }).toThrow();
        }
      });
    });
  });
});
