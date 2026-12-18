/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {afterEach, describe, it} from 'node:test';

import expect from 'expect';

import {ARIAQueryHandler} from './AriaQueryHandler.js';
import {CSSQueryHandler} from './CSSQueryHandler.js';
import {customQueryHandlers} from './CustomQueryHandler.js';
import {getQueryHandlerAndSelector} from './GetQueryHandler.js';
import {PierceQueryHandler} from './PierceQueryHandler.js';
import {PQueryHandler} from './PQueryHandler.js';
import {PollingOptions} from './QueryHandler.js';
import {TextQueryHandler} from './TextQueryHandler.js';
import {XPathQueryHandler} from './XPathQueryHandler.js';

describe('getQueryHandlerAndSelector', () => {
  afterEach(() => {
    customQueryHandlers.clear();
  });

  describe('handler resolution', () => {
    it('resolves built-in prefix handlers with / and = separators', () => {
      expect(getQueryHandlerAndSelector('aria/Submit')).toEqual({
        updatedSelector: 'Submit',
        polling: PollingOptions.RAF,
        QueryHandler: ARIAQueryHandler,
      });
      expect(getQueryHandlerAndSelector('aria=Submit')).toEqual({
        updatedSelector: 'Submit',
        polling: PollingOptions.RAF,
        QueryHandler: ARIAQueryHandler,
      });
      expect(getQueryHandlerAndSelector('pierce/div')).toEqual({
        updatedSelector: 'div',
        polling: PollingOptions.MUTATION,
        QueryHandler: PierceQueryHandler,
      });
      expect(getQueryHandlerAndSelector('pierce=div')).toEqual({
        updatedSelector: 'div',
        polling: PollingOptions.MUTATION,
        QueryHandler: PierceQueryHandler,
      });
      expect(getQueryHandlerAndSelector('xpath///div')).toEqual({
        updatedSelector: '//div',
        polling: PollingOptions.MUTATION,
        QueryHandler: XPathQueryHandler,
      });
      expect(getQueryHandlerAndSelector('xpath=//div')).toEqual({
        updatedSelector: '//div',
        polling: PollingOptions.MUTATION,
        QueryHandler: XPathQueryHandler,
      });
      expect(getQueryHandlerAndSelector('text/Hello')).toEqual({
        updatedSelector: 'Hello',
        polling: PollingOptions.MUTATION,
        QueryHandler: TextQueryHandler,
      });
      expect(getQueryHandlerAndSelector('text=Hello')).toEqual({
        updatedSelector: 'Hello',
        polling: PollingOptions.MUTATION,
        QueryHandler: TextQueryHandler,
      });
    });

    it('resolves custom query handlers with / and = separators', () => {
      customQueryHandlers.register('myCustom', {
        queryOne: () => {
          return null;
        },
      });
      const expectedHandler = customQueryHandlers.get('myCustom');
      expect(getQueryHandlerAndSelector('myCustom/foo')).toEqual({
        updatedSelector: 'foo',
        polling: PollingOptions.MUTATION,
        QueryHandler: expectedHandler,
      });
      expect(getQueryHandlerAndSelector('myCustom=bar')).toEqual({
        updatedSelector: 'bar',
        polling: PollingOptions.MUTATION,
        QueryHandler: expectedHandler,
      });
    });

    it('prefers custom query handlers over built-in handlers with the same prefix', () => {
      customQueryHandlers.register('text', {
        queryOne: () => {
          return null;
        },
      });
      const expectedHandler = customQueryHandlers.get('text');
      expect(getQueryHandlerAndSelector('text/Hello')).toEqual({
        updatedSelector: 'Hello',
        polling: PollingOptions.MUTATION,
        QueryHandler: expectedHandler,
      });
      expect(getQueryHandlerAndSelector('text=Hello')).toEqual({
        updatedSelector: 'Hello',
        polling: PollingOptions.MUTATION,
        QueryHandler: expectedHandler,
      });
    });

    it('falls back to CSSQueryHandler for unknown prefixes', () => {
      expect(getQueryHandlerAndSelector('unknown/foo')).toEqual({
        updatedSelector: 'unknown/foo',
        polling: PollingOptions.MUTATION,
        QueryHandler: CSSQueryHandler,
      });
    });

    it('preserves original selector for pure CSS and serializes P-selectors', () => {
      expect(getQueryHandlerAndSelector('div > span')).toEqual({
        updatedSelector: 'div > span',
        polling: PollingOptions.MUTATION,
        QueryHandler: CSSQueryHandler,
      });
      expect(getQueryHandlerAndSelector('div >>> span')).toEqual({
        updatedSelector: JSON.stringify([[['div'], '>>>', ['span']]]),
        polling: PollingOptions.MUTATION,
        QueryHandler: PQueryHandler,
      });
    });

    it('falls back to CSSQueryHandler when P-selector parsing throws', () => {
      expect(getQueryHandlerAndSelector('div$span')).toEqual({
        updatedSelector: 'div$span',
        polling: PollingOptions.MUTATION,
        QueryHandler: CSSQueryHandler,
      });
      expect(getQueryHandlerAndSelector('div[unclosed')).toEqual({
        updatedSelector: 'div[unclosed',
        polling: PollingOptions.MUTATION,
        QueryHandler: CSSQueryHandler,
      });
      expect(getQueryHandlerAndSelector('::-p-text(unclosed')).toEqual({
        updatedSelector: '::-p-text(unclosed',
        polling: PollingOptions.MUTATION,
        QueryHandler: CSSQueryHandler,
      });
    });

    it('preserves line breaks in P-selector arguments', () => {
      expect(getQueryHandlerAndSelector('::-p-text(Order\nconfirmed)')).toEqual(
        {
          updatedSelector: JSON.stringify([
            [[{name: 'text', value: 'Order\nconfirmed'}]],
          ]),
          polling: PollingOptions.MUTATION,
          QueryHandler: PQueryHandler,
        },
      );
    });
  });

  describe('polling', () => {
    it('uses mutation polling for a CSS selector', () => {
      expect(getQueryHandlerAndSelector('div > span').polling).toBe(
        PollingOptions.MUTATION,
      );
    });

    it('uses RAF polling for a CSS selector with a pseudo class', () => {
      expect(getQueryHandlerAndSelector('input:focus').polling).toBe(
        PollingOptions.RAF,
      );
    });

    it('uses mutation polling for a P selector', () => {
      expect(getQueryHandlerAndSelector('div >>> ::-p-text(a)').polling).toBe(
        PollingOptions.MUTATION,
      );
      expect(
        getQueryHandlerAndSelector('::-p-text-normalized(a)').polling,
      ).toBe(PollingOptions.MUTATION);
    });

    it('uses RAF polling for a P selector with a pseudo class', () => {
      expect(getQueryHandlerAndSelector('div:focus >>> span').polling).toBe(
        PollingOptions.RAF,
      );
      expect(
        getQueryHandlerAndSelector('input:focus ::-p-text(a)').polling,
      ).toBe(PollingOptions.RAF);
    });

    it('uses RAF polling for a P selector with an ARIA query', () => {
      expect(getQueryHandlerAndSelector('div >>> ::-p-aria(a)').polling).toBe(
        PollingOptions.RAF,
      );
    });
  });
});
