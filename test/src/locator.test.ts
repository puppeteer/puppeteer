/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import expect from 'expect';
import {ElementCoveredError, TimeoutError} from 'puppeteer-core';
import type {JSHandle} from 'puppeteer-core/internal/api/JSHandle.js';
import {
  Locator,
  LocatorEvent,
} from 'puppeteer-core/internal/api/locators/locators.js';
import type {Page} from 'puppeteer-core/internal/api/Page.js';
import sinon from 'sinon';

import {getTestState, setupTestBrowserHooks} from './mocha-utils.js';
import {html} from './utils.js';

describe('Locator', function () {
  setupTestBrowserHooks();

  it('should work with a frame', async () => {
    const {page} = await getTestState();

    await page.setViewport({width: 500, height: 500});
    await page.setContent(html`
      <button onclick="this.innerText = 'clicked';">test</button>
    `);
    let willClick = false;
    await page
      .mainFrame()
      .locator('button')
      .on(LocatorEvent.Action, () => {
        willClick = true;
      })
      .click();
    using button = await page.$('button');
    const text = await button?.evaluate(el => {
      return el.innerText;
    });
    expect(text).toBe('clicked');
    expect(willClick).toBe(true);
  });

  it('should work without preconditions', async () => {
    const {page} = await getTestState();

    await page.setViewport({width: 500, height: 500});
    await page.setContent(html`
      <button onclick="this.innerText = 'clicked';">test</button>
    `);
    let willClick = false;
    await page
      .locator('button')
      .setEnsureElementIsInTheViewport(false)
      .setTimeout(0)
      .setVisibility(null)
      .setWaitForEnabled(false)
      .setWaitForStableBoundingBox(false)
      .on(LocatorEvent.Action, () => {
        willClick = true;
      })
      .click();
    using button = await page.$('button');
    const text = await button?.evaluate(el => {
      return el.innerText;
    });
    expect(text).toBe('clicked');
    expect(willClick).toBe(true);
  });

  describe('Locator.click', function () {
    it('should work', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button onclick="this.innerText = 'clicked';">test</button>
      `);
      let willClick = false;
      await page
        .locator('button')
        .on(LocatorEvent.Action, () => {
          willClick = true;
        })
        .click();
      using button = await page.$('button');
      const text = await button?.evaluate(el => {
        return el.innerText;
      });
      expect(text).toBe('clicked');
      expect(willClick).toBe(true);
    });

    it('should work for multiple selectors', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button onclick="this.innerText = 'clicked';">test</button>
      `);
      let clicked = false;
      await page
        .locator('::-p-text(test), ::-p-xpath(/button)')
        .on(LocatorEvent.Action, () => {
          clicked = true;
        })
        .click();
      using button = await page.$('button');
      const text = await button?.evaluate(el => {
        return el.innerText;
      });
      expect(text).toBe('clicked');
      expect(clicked).toBe(true);
    });

    it('should work if the element is out of viewport', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button
          style="margin-top: 600px;"
          onclick="this.innerText = 'clicked';"
        >
          test
        </button>
      `);
      await page.locator('button').click();
      using button = await page.$('button');
      const text = await button?.evaluate(el => {
        return el.innerText;
      });
      expect(text).toBe('clicked');
    });

    it('should work with element handles', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button
          style="margin-top: 600px;"
          onclick="this.innerText = 'clicked';"
        >
          test
        </button>
      `);
      using button = await page.$('button');
      if (!button) {
        throw new Error('button not found');
      }
      await button.asLocator().click();
      const text = await button?.evaluate(el => {
        return el.innerText;
      });
      expect(text).toBe('clicked');
    });

    it('should work if the element becomes visible later', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button
          style="display: none;"
          onclick="this.innerText = 'clicked';"
          >test</button
        >
      `);
      using button = await page.$('button');
      const result = page
        .locator('button')
        .click()
        .catch(err => {
          return err;
        });
      expect(
        await button?.evaluate(el => {
          return el.innerText;
        }),
      ).toBe('test');
      await button?.evaluate(el => {
        el.style.display = 'block';
      });
      const maybeError = await result;
      if (maybeError instanceof Error) {
        throw maybeError;
      }
      expect(
        await button?.evaluate(el => {
          return el.innerText;
        }),
      ).toBe('clicked');
    });

    it('should work if the element becomes enabled later', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button
          disabled
          onclick="this.innerText = 'clicked';"
          >test</button
        >
      `);
      using button = await page.$('button');
      const result = page.locator('button').click();
      expect(
        await button?.evaluate(el => {
          return el.innerText;
        }),
      ).toBe('test');
      await button?.evaluate(el => {
        el.disabled = false;
      });
      await result;
      expect(
        await button?.evaluate(el => {
          return el.innerText;
        }),
      ).toBe('clicked');
    });

    it('should wait for a disabled fieldset to enable the element', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <fieldset disabled>
          <legend>
            <button onclick="this.innerText = 'clicked';">legend</button>
          </legend>
          <button onclick="this.innerText = 'clicked';">body</button>
        </fieldset>
      `);
      // A control in the first legend of a disabled fieldset stays enabled.
      await page.locator('legend button').click();
      await expect(
        page.locator('legend + button').setTimeout(500).click(),
      ).rejects.toEqual(new TimeoutError('Timed out after waiting 500ms'));
      await page.$eval('fieldset', el => {
        el.disabled = false;
      });
      await page.locator('legend + button').click();
      expect(
        await page.$$eval('button', buttons => {
          return buttons.map(button => {
            return button.innerText;
          });
        }),
      ).toEqual(['clicked', 'clicked']);
    });

    it('should work if multiple conditions are satisfied later', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button
          style="margin-top: 600px;"
          style="display: none;"
          disabled
          onclick="this.innerText = 'clicked';"
        >
          test
        </button>
      `);
      using button = await page.$('button');
      const result = page.locator('button').click();
      expect(
        await button?.evaluate(el => {
          return el.innerText;
        }),
      ).toBe('test');
      await button?.evaluate(el => {
        el.disabled = false;
        el.style.display = 'block';
      });
      await result;
      expect(
        await button?.evaluate(el => {
          return el.innerText;
        }),
      ).toBe('clicked');
    });

    it('should time out', async () => {
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        const {page} = await getTestState();

        page.setDefaultTimeout(5000);
        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button
            style="display: none;"
            onclick="this.innerText = 'clicked';"
          >
            test
          </button>
        `);
        const result = page.locator('button').click();
        clock.tick(5100);
        await expect(result).rejects.toEqual(
          new TimeoutError('Timed out after waiting 5000ms'),
        );
      } finally {
        clock.restore();
      }
    });

    it('should retry clicks on errors', async () => {
      const {page} = await getTestState();
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        page.setDefaultTimeout(5000);
        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button
            style="display: none;"
            onclick="this.innerText = 'clicked';"
          >
            test
          </button>
        `);
        const result = page.locator('button').click();
        clock.tick(5100);
        await expect(result).rejects.toEqual(
          new TimeoutError('Timed out after waiting 5000ms'),
        );
      } finally {
        clock.restore();
      }
    });

    it('can be aborted', async () => {
      const {page} = await getTestState();
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        page.setDefaultTimeout(5000);

        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button
            style="display: none;"
            onclick="this.innerText = 'clicked';"
          >
            test
          </button>
        `);
        const abortController = new AbortController();
        const result = page.locator('button').click({
          signal: abortController.signal,
        });
        clock.tick(2000);
        abortController.abort();
        await expect(result).rejects.toThrow(/aborted/);
      } finally {
        clock.restore();
      }
    });

    describe('when the element is covered', function () {
      // The locator emits an action event before every attempt, so the second
      // one means that a covered attempt failed and was retried.
      const waitForSecondAttempt = <T>(locator: Locator<T>) => {
        return new Promise<void>(resolve => {
          let attempts = 0;
          locator.on(LocatorEvent.Action, () => {
            attempts++;
            if (attempts === 2) {
              resolve();
            }
          });
        });
      };

      it('should include the error of the last attempt when timing out', async () => {
        const {page} = await getTestState();
        const clock = sinon.useFakeTimers({
          shouldClearNativeTimers: true,
          shouldAdvanceTime: true,
        });
        try {
          await page.setViewport({width: 500, height: 500});
          await page.setContent(html`
            <button onclick="this.innerText = 'clicked';">test</button>
            <div
              id="overlay"
              style="position: fixed; inset: 0;"
            ></div>
          `);
          const locator = page.locator('button').setTimeout(5000);
          const secondAttempt = waitForSecondAttempt(locator);
          const result = locator.click().catch(error_ => {
            return error_;
          });
          // The error of an attempt is recorded before the next attempt
          // starts, so the cause chain is complete from here on.
          await secondAttempt;
          clock.tick(5100);
          const error = await result;
          expect(error).toBeInstanceOf(TimeoutError);
          expect(error.message).toBe('Timed out after waiting 5000ms');
          expect(error.cause.message).toBe('Locator.click');
          expect(error.cause.cause).toBeInstanceOf(ElementCoveredError);
        } finally {
          clock.restore();
        }
      });

      it('should include the error of the last attempt when aborted', async () => {
        const {page} = await getTestState();

        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button onclick="this.innerText = 'clicked';">test</button>
          <div
            id="overlay"
            style="position: fixed; inset: 0;"
          ></div>
        `);
        const abortController = new AbortController();
        const locator = page.locator('button');
        const retried = waitForSecondAttempt(locator);
        const result = locator
          .click({signal: abortController.signal})
          .catch(error_ => {
            return error_;
          });
        await retried;
        abortController.abort();
        const error = await result;
        expect(error).toBe(abortController.signal.reason);
        expect(error.cause.message).toBe('Locator.click');
        expect(error.cause.cause).toBeInstanceOf(ElementCoveredError);
      });

      it('should retry the click until the element is no longer covered', async () => {
        const {page} = await getTestState();

        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button onclick="this.innerText = 'clicked';">test</button>
          <div
            id="overlay"
            style="position: fixed; inset: 0;"
          ></div>
        `);
        const locator = page.locator('button');
        const retried = waitForSecondAttempt(locator);
        const result = locator.click();
        await retried;
        await page.evaluate(() => {
          document.querySelector('#overlay')!.remove();
        });
        await result;
        expect(
          await page.evaluate(() => {
            return document.querySelector('button')!.innerText;
          }),
        ).toBe('clicked');
      });

      it('should keep the handle of ElementHandle.asLocator between attempts', async () => {
        const {page} = await getTestState();

        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button onclick="this.innerText = 'clicked';">test</button>
          <div
            id="overlay"
            style="position: fixed; inset: 0;"
          ></div>
        `);
        using button = (await page.$('button'))!;
        const locator = button.asLocator();
        const retried = waitForSecondAttempt(locator);
        const result = locator.click();
        await retried;
        await page.evaluate(() => {
          document.querySelector('#overlay')!.remove();
        });
        await result;
        expect(button.disposed).toBe(false);
        expect(
          await button.evaluate(el => {
            return el.innerText;
          }),
        ).toBe('clicked');
      });

      it('should include the error of the last attempt for ElementHandle.asLocator', async () => {
        const {page} = await getTestState();

        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button onclick="this.innerText = 'clicked';">test</button>
          <div
            id="overlay"
            style="position: fixed; inset: 0;"
          ></div>
        `);
        using button = (await page.$('button'))!;
        const abortController = new AbortController();
        const locator = button.asLocator();
        let attempts = 0;
        const thirdAttempt = new Promise<void>(resolve => {
          locator.on(LocatorEvent.Action, () => {
            if (++attempts === 3) {
              resolve();
            }
          });
        });
        const result = locator
          .click({signal: abortController.signal})
          .catch(error_ => {
            return error_;
          });
        await thirdAttempt;
        abortController.abort();
        const error = await result;
        expect(error).toBe(abortController.signal.reason);
        expect(error.cause.message).toBe('Locator.click');
        expect(error.cause.cause).toBeInstanceOf(ElementCoveredError);
        expect(button.disposed).toBe(false);
      });
    });

    it('should work with a OOPIF', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <iframe
          src="data:text/html,<button onclick=&quot;this.innerText = 'clicked';&quot;>test</button>"
        ></iframe>
      `);
      const frame = await page.waitForFrame(frame => {
        return frame.url().startsWith('data');
      });
      let willClick = false;
      await frame
        .locator('button')
        .on(LocatorEvent.Action, () => {
          willClick = true;
        })
        .click();
      using button = await frame.$('button');
      const text = await button?.evaluate(el => {
        return el.innerText;
      });
      expect(text).toBe('clicked');
      expect(willClick).toBe(true);
    });
  });

  describe('Locator.hover', function () {
    it('should work', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button onmouseenter="this.innerText = 'hovered';">test</button>
      `);
      let hovered = false;
      await page
        .locator('button')
        .on(LocatorEvent.Action, () => {
          hovered = true;
        })
        .hover();
      using button = await page.$('button');
      const text = await button?.evaluate(el => {
        return el.innerText;
      });
      expect(text).toBe('hovered');
      expect(hovered).toBe(true);
    });
  });

  describe('Locator.scroll', function () {
    it('should work', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <div style="height: 500px; width: 500px; overflow: scroll;">
          <div style="height: 1000px; width: 1000px;">test</div>
        </div>
      `);
      let scrolled = false;
      await page
        .locator('div')
        .on(LocatorEvent.Action, () => {
          scrolled = true;
        })
        .scroll({
          scrollTop: 500,
          scrollLeft: 500,
        });
      using scrollable = await page.$('div');
      const scroll = await scrollable?.evaluate(el => {
        return el.scrollTop + ' ' + el.scrollLeft;
      });
      expect(scroll).toBe('500 500');
      expect(scrolled).toBe(true);
    });
  });

  describe('Locator.fill', function () {
    it('should work for textarea', async () => {
      const {page} = await getTestState();

      await page.setContent(html` <textarea></textarea> `);
      let filled = false;
      await page
        .locator('textarea')
        .on(LocatorEvent.Action, () => {
          filled = true;
        })
        .fill('test');
      expect(
        await page.evaluate(() => {
          return document.querySelector('textarea')?.value === 'test';
        }),
      ).toBe(true);
      expect(filled).toBe(true);
    });

    it('should work for selects', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <select>
          <option value="value1">Option 1</option>
          <option value="value2">Option 2</option>
        </select>
      `);
      let filled = false;
      await page
        .locator('select')
        .on(LocatorEvent.Action, () => {
          filled = true;
        })
        .fill('value2');
      expect(
        await page.evaluate(() => {
          return document.querySelector('select')?.value === 'value2';
        }),
      ).toBe(true);
      expect(filled).toBe(true);
    });

    it('should work for inputs', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<input />`);
      await page.locator('input').fill('test');
      expect(
        await page.evaluate(() => {
          return document.querySelector('input')?.value === 'test';
        }),
      ).toBe(true);
    });

    it('should work if the input becomes enabled later', async () => {
      const {page} = await getTestState();

      await page.setContent(html` <input disabled /> `);
      using input = await page.$('input');
      const result = page.locator('input').fill('test');
      expect(
        await input?.evaluate(el => {
          return el.value;
        }),
      ).toBe('');
      await input?.evaluate(el => {
        el.disabled = false;
      });
      await result;
      expect(
        await input?.evaluate(el => {
          return el.value;
        }),
      ).toBe('test');
    });

    it('should work for contenteditable', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <div contenteditable="true"></div> `);
      await page.locator('div').fill('test');
      expect(
        await page.evaluate(() => {
          return document.querySelector('div')?.innerText === 'test';
        }),
      ).toBe(true);
    });

    it('should work for pre-filled inputs', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <input value="te" /> `);
      await page.locator('input').fill('test');
      expect(
        await page.evaluate(() => {
          return document.querySelector('input')?.value === 'test';
        }),
      ).toBe(true);
    });

    it('should work for pre-filled contenteditable', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <div contenteditable="true">te</div> `);
      await page.locator('div').fill('test');
      expect(
        await page.evaluate(() => {
          return document.querySelector('div')?.innerText;
        }),
      ).toBe('test');
    });

    it('should override pre-filled inputs', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <input value="wrong prefix" /> `);
      await page.locator('input').fill('test');
      expect(
        await page.evaluate(() => {
          return document.querySelector('input')?.value === 'test';
        }),
      ).toBe(true);
    });

    it('should work for non-text inputs', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <input type="color" /> `);
      await page.locator('input').fill('#333333');
      expect(
        await page.evaluate(() => {
          return document.querySelector('input')?.value === '#333333';
        }),
      ).toBe(true);
    });

    it('should work for large text', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <textarea></textarea> `);
      const largeText = 'a'.repeat(1000);
      await page.locator('textarea').fill(largeText);
      expect(
        await page.evaluate(() => {
          return document.querySelector('textarea')?.value.length === 1000;
        }),
      ).toBe(true);
    });

    it('should work for large text in contenteditable', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <div contenteditable="true"></div> `);
      const largeText = 'a'.repeat(1000);
      await page.locator('div').fill(largeText);
      expect(
        await page.evaluate(() => {
          return (
            (document.querySelector('div') as HTMLElement).innerText.length ===
            1000
          );
        }),
      ).toBe(true);
    });

    it('should work with a custom typing threshold', async () => {
      const {page} = await getTestState();
      await page.setContent(html` <input /> `);
      const text = 'abc';
      // threshold is 10, so it should type it.
      await page.locator('input').fill(text, {typingThreshold: 10});
      expect(
        await page.evaluate(() => {
          return (document.querySelector('input') as HTMLInputElement).value;
        }),
      ).toBe(text);

      await page.setContent(html` <input /> `);
      // threshold is 2, so it should fill it directly.
      await page.locator('input').fill(text, {typingThreshold: 2});
      expect(
        await page.evaluate(() => {
          return (document.querySelector('input') as HTMLInputElement).value;
        }),
      ).toBe(text);
    });

    describe('when the page tracks the value of the element', () => {
      // React defines `value` on the element to record it and ignores `input`
      // events that do not change the recorded value.
      async function trackValue(page: Page) {
        await page.$eval('input, textarea', el => {
          const element = el as HTMLInputElement | HTMLTextAreaElement;
          const {get, set} = Object.getOwnPropertyDescriptor(
            Object.getPrototypeOf(element),
            'value',
          )!;
          let recordedValue = element.value;
          Object.defineProperty(element, 'value', {
            configurable: true,
            get,
            set(value) {
              recordedValue = String(value);
              set!.call(this, value);
            },
          });
          element.dataset['state'] = element.value;
          element.addEventListener('input', () => {
            if (element.value !== recordedValue) {
              recordedValue = element.value;
              element.dataset['state'] = element.value;
            }
          });
        });
      }

      for (const {name, markup, value} of [
        {
          name: 'typed text',
          markup: '<textarea></textarea>',
          value: 'test',
        },
        {
          name: 'large text',
          markup: '<textarea></textarea>',
          value: 'a'.repeat(100),
        },
        {
          name: 'large text in an input',
          markup: '<input value="test" />',
          value: 'a'.repeat(100),
        },
        {
          name: 'non-text inputs',
          markup: '<input type="date" />',
          value: '2026-12-25',
        },
        {
          name: 'an empty value',
          markup: '<input value="test" />',
          value: '',
        },
      ]) {
        it(`should notify the page of ${name}`, async () => {
          const {page} = await getTestState();
          await page.setContent(html`${markup}`);
          await trackValue(page);
          await page.locator('input, textarea').fill(value);
          expect(
            await page.$eval('input, textarea', element => {
              return {
                value: (element as HTMLInputElement).value,
                state: (element as HTMLElement).dataset['state'],
              };
            }),
          ).toEqual({value, state: value});
        });
      }
    });

    it('should dispatch input and change when clearing an element', async () => {
      const {page} = await getTestState();
      for (const markup of [
        '<input value="test" />',
        '<textarea>test</textarea>',
        '<div contenteditable="true">test</div>',
      ]) {
        await page.setContent(html`${markup}`);
        using element = (await page.$('body > *'))!;
        await element.evaluate(el => {
          for (const type of ['input', 'change']) {
            el.addEventListener(type, () => {
              document.body.dataset['events'] =
                (document.body.dataset['events'] ?? '') + type + ' ';
            });
          }
        });
        await page.locator('body > *').fill('');
        expect(
          await element.evaluate(el => {
            return {
              value: (el as HTMLInputElement).value ?? el.textContent,
              events: document.body.dataset['events'],
            };
          }),
        ).toEqual({value: '', events: 'input change '});
      }
    });

    it('should work for checkboxes', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<input type="checkbox" />`);

      await page.locator('input').fill(true);
      expect(
        await page.evaluate(() => {
          return document.querySelector('input')?.checked === true;
        }),
      ).toBe(true);

      await page.locator('input').fill(false);
      expect(
        await page.evaluate(() => {
          return document.querySelector('input')?.checked === true;
        }),
      ).toBe(false);
    });

    it('should work for radio buttons', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<input type="radio" />`);

      await page.locator('input').fill(true);
      expect(
        await page.evaluate(() => {
          return document.querySelector('input')?.checked === true;
        }),
      ).toBe(true);
    });

    it('should work for custom ARIA checkboxes', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div
          role="checkbox"
          style="width: 100px; height: 100px;"
          onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') !== 'true')"
          aria-checked="false"
        ></div>`,
      );

      await page.locator('[role="checkbox"]').fill(true);
      expect(
        await page.evaluate(() => {
          return (
            document
              .querySelector('[role="checkbox"]')
              ?.getAttribute('aria-checked') === 'true'
          );
        }),
      ).toBe(true);

      await page.locator('[role="checkbox"]').fill(false);
      expect(
        await page.evaluate(() => {
          return (
            document
              .querySelector('[role="checkbox"]')
              ?.getAttribute('aria-checked') === 'false'
          );
        }),
      ).toBe(true);
    });

    it('should work for custom ARIA radio buttons', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div
          role="radio"
          style="width: 100px; height: 100px;"
          onclick="this.setAttribute('aria-checked', 'true')"
          aria-checked="false"
        ></div>`,
      );

      await page.locator('[role="radio"]').fill(true);
      expect(
        await page.evaluate(() => {
          return (
            document
              .querySelector('[role="radio"]')
              ?.getAttribute('aria-checked') === 'true'
          );
        }),
      ).toBe(true);
    });

    it('should work for custom ARIA switches', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div
          role="switch"
          style="width: 100px; height: 100px;"
          onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') !== 'true')"
          aria-checked="false"
        ></div>`,
      );

      await page.locator('[role="switch"]').fill(true);
      expect(
        await page.evaluate(() => {
          // Verify the ARIA attribute was updated by the fill command
          return (
            document
              .querySelector('[role="switch"]')
              ?.getAttribute('aria-checked') === 'true'
          );
        }),
      ).toBe(true);

      await page.locator('[role="switch"]').fill(false);
      expect(
        await page.evaluate(() => {
          return (
            document
              .querySelector('[role="switch"]')
              ?.getAttribute('aria-checked') === 'false'
          );
        }),
      ).toBe(true);
    });

    it('should work for custom ARIA mixed checkboxes', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div
          role="checkbox"
          style="width: 100px; height: 100px;"
          onclick="const next = {'mixed': 'true', 'true': 'false', 'false': 'true'}; this.setAttribute('aria-checked', next[this.getAttribute('aria-checked')])"
          aria-checked="mixed"
        ></div>`,
      );

      await page.locator('[role="checkbox"]').fill(true);
      expect(
        await page.evaluate(() => {
          return (
            document
              .querySelector('[role="checkbox"]')
              ?.getAttribute('aria-checked') === 'true'
          );
        }),
      ).toBe(true);

      await page.locator('[role="checkbox"]').fill(false);
      expect(
        await page.evaluate(() => {
          return (
            document
              .querySelector('[role="checkbox"]')
              ?.getAttribute('aria-checked') === 'false'
          );
        }),
      ).toBe(true);
    });
    for (const {type, value, newValue} of [
      {type: 'color', value: '#000000', newValue: '#ff0000'},
      {type: 'range', value: '25', newValue: '75'},
    ]) {
      it(`should fill readonly ${type} inputs`, async () => {
        const {page} = await getTestState();
        await page.setContent(
          html`<input
            type="${type}"
            readonly
            value="${value}"
          />`,
        );

        await page.locator('input').setTimeout(500).fill(newValue);
        expect(
          await page.$eval('input', el => {
            return el.value;
          }),
        ).toBe(newValue);
      });
    }

    for (const {
      markup,
      selector,
      value,
      newValue,
      typingThresholds = [100, 0],
    } of [
      {
        markup: '<input readonly value="fixed" />',
        selector: 'input',
        value: 'fixed',
        newValue: 'changed',
      },
      {
        markup: '<textarea readonly>fixed</textarea>',
        selector: 'textarea',
        value: 'fixed',
        newValue: 'changed',
      },
      {
        markup: '<input type="number" readonly value="7" />',
        selector: 'input',
        value: '7',
        newValue: '9',
      },
      {
        markup: '<input type="date" readonly value="2020-01-01" />',
        selector: 'input',
        value: '2020-01-01',
        newValue: '2021-02-03',
        typingThresholds: [100],
      },
    ]) {
      for (const typingThreshold of typingThresholds) {
        it(`should reject ${markup} with typing threshold ${typingThreshold}`, async () => {
          const {page} = await getTestState();
          await page.setContent(html`${markup}`);

          await expect(
            page.locator(selector).setTimeout(500).fill(newValue, {
              typingThreshold,
            }),
          ).rejects.toEqual(new TimeoutError('Timed out after waiting 500ms'));
          expect(
            await page.$eval(selector, el => {
              return (el as HTMLInputElement | HTMLTextAreaElement).value;
            }),
          ).toBe(value);
        });
      }
    }

    for (const {type, value, newValue, acceptedValue} of [
      {
        type: 'number',
        value: '7',
        newValue: 'abc',
        acceptedValue: '12',
      },
      {
        type: 'date',
        value: '2020-01-01',
        newValue: 'next tuesday',
        acceptedValue: '2021-02-03',
      },
      {
        type: 'time',
        value: '10:30',
        newValue: 'noon',
        acceptedValue: '12:30',
      },
    ]) {
      for (const typingThreshold of type === 'number' ? [100, 0] : [100]) {
        it(`should preserve ${type} inputs on rejected values with typing threshold ${typingThreshold}`, async () => {
          const {page} = await getTestState();
          await page.setContent(
            html`<input
              type="${type}"
              value="${value}"
            />`,
          );

          await expect(
            page.locator('input').setTimeout(500).fill(newValue, {
              typingThreshold,
            }),
          ).rejects.toEqual(new TimeoutError('Timed out after waiting 500ms'));
          expect(
            await page.$eval('input', el => {
              return el.value;
            }),
          ).toBe(value);

          await page.locator('input').fill(acceptedValue, {typingThreshold});
          expect(
            await page.$eval('input', el => {
              return el.value;
            }),
          ).toBe(acceptedValue);
        });
      }
    }

    it('should work if the input becomes writable later', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<input
          readonly
          value="fixed"
        />`,
      );
      using input = await page.$('input');
      const result = page.locator('input').fill('test');
      expect(
        await input?.evaluate(el => {
          return el.value;
        }),
      ).toBe('fixed');
      await input?.evaluate(el => {
        el.readOnly = false;
      });
      await result;
      expect(
        await input?.evaluate(el => {
          return el.value;
        }),
      ).toBe('test');
    });

    it('should preserve the selection if no option matches the value', async () => {
      const {page} = await getTestState();
      await page.setContent(html`
        <select>
          <option value="a">Option A</option>
          <option
            value="b"
            selected
            >Option B</option
          >
        </select>
      `);

      await expect(
        page.locator('select').setTimeout(500).fill('zzz'),
      ).rejects.toEqual(new TimeoutError('Timed out after waiting 500ms'));
      expect(
        await page.$eval('select', el => {
          return el.value;
        }),
      ).toBe('b');
    });
  });

  describe('Locator.race', () => {
    it('races multiple locators', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <button onclick="window.count++;">test</button>
      `);
      await page.evaluate(() => {
        // @ts-expect-error different context.
        window.count = 0;
      });
      await Locator.race([
        page.locator('button'),
        page.locator('button'),
      ]).click();
      const count = await page.evaluate(() => {
        // @ts-expect-error different context.
        return globalThis.count;
      });
      expect(count).toBe(1);
    });

    it('can be aborted', async () => {
      const {page} = await getTestState();
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        await page.setViewport({width: 500, height: 500});
        await page.setContent(html`
          <button
            style="display: none;"
            onclick="this.innerText = 'clicked';"
          >
            test
          </button>
        `);
        const abortController = new AbortController();
        const result = Locator.race([
          page.locator('button'),
          page.locator('button'),
        ])
          .setTimeout(5000)
          .click({
            signal: abortController.signal,
          });
        clock.tick(2000);
        abortController.abort();
        await expect(result).rejects.toThrow(/aborted/);
      } finally {
        clock.restore();
      }
    });

    it('should time out when all locators do not match', async () => {
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        const {page} = await getTestState();
        await page.setContent(html`<button>test</button>`);
        const result = Locator.race([
          page.locator('not-found'),
          page.locator('not-found'),
        ])
          .setTimeout(5000)
          .click();
        clock.tick(5100);
        await expect(result).rejects.toEqual(
          new TimeoutError('Timed out after waiting 5000ms'),
        );
      } finally {
        clock.restore();
      }
    });

    it('should use the timeout of the raced locators', async () => {
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        const {page} = await getTestState();
        page.setDefaultTimeout(5000);
        await page.setContent(html`<button>test</button>`);
        const result = Locator.race([
          page.locator('not-found'),
          page.locator('not-found'),
        ]).click();
        clock.tick(5100);
        await expect(result).rejects.toEqual(
          new TimeoutError('Timed out after waiting 5000ms'),
        );
      } finally {
        clock.restore();
      }
    });

    it('should use the longest timeout of the raced locators', async () => {
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        const {page} = await getTestState();
        await page.setContent(html`<button>test</button>`);
        const result = Locator.race([
          page.locator('not-found').setTimeout(1000),
          page.locator('not-found').setTimeout(3000),
        ]).click();
        clock.tick(3100);
        await expect(result).rejects.toEqual(
          new TimeoutError('Timed out after waiting 3000ms'),
        );
      } finally {
        clock.restore();
      }
    });

    it('should not time out when a raced locator has the timeout disabled', async () => {
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        const {page} = await getTestState();
        page.setDefaultTimeout(5000);
        await page.setContent(html`<div></div>`);
        const result = Locator.race([
          page.locator('button').setTimeout(0),
          page.locator('not-found'),
        ]).click();
        clock.tick(5100);
        await page.setContent(html`<button>test</button>`);
        await expect(result).resolves.toEqual(undefined);
      } finally {
        clock.restore();
      }
    });

    it('should not time out when one of the locators matches', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<button>test</button>`);
      const result = Locator.race([
        page.locator('not-found'),
        page.locator('button'),
      ]).click();
      await expect(result).resolves.toEqual(undefined);
    });
  });

  describe('Locator.prototype.map', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      await expect(
        page
          .locator('::-p-text(test)')
          .map(element => {
            return element.getAttribute('clickable');
          })
          .wait(),
      ).resolves.toEqual(null);
      await page.evaluate(() => {
        document.querySelector('div')?.setAttribute('clickable', 'true');
      });
      await expect(
        page
          .locator('::-p-text(test)')
          .map(element => {
            return element.getAttribute('clickable');
          })
          .wait(),
      ).resolves.toEqual('true');
    });
    it('should work with throws', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      const result = page
        .locator('::-p-text(test)')
        .map(element => {
          const clickable = element.getAttribute('clickable');
          if (!clickable) {
            throw new Error('Missing `clickable` as an attribute');
          }
          return clickable;
        })
        .wait();
      await page.evaluate(() => {
        document.querySelector('div')?.setAttribute('clickable', 'true');
      });
      await expect(result).resolves.toEqual('true');
    });
    it('should work with expect', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      const result = page
        .locator('::-p-text(test)')
        .filter(element => {
          return element.getAttribute('clickable') !== null;
        })
        .map(element => {
          return element.getAttribute('clickable');
        })
        .wait();
      await page.evaluate(() => {
        document.querySelector('div')?.setAttribute('clickable', 'true');
      });
      await expect(result).resolves.toEqual('true');
    });
    it('should work with arguments', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      using suffixHandle = await page.evaluateHandle(() => {
        return '-handle';
      });
      await expect(
        page
          .locator('::-p-text(test)')
          .map(
            (element, suffix, handleSuffix) => {
              return (element.textContent ?? '') + suffix + handleSuffix;
            },
            '-mapped',
            suffixHandle,
          )
          .wait(),
      ).resolves.toEqual('test-mapped-handle');
    });
  });

  describe('Locator.prototype.filter', () => {
    it('should resolve as soon as the predicate matches', async () => {
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        const {page} = await getTestState();
        await page.setContent(html`<div>test</div>`);
        const result = page
          .locator('::-p-text(test)')
          .setTimeout(5000)
          .filter(async element => {
            return element.getAttribute('clickable') === 'true';
          })
          .filter(element => {
            return element.getAttribute('clickable') === 'true';
          })
          .hover();
        clock.tick(2000);
        await page.evaluate(() => {
          document.querySelector('div')?.setAttribute('clickable', 'true');
        });
        clock.restore();
        await expect(result).resolves.toEqual(undefined);
      } finally {
        clock.restore();
      }
    });
    it('should work with arguments', async () => {
      const clock = sinon.useFakeTimers({
        shouldClearNativeTimers: true,
        shouldAdvanceTime: true,
      });
      try {
        const {page} = await getTestState();
        await page.setContent(html`<div>test</div>`);
        const attributeName = 'clickable';
        using expectedValue = await page.evaluateHandle(() => {
          return 'true';
        });
        const result = page
          .locator('::-p-text(test)')
          .setTimeout(5000)
          .filter(
            async (element, attr, value) => {
              return element.getAttribute(attr) === value;
            },
            attributeName,
            expectedValue,
          )
          .filter(
            (element, attr, value) => {
              return element.getAttribute(attr) === value;
            },
            attributeName,
            expectedValue,
          )
          .hover();
        clock.tick(2000);
        await page.evaluate(() => {
          document.querySelector('div')?.setAttribute('clickable', 'true');
        });
        clock.restore();
        await expect(result).resolves.toEqual(undefined);
      } finally {
        clock.restore();
      }
    });
    it('should work with mapped non-element values', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      const result = page
        .locator('div')
        .setTimeout(2000)
        .map(element => {
          return element.getAttribute('clickable');
        })
        .filter((value, expected) => {
          return value === expected;
        }, 'true')
        .wait();
      await page.evaluate(() => {
        document.querySelector('div')?.setAttribute('clickable', 'true');
      });
      await expect(result).resolves.toEqual('true');
    });
    it('should work with FunctionLocator non-element values', async () => {
      const {page} = await getTestState();
      await page.evaluate(() => {
        (globalThis as unknown as {count: number}).count = 1;
      });
      const result = page
        .locator(() => {
          return {
            count: (globalThis as unknown as {count: number}).count,
          };
        })
        .setTimeout(2000)
        .filter(state => {
          return state.count >= 2;
        })
        .wait();
      await page.evaluate(() => {
        (globalThis as unknown as {count: number}).count = 2;
      });
      await expect(result).resolves.toEqual({count: 2});
    });
    it('should honor setTimeout called after filter', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      const result = page
        .locator('div')
        .setTimeout(50)
        .filter(async element => {
          await new Promise(resolve => {
            setTimeout(resolve, 150);
          });
          return element.textContent === 'test';
        })
        .setTimeout(2000)
        .hover();
      await expect(result).resolves.toEqual(undefined);
    });
    it('should dispose handles rejected by the filter predicate', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      const handles: JSHandle[] = [];
      const locator = page
        .locator('div')
        .setTimeout(200)
        .filterHandle(handle => {
          handles.push(handle);
          return false;
        });
      await expect(locator.waitHandle()).rejects.toThrow();
      expect(handles.length).toBeGreaterThan(0);
      expect(
        handles.every(handle => {
          return handle.disposed;
        }),
      ).toBe(true);
    });
    it('should dispose handles when the filter predicate throws', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>test</div>`);
      const handles: JSHandle[] = [];
      const locator = page
        .locator('div')
        .setTimeout(200)
        .filterHandle(handle => {
          handles.push(handle);
          throw new Error('predicate failed');
        });
      await expect(locator.waitHandle()).rejects.toThrow();
      expect(handles.length).toBeGreaterThan(0);
      expect(
        handles.every(handle => {
          return handle.disposed;
        }),
      ).toBe(true);
    });
  });

  describe('Locator.prototype.wait', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      void page.setContent(html`
        <script>
          setTimeout(() => {
            const element = document.createElement('div');
            element.innerText = 'test2';
            document.body.append(element);
          }, 50);
        </script>
      `);
      // This shouldn't throw.
      await page.locator('div').wait();
    });
  });

  describe('Locator.prototype.waitHandle', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      void page.setContent(html`
        <script>
          setTimeout(() => {
            const element = document.createElement('div');
            element.innerText = 'test2';
            document.body.append(element);
          }, 50);
        </script>
      `);
      await expect(page.locator('div').waitHandle()).resolves.toBeDefined();
    });
  });

  describe('Locator.prototype.clone', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      const locator = page.locator('div');
      const clone = locator.clone();
      expect(locator).not.toStrictEqual(clone);
    });
    it('should work internally with delegated locators', async () => {
      const {page} = await getTestState();
      const locator = page.locator('div');
      const delegatedLocators = [
        locator.map(div => {
          return div.textContent;
        }),
        locator.filter(div => {
          return div.textContent?.length === 0;
        }),
      ];
      for (let delegatedLocator of delegatedLocators) {
        delegatedLocator = delegatedLocator.setTimeout(500);
        expect(delegatedLocator.timeout).not.toStrictEqual(locator.timeout);
      }
    });
  });

  describe('FunctionLocator', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      const result = page
        .locator(() => {
          return new Promise<boolean>(resolve => {
            return setTimeout(() => {
              return resolve(true);
            }, 100);
          });
        })
        .wait();
      await expect(result).resolves.toEqual(true);
    });
    it('should work with actions', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div onclick="window.clicked = true">test</div>`,
      );
      await page
        .locator(() => {
          return document.getElementsByTagName('div')[0]!;
        })
        .click();
      await expect(
        page.evaluate(() => {
          return (window as unknown as {clicked: boolean}).clicked;
        }),
      ).resolves.toEqual(true);
    });
    it('should preserve timeout across clone, map, and filter', async () => {
      const {page} = await getTestState();
      const locator = page
        .locator(() => {
          return false;
        })
        .setTimeout(100);
      expect(locator.clone().timeout).toBe(100);
      expect(
        locator.map(value => {
          return value;
        }).timeout,
      ).toBe(100);
      expect(
        locator.filter(value => {
          return Boolean(value);
        }).timeout,
      ).toBe(100);
    });
    it('should preserve options across chained setters', async () => {
      const {page} = await getTestState();
      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`<button disabled>test</button>`);
      let willClick = false;
      await page
        .locator(() => {
          return document.querySelector('button')!;
        })
        .setWaitForEnabled(false)
        .setTimeout(2000)
        .on(LocatorEvent.Action, () => {
          willClick = true;
        })
        .click();
      expect(willClick).toBe(true);
    });
  });
});
