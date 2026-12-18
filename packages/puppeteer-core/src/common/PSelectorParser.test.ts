/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import expect from 'expect';

import {parsePSelectors} from './PSelectorParser.js';

describe('PSelectorParser', () => {
  describe('parsePSelectors', () => {
    describe('empty and whitespace selectors', () => {
      it('returns empty list for an empty string', () => {
        expect(parsePSelectors('')).toEqual([[], true, false, false]);
      });

      it('returns empty list for whitespace-only strings', () => {
        expect(parsePSelectors('   ')).toEqual([[], true, false, false]);
        expect(parsePSelectors('\t\n\r ')).toEqual([[], true, false, false]);
      });

      it('trims leading and trailing whitespace around selectors', () => {
        expect(parsePSelectors('  div  ')).toEqual([
          [[['div']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('\n\t div > span \t\n')).toEqual([
          [[['div>span']]],
          true,
          false,
          false,
        ]);
      });
    });

    describe('pure CSS selectors', () => {
      it('parses simple type, universal, id, and class selectors', () => {
        expect(parsePSelectors('div')).toEqual([
          [[['div']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('*')).toEqual([[[['*']]], true, false, false]);
        expect(parsePSelectors('#my-id')).toEqual([
          [[['#my-id']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('.foo.bar')).toEqual([
          [[['.foo.bar']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('custom-element#id.a.b')).toEqual([
          [[['custom-element#id.a.b']]],
          true,
          false,
          false,
        ]);
      });

      it('parses namespaced type and universal selectors', () => {
        expect(parsePSelectors('svg|rect')).toEqual([
          [[['svg|rect']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('*|div')).toEqual([
          [[['*|div']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('|div')).toEqual([
          [[['|div']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('svg|*')).toEqual([
          [[['svg|*']]],
          true,
          false,
          false,
        ]);
      });

      it('parses standard CSS combinators and normalizes whitespace', () => {
        expect(parsePSelectors('div span')).toEqual([
          [[['div span']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div    span')).toEqual([
          [[['div span']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div > span')).toEqual([
          [[['div>span']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div + span')).toEqual([
          [[['div+span']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div ~ span')).toEqual([
          [[['div~span']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('a > b + c ~ d e')).toEqual([
          [[['a>b+c~d e']]],
          true,
          false,
          false,
        ]);
      });

      it('parses attribute selectors with operators, flags, and namespaces', () => {
        expect(parsePSelectors('[disabled]')).toEqual([
          [[['[disabled]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('input[type="text"]')).toEqual([
          [[['input[type="text"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors("input[type='text']")).toEqual([
          [[["input[type='text']"]]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[data-val~="foo"]')).toEqual([
          [[['[data-val~="foo"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[lang|="en"]')).toEqual([
          [[['[lang|="en"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[href^="https"]')).toEqual([
          [[['[href^="https"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[href$=".pdf"]')).toEqual([
          [[['[href$=".pdf"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[title*="hello" i]')).toEqual([
          [[['[title*="hello" i]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[title="Hello" S]')).toEqual([
          [[['[title="Hello" S]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[xlink|href="#icon"]')).toEqual([
          [[['[xlink|href="#icon"]']]],
          true,
          false,
          false,
        ]);
      });

      it('does not treat P-selector syntax inside attribute values as custom syntax', () => {
        expect(parsePSelectors('[data-x=">>>"]')).toEqual([
          [[['[data-x=">>>"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[data-x=">>>>"]')).toEqual([
          [[['[data-x=">>>>"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[data-x="::-p-text(foo)"]')).toEqual([
          [[['[data-x="::-p-text(foo)"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[data-x="::-p-aria(Submit)"]')).toEqual([
          [[['[data-x="::-p-aria(Submit)"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[data-x="a, b"]')).toEqual([
          [[['[data-x="a, b"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[data-x=":hover"]')).toEqual([
          [[['[data-x=":hover"]']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('[data-x="a \\"quoted\\" b"]')).toEqual([
          [[['[data-x="a \\"quoted\\" b"]']]],
          true,
          false,
          false,
        ]);
      });

      it('treats standard and non-p vendor pseudo-elements as pure CSS', () => {
        expect(parsePSelectors('div::before')).toEqual([
          [[['div::before']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('::part(button)')).toEqual([
          [[['::part(button)']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('::slotted(div > span)')).toEqual([
          [[['::slotted(div > span)']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('::-webkit-scrollbar')).toEqual([
          [[['::-webkit-scrollbar']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('::-pfoo(bar)')).toEqual([
          [[['::-pfoo(bar)']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p')).toEqual([
          [[['::-p']]],
          true,
          false,
          false,
        ]);
      });

      it('parses escaped characters and non-ASCII identifiers as pure CSS', () => {
        expect(parsePSelectors('.hover\\:bg-red-500')).toEqual([
          [[['.hover\\:bg-red-500']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('.w-1\\/2')).toEqual([
          [[['.w-1\\/2']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('#a\\.b\\>c')).toEqual([
          [[['#a\\.b\\>c']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('.a\\>\\>\\>b')).toEqual([
          [[['.a\\>\\>\\>b']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('.日本語#über')).toEqual([
          [[['.日本語#über']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('.\\31 23')).toEqual([
          [[['.\\31 23']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('::part(foo)::before:hover')).toEqual([
          [[['::part(foo)::before:hover']]],
          true,
          true,
          false,
        ]);
      });

      it('parses column combinator || and relative selectors', () => {
        expect(parsePSelectors('col.selected || td')).toEqual([
          [[['col.selected||td']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('> div')).toEqual([
          [[['>div']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('+ span')).toEqual([
          [[['+span']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('~ p')).toEqual([
          [[['~p']]],
          true,
          false,
          false,
        ]);
      });

      it('discards CSS comments without treating comment content as syntax', () => {
        expect(parsePSelectors('/* only comment */')).toEqual([
          [],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div/*comment*/.foo')).toEqual([
          [[['div.foo']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div /* comment */ .foo')).toEqual([
          [[['div .foo']]],
          true,
          false,
          false,
        ]);
        expect(
          parsePSelectors('div /* >>> ::-p-aria(x) :hover , */ > span'),
        ).toEqual([[[['div>span']]], true, false, false]);
      });
    });

    describe('nesting selectors', () => {
      it('parses nested selectors', () => {
        const [updatedSelector, isPureCSS, hasPseudoClasses, hasAria] =
          parsePSelectors('& > div');
        expect(updatedSelector).toEqual([[['&>div']]]);
        expect(isPureCSS).toBe(true);
        expect(hasPseudoClasses).toBe(false);
        expect(hasAria).toBe(false);
      });

      it('parses standalone and compound nesting selectors', () => {
        expect(parsePSelectors('&')).toEqual([[[['&']]], true, false, false]);
        expect(parsePSelectors('&.active')).toEqual([
          [[['&.active']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div & span')).toEqual([
          [[['div & span']]],
          true,
          false,
          false,
        ]);
      });

      it('parses nested selectors with p-selector syntax', () => {
        const [updatedSelector, isPureCSS, hasPseudoClasses, hasAria] =
          parsePSelectors('& > div >>> button');
        expect(updatedSelector).toEqual([[['&>div'], '>>>', ['button']]]);
        expect(isPureCSS).toBe(false);
        expect(hasPseudoClasses).toBe(false);
        expect(hasAria).toBe(false);
      });

      it('parses nested selectors with pseudo classes and p-selector syntax', () => {
        const [updatedSelector, isPureCSS, hasPseudoClasses, hasAria] =
          parsePSelectors('& > div:focus >>>> button:focus');
        expect(updatedSelector).toEqual([
          [['&>div:focus'], '>>>>', ['button:focus']],
        ]);
        expect(isPureCSS).toBe(false);
        expect(hasPseudoClasses).toBe(true);
        expect(hasAria).toBe(false);
      });
    });

    describe('pseudo-classes', () => {
      it('parses selectors with simple pseudo-classes', () => {
        const [updatedSelector, isPureCSS, hasPseudoClasses, hasAria] =
          parsePSelectors('div:focus');
        expect(updatedSelector).toEqual([[['div:focus']]]);
        expect(isPureCSS).toBe(true);
        expect(hasPseudoClasses).toBe(true);
        expect(hasAria).toBe(false);
      });

      it('parses functional pseudo-classes without splitting on inner commas', () => {
        expect(parsePSelectors(':is(div, span)')).toEqual([
          [[[':is(div, span)']]],
          true,
          true,
          false,
        ]);
        expect(parsePSelectors('div:not(.a, .b)')).toEqual([
          [[['div:not(.a, .b)']]],
          true,
          true,
          false,
        ]);
        expect(parsePSelectors('li:nth-child(2n+1 of .item)')).toEqual([
          [[['li:nth-child(2n+1 of .item)']]],
          true,
          true,
          false,
        ]);
        expect(parsePSelectors('div:has(> span:not(.hidden))')).toEqual([
          [[['div:has(> span:not(.hidden))']]],
          true,
          true,
          false,
        ]);
      });

      it('does not expand P-selector tokens inside functional pseudo-class arguments', () => {
        expect(parsePSelectors(':is(a >>> b)')).toEqual([
          [[[':is(a >>> b)']]],
          true,
          true,
          false,
        ]);
        expect(parsePSelectors(':not(::-p-aria(foo))')).toEqual([
          [[[':not(::-p-aria(foo))']]],
          true,
          true,
          false,
        ]);
      });
    });

    describe('deep combinators (>>> and >>>>)', () => {
      it('parses descendant deep combinator >>> with and without spaces', () => {
        expect(parsePSelectors('div >>> span')).toEqual([
          [[['div'], '>>>', ['span']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div>>>span')).toEqual([
          [[['div'], '>>>', ['span']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div \t\n >>> \t\n span')).toEqual([
          [[['div'], '>>>', ['span']]],
          false,
          false,
          false,
        ]);
      });

      it('parses child deep combinator >>>> with and without spaces', () => {
        expect(parsePSelectors('div >>>> span')).toEqual([
          [[['div'], '>>>>', ['span']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div>>>>span')).toEqual([
          [[['div'], '>>>>', ['span']]],
          false,
          false,
          false,
        ]);
      });

      it('parses chained and mixed deep combinators', () => {
        expect(parsePSelectors('a >>> b >>> c')).toEqual([
          [[['a'], '>>>', ['b'], '>>>', ['c']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('a >>>> b >>>> c')).toEqual([
          [[['a'], '>>>>', ['b'], '>>>>', ['c']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('a >>> b >>>> c >>> d')).toEqual([
          [[['a'], '>>>', ['b'], '>>>>', ['c'], '>>>', ['d']]],
          false,
          false,
          false,
        ]);
      });

      it('combines deep combinators with standard CSS combinators', () => {
        expect(parsePSelectors('div > .a >>> span + p')).toEqual([
          [[['div>.a'], '>>>', ['span+p']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div span >>>> p ~ a')).toEqual([
          [[['div span'], '>>>>', ['p~a']]],
          false,
          false,
          false,
        ]);
      });

      it('handles leading, trailing, standalone, and consecutive deep combinators', () => {
        expect(parsePSelectors('>>> div')).toEqual([
          [[[], '>>>', ['div']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('>>>> div')).toEqual([
          [[[], '>>>>', ['div']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div >>>')).toEqual([
          [[['div'], '>>>', []]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('>>>')).toEqual([
          [[[], '>>>', []]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div >>> >>>> span')).toEqual([
          [[['div'], '>>>', [], '>>>>', ['span']]],
          false,
          false,
          false,
        ]);
      });

      it('handles angle-bracket counts outside 3 and 4', () => {
        // Two `>` characters are parsed as two standard child combinators.
        expect(parsePSelectors('div >> span')).toEqual([
          [[['div>>span']]],
          true,
          false,
          false,
        ]);
        // Five `>` characters match `>>>>` followed by a standard `>` combinator.
        expect(parsePSelectors('div >>>>> span')).toEqual([
          [[['div'], '>>>>', ['>span']]],
          false,
          false,
          false,
        ]);
        // Seven `>` characters match `>>>>` followed by `>>>`.
        expect(parsePSelectors('div >>>>>>> span')).toEqual([
          [[['div'], '>>>>', [], '>>>', ['span']]],
          false,
          false,
          false,
        ]);
      });
    });

    describe('P-pseudo-elements (::-p-*)', () => {
      it('parses built-in and custom P-pseudo-elements', () => {
        expect(parsePSelectors('::-p-text(hello)')).toEqual([
          [[[{name: 'text', value: 'hello'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text-normalized(hello world)')).toEqual([
          [[[{name: 'text-normalized', value: 'hello world'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-xpath(//div[@id="a"])')).toEqual([
          [[[{name: 'xpath', value: '//div[@id="a"]'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-aria(Submit)')).toEqual([
          [[[{name: 'aria', value: 'Submit'}]]],
          false,
          false,
          true,
        ]);
        expect(
          parsePSelectors('::-p-aria([name="Submit"][role="button"])'),
        ).toEqual([
          [[[{name: 'aria', value: '[name="Submit"][role="button"]'}]]],
          false,
          false,
          true,
        ]);
        expect(parsePSelectors('::-p-custom_1(arg)')).toEqual([
          [[[{name: 'custom_1', value: 'arg'}]]],
          false,
          false,
          false,
        ]);
      });

      it('handles empty or omitted arguments on P-pseudo-elements', () => {
        expect(parsePSelectors('::-p-text()')).toEqual([
          [[[{name: 'text', value: ''}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text')).toEqual([
          [[[{name: 'text', value: ''}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-aria()')).toEqual([
          [[[{name: 'aria', value: ''}]]],
          false,
          false,
          true,
        ]);
        expect(parsePSelectors('::-p-aria')).toEqual([
          [[[{name: 'aria', value: ''}]]],
          false,
          false,
          true,
        ]);
      });

      it('parses P-pseudo-elements interleaved with CSS selectors and combinators', () => {
        expect(parsePSelectors('div::-p-text(hello)')).toEqual([
          [[['div', {name: 'text', value: 'hello'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(hello).active')).toEqual([
          [[[{name: 'text', value: 'hello'}, '.active']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div.a::-p-text(hello).b')).toEqual([
          [[['div.a', {name: 'text', value: 'hello'}, '.b']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div ::-p-text(hello)')).toEqual([
          [[['div ', {name: 'text', value: 'hello'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(hello) span')).toEqual([
          [[[{name: 'text', value: 'hello'}, ' span']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div > ::-p-text(hello) > span')).toEqual([
          [[['div>', {name: 'text', value: 'hello'}, '>span']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div::before::-p-text(hello)')).toEqual([
          [[['div::before', {name: 'text', value: 'hello'}]]],
          false,
          false,
          false,
        ]);
      });

      it('parses multiple P-pseudo-elements in one compound selector and across deep combinators', () => {
        expect(parsePSelectors('::-p-text(a)::-p-aria(b)')).toEqual([
          [
            [
              [
                {name: 'text', value: 'a'},
                {name: 'aria', value: 'b'},
              ],
            ],
          ],
          false,
          false,
          true,
        ]);
        expect(
          parsePSelectors(
            'div:hover >>> ::-p-text(hi) >>>> ::-p-aria(ok):focus',
          ),
        ).toEqual([
          [
            [
              ['div:hover'],
              '>>>',
              [{name: 'text', value: 'hi'}],
              '>>>>',
              [{name: 'aria', value: 'ok'}, ':focus'],
            ],
          ],
          false,
          true,
          true,
        ]);
      });
    });

    describe('argument unquoting and escaping', () => {
      it('unquotes matching single and double quotes', () => {
        expect(parsePSelectors('::-p-text("hello world")')).toEqual([
          [[[{name: 'text', value: 'hello world'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors("::-p-text('hello world')")).toEqual([
          [[[{name: 'text', value: 'hello world'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text("")')).toEqual([
          [[[{name: 'text', value: ''}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors("::-p-text('')")).toEqual([
          [[[{name: 'text', value: ''}]]],
          false,
          false,
          false,
        ]);
      });

      it('preserves single-character, mismatched, and whitespace-padded quotes', () => {
        expect(parsePSelectors('::-p-text(a)')).toEqual([
          [[[{name: 'text', value: 'a'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(")')).toEqual([
          [[[{name: 'text', value: '"'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors("::-p-text(')")).toEqual([
          [[[{name: 'text', value: "'"}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text("hello\')')).toEqual([
          [[[{name: 'text', value: '"hello\''}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(\'hello")')).toEqual([
          [[[{name: 'text', value: '\'hello"'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text( "hello" )')).toEqual([
          [[[{name: 'text', value: ' "hello" '}]]],
          false,
          false,
          false,
        ]);
      });

      it('unescapes escaped quotes, backslashes, and parentheses', () => {
        expect(parsePSelectors('::-p-text("say \\"hi\\"")')).toEqual([
          [[[{name: 'text', value: 'say "hi"'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors("::-p-text('it\\'s')")).toEqual([
          [[[{name: 'text', value: "it's"}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text("a\\\\b")')).toEqual([
          [[[{name: 'text', value: 'a\\b'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(foo\\(bar\\))')).toEqual([
          [[[{name: 'text', value: 'foo(bar)'}]]],
          false,
          false,
          false,
        ]);
      });

      it('preserves opposite quotes, balanced parentheses, and unbalanced quoted parentheses', () => {
        expect(parsePSelectors('::-p-text("it\'s")')).toEqual([
          [[[{name: 'text', value: "it's"}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(\'say "hi"\')')).toEqual([
          [[[{name: 'text', value: 'say "hi"'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(foo(bar))')).toEqual([
          [[[{name: 'text', value: 'foo(bar)'}]]],
          false,
          false,
          false,
        ]);
        expect(
          parsePSelectors('::-p-xpath(//div[contains(text(), "foo")])'),
        ).toEqual([
          [[[{name: 'xpath', value: '//div[contains(text(), "foo")]'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text("(unbalanced")')).toEqual([
          [[[{name: 'text', value: '(unbalanced'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text("unbalanced)")')).toEqual([
          [[[{name: 'text', value: 'unbalanced)'}]]],
          false,
          false,
          false,
        ]);
      });

      it('does not interpret commas, combinators, pseudo-classes, or aria inside arguments', () => {
        expect(parsePSelectors('::-p-text(a, b)')).toEqual([
          [[[{name: 'text', value: 'a, b'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(a >>> b)')).toEqual([
          [[[{name: 'text', value: 'a >>> b'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(:hover)')).toEqual([
          [[[{name: 'text', value: ':hover'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-text(::-p-aria(Submit))')).toEqual([
          [[[{name: 'text', value: '::-p-aria(Submit)'}]]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('::-p-xpath(//div/*)')).toEqual([
          [[[{name: 'xpath', value: '//div/*'}]]],
          false,
          false,
          false,
        ]);
      });

      it('handles unquoted apostrophes across selector lists', () => {
        expect(
          parsePSelectors("::-p-text(Don't click), ::-p-text(It's fine)"),
        ).toEqual([
          [
            [[{name: 'text', value: "Don't click"}]],
            [[{name: 'text', value: "It's fine"}]],
          ],
          false,
          false,
          false,
        ]);
      });

      it('preserves line breaks inside P-pseudo-element arguments (#15982)', () => {
        for (const sep of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
          const text = `Order${sep}confirmed`;
          expect(parsePSelectors(`::-p-text(${text})`)).toEqual([
            [[[{name: 'text', value: text}]]],
            false,
            false,
            false,
          ]);
          expect(parsePSelectors(`::-p-text("${text}")`)).toEqual([
            [[[{name: 'text', value: text}]]],
            false,
            false,
            false,
          ]);
          expect(parsePSelectors(`::-p-text('${text}')`)).toEqual([
            [[[{name: 'text', value: text}]]],
            false,
            false,
            false,
          ]);
          expect(parsePSelectors(`::-p-xpath(//p${sep}[@id="a"])`)).toEqual([
            [[[{name: 'xpath', value: `//p${sep}[@id="a"]`}]]],
            false,
            false,
            false,
          ]);
          expect(parsePSelectors(`::-p-aria(${text})`)).toEqual([
            [[[{name: 'aria', value: text}]]],
            false,
            false,
            true,
          ]);
          expect(parsePSelectors(`::-p-custom(${text})`)).toEqual([
            [[[{name: 'custom', value: text}]]],
            false,
            false,
            false,
          ]);
        }
      });
    });

    describe('selector lists (commas)', () => {
      it('parses pure CSS selector lists', () => {
        expect(parsePSelectors('div, span, p')).toEqual([
          [[['div']], [['span']], [['p']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div, span:hover')).toEqual([
          [[['div']], [['span:hover']]],
          true,
          true,
          false,
        ]);
      });

      it('parses mixed CSS and P-selector lists', () => {
        expect(parsePSelectors('div, span >>> p')).toEqual([
          [[['div']], [['span'], '>>>', ['p']]],
          false,
          false,
          false,
        ]);
        expect(parsePSelectors('div >>> span, p')).toEqual([
          [[['div'], '>>>', ['span']], [['p']]],
          false,
          false,
          false,
        ]);
        expect(
          parsePSelectors('a >>> b, c >>>> d, ::-p-text(e), ::-p-aria(f)'),
        ).toEqual([
          [
            [['a'], '>>>', ['b']],
            [['c'], '>>>>', ['d']],
            [[{name: 'text', value: 'e'}]],
            [[{name: 'aria', value: 'f'}]],
          ],
          false,
          false,
          true,
        ]);
      });

      it('handles leading, trailing, standalone, and consecutive commas', () => {
        expect(parsePSelectors(', div')).toEqual([
          [[[]], [['div']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div,')).toEqual([
          [[['div']], [[]]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors('div,, span')).toEqual([
          [[['div']], [[]], [['span']]],
          true,
          false,
          false,
        ]);
        expect(parsePSelectors(',')).toEqual([
          [[[]], [[]]],
          true,
          false,
          false,
        ]);
      });
    });

    describe('hasAria', () => {
      it('returns false if no aria query is present', () => {
        const [, , , hasAria] = parsePSelectors('div:focus');
        expect(hasAria).toEqual(false);
      });

      it('returns true if an aria query is present', () => {
        const [, , , hasAria] = parsePSelectors(
          'div:focus >>> ::-p-aria(Text)',
        );
        expect(hasAria).toEqual(true);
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
        expect(() => {
          return parsePSelectors('div$span');
        }).toThrow();
        expect(() => {
          return parsePSelectors('@media');
        }).toThrow();
        expect(() => {
          return parsePSelectors('div..class');
        }).toThrow();
        expect(() => {
          return parsePSelectors('div##id');
        }).toThrow();
        expect(() => {
          return parsePSelectors('div[unclosed');
        }).toThrow();
        expect(() => {
          return parsePSelectors('div::');
        }).toThrow();
        expect(() => {
          return parsePSelectors('div:');
        }).toThrow();
      });

      it('throws on unclosed parentheses or unterminated attribute strings', () => {
        expect(() => {
          return parsePSelectors('::-p-text(unclosed');
        }).toThrow();
        expect(() => {
          return parsePSelectors(':is(div');
        }).toThrow();
        expect(() => {
          return parsePSelectors('div[data-x="unclosed]');
        }).toThrow();
        expect(() => {
          return parsePSelectors('div[data-x="line1\nline2"]');
        }).toThrow();
      });
    });
  });
});
