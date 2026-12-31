/**
 * @license
 * Copyright 2018 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import expect from 'expect';
import {Puppeteer} from 'puppeteer';
import type {Point, Quad} from 'puppeteer-core/internal/api/ElementHandle.js';
import {ElementHandle} from 'puppeteer-core/internal/api/ElementHandle.js';
import type {Page} from 'puppeteer-core/internal/api/Page.js';
import {
  asyncDisposeSymbol,
  disposeSymbol,
} from 'puppeteer-core/internal/util/disposable.js';
import sinon from 'sinon';

import {
  getTestState,
  setupTestBrowserHooks,
  shortWaitForArrayToHaveAtLeastNElements,
} from './mocha-utils.js';
import {initializeTouchEventReport} from './touch-event-utils.js';
import {attachFrame, html, htmlRaw} from './utils.js';

/**
 * Moves `page` to the background by bringing a new page of its browser
 * context to the front. Headful and new headless Chrome then hide the page
 * and stop its rendering updates.
 */
async function moveToBackground(page: Page): Promise<Page> {
  const other = await page.browserContext().newPage();
  await other.bringToFront();
  return other;
}

/**
 * Replaces IntersectionObserver in the realm that Puppeteer evaluates element
 * scripts in with one that never reports, as in a page that stops rendering
 * before the next frame. The returned function waits until `count` elements
 * are observed, so that the page can then be hidden while the observers wait.
 */
async function stallIntersectionObservers(
  page: Page,
): Promise<(count?: number) => Promise<void>> {
  const realm = page.mainFrame().isolatedRealm();
  await realm.evaluate(() => {
    (globalThis as any).observedElements = 0;
    globalThis.IntersectionObserver = class {
      observe() {
        (globalThis as any).observedElements++;
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof IntersectionObserver;
  });
  return async (count = 1) => {
    using _ = await realm.waitForFunction(
      count => {
        return (globalThis as any).observedElements >= count;
      },
      {polling: 10},
      count,
    );
  };
}

describe('ElementHandle specs', function () {
  setupTestBrowserHooks();

  describe('ElementHandle.boundingBox', function () {
    it('should work', async () => {
      const {page, server} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.goto(server.PREFIX + '/grid.html');
      using elementHandle = (await page.$('.box:nth-of-type(13)'))!;
      const box = await elementHandle.boundingBox();
      expect(box).toEqual({x: 100, y: 50, width: 50, height: 50});
    });
    it('should handle nested frames', async () => {
      const {page, server} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.goto(server.PREFIX + '/frames/nested-frames.html');
      const nestedFrame = page.frames()[1]!.childFrames()[1]!;
      using elementHandle = (await nestedFrame.$('div'))!;
      const box = await elementHandle.boundingBox();
      expect(box).toEqual({x: 28, y: 182, width: 300, height: 18});
    });
    it('should handle scaled frames', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <iframe
          style="border: none; transform: scale(2); transform-origin: 0 0"
          srcdoc="<div style='position: absolute; left: 30px; top: 40px; width: 20px; height: 10px'></div>"
        ></iframe>
      `);
      const frame = page.frames()[1]!;
      using elementHandle = (await frame.$('div'))!;
      const box = await elementHandle.boundingBox();
      expect(box).toEqual({x: 60, y: 80, width: 40, height: 20});
    });
    it('should not divide by zero for frames with a zero layout size', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <iframe
          style="display: block; border: none; width: 0.4px; height: 0.4px; transform: scale(10); transform-origin: 0 0"
          srcdoc="<div style='position: absolute; left: 0; top: 0; width: 20px; height: 10px'></div>"
        ></iframe>
      `);
      const frame = page.frames()[1]!;
      using elementHandle = (await frame.$('div'))!;
      // `offsetWidth` and `offsetHeight` round to 0 here, so the frame is
      // treated as unscaled instead of dividing by zero.
      const box = await elementHandle.boundingBox();
      expect(box).toEqual({x: 0, y: 0, width: 20, height: 10});
    });
    it('should return null for invisible elements', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<div style="display:none">hi</div>`);
      using element = (await page.$('div'))!;
      expect(await element.boundingBox()).toBe(null);
    });
    it('should force a layout', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(
        html`<div style="width: 100px; height: 100px">hello</div>`,
      );
      using elementHandle = (await page.$('div'))!;
      await page.evaluate(element => {
        return (element.style.height = '200px');
      }, elementHandle);
      const box = await elementHandle.boundingBox();
      expect(box).toEqual({x: 8, y: 8, width: 100, height: 200});
    });
    it('should work in frames with fractional padding', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <iframe
          style="border: 5px solid; padding: 10.75px"
          srcdoc="<div style='position: absolute; left: 30px; top: 40px; width: 20px; height: 10px'></div>"
        ></iframe>
      `);
      const frame = page.frames()[1]!;
      using divHandle = (await frame.$('div'))!;
      expect(await divHandle.boundingBox()).toEqual({
        x: 5 + 10.75 + 30, // frame.border + frame.padding + div.left
        y: 5 + 10.75 + 40,
        width: 20,
        height: 10,
      });
      expect(await divHandle.clickablePoint()).toEqual({
        x: 5 + 10.75 + 30 + 20 / 2, // ... + div.width / 2
        y: 5 + 10.75 + 40 + 10 / 2,
      });
    });
    it('should work with SVG nodes', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="500"
          height="500"
        >
          <rect
            id="theRect"
            x="30"
            y="50"
            width="200"
            height="300"
          ></rect>
        </svg>
      `);
      using element = (await page.$(
        '#theRect',
      )) as ElementHandle<SVGRectElement>;
      const pptrBoundingBox = await element.boundingBox();
      const webBoundingBox = await page.evaluate(e => {
        const rect = e.getBoundingClientRect();
        return {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
      }, element);
      expect(pptrBoundingBox).toEqual(webBoundingBox);
    });
  });

  describe('ElementHandle.boxModel', function () {
    it('should work', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/resetcss.html');

      // Step 1: Add Frame and position it absolutely.
      await attachFrame(page, 'frame1', server.PREFIX + '/resetcss.html');
      await page.evaluate(() => {
        const frame = document.querySelector<HTMLElement>('#frame1')!;
        frame.style.position = 'absolute';
        frame.style.left = '1px';
        frame.style.top = '2px';
      });

      // Step 2: Add div and position it absolutely inside frame.
      const frame = page.frames()[1]!;
      using divHandle = (
        await frame.evaluateHandle(() => {
          const div = document.createElement('div');
          document.body.appendChild(div);
          div.style.boxSizing = 'border-box';
          div.style.position = 'absolute';
          div.style.borderLeft = '1px solid black';
          div.style.paddingLeft = '2px';
          div.style.marginLeft = '3px';
          div.style.left = '4px';
          div.style.top = '5px';
          div.style.width = '6px';
          div.style.height = '7px';
          return div;
        })
      ).asElement()!;

      // Step 3: query div's boxModel and assert box values.
      const box = (await divHandle.boxModel())!;
      expect(box.width).toBe(6);
      expect(box.height).toBe(7);
      expect(box.margin[0]).toEqual({
        x: 1 + 4, // frame.left + div.left
        y: 2 + 5,
      });
      expect(box.border[0]).toEqual({
        x: 1 + 4 + 3, // frame.left + div.left + div.margin-left
        y: 2 + 5,
      });
      expect(box.padding[0]).toEqual({
        x: 1 + 4 + 3 + 1, // frame.left + div.left + div.marginLeft + div.borderLeft
        y: 2 + 5,
      });
      expect(box.content[0]).toEqual({
        x: 1 + 4 + 3 + 1 + 2, // frame.left + div.left + div.marginLeft + div.borderLeft + div.paddingLeft
        y: 2 + 5,
      });
    });

    it('should work in scaled frames', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <div style="zoom: 2">
          <iframe
            style="border: 5px solid; padding: 10px"
            srcdoc="<div style='position: absolute; left: 30px; top: 40px; width: 20px; height: 10px'></div>"
          ></iframe>
        </div>
      `);
      const frame = page.frames()[1]!;
      using divHandle = (await frame.$('div'))!;
      const box = (await divHandle.boxModel())!;
      expect(box.width).toBe(40);
      expect(box.height).toBe(20);
      expect(box.border[0]).toEqual({
        x: (5 + 10 + 30) * 2, // (frame.border + frame.padding + div.left) * zoom
        y: (5 + 10 + 40) * 2,
      });
      expect(box.border[2]).toEqual({
        x: (5 + 10 + 30 + 20) * 2, // (... + div.width) * zoom
        y: (5 + 10 + 40 + 10) * 2,
      });
    });

    it('should return null for invisible elements', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<div style="display:none">hi</div>`);
      using element = (await page.$('div'))!;
      expect(await element.boxModel()).toBe(null);
    });

    it('should correctly compute box model with offsets', async () => {
      const {page} = await getTestState();
      const border = 10;
      const padding = 11;
      const margin = 12;
      const width = 200;
      const height = 100;
      const verticalOffset = 100;
      const horizontalOffset = 100;
      await page.setContent(
        html`<div
          style="position:absolute; left: ${horizontalOffset}px; top: ${verticalOffset}px; width: ${width}px; height: ${height}px; border: ${border}px solid green; padding: ${padding}px; margin: ${margin}px;"
          id="box"
        ></div>`,
      );
      using element = (await page.$('#box'))!;
      const boxModel = await element.boxModel();

      function makeQuad(topLeft: Point, bottomRight: Point): Quad {
        return [
          {
            x: topLeft.x,
            y: topLeft.y,
          },
          {
            x: bottomRight.x,
            y: topLeft.y,
          },
          {
            x: bottomRight.x,
            y: bottomRight.y,
          },
          {
            x: topLeft.x,
            y: bottomRight.y,
          },
        ];
      }

      expect(boxModel).toEqual({
        content: makeQuad(
          {
            x: horizontalOffset + padding + margin + border,
            y: verticalOffset + padding + margin + border,
          },
          {
            x: horizontalOffset + width + padding + margin + border,
            y: verticalOffset + height + padding + margin + border,
          },
        ),
        padding: makeQuad(
          {
            x: horizontalOffset + margin + border,
            y: verticalOffset + margin + border,
          },
          {
            x: horizontalOffset + width + padding * 2 + margin + border,
            y: verticalOffset + padding * 2 + height + margin + border,
          },
        ),
        border: makeQuad(
          {
            x: horizontalOffset + margin,
            y: verticalOffset + margin,
          },
          {
            x: horizontalOffset + width + padding * 2 + margin + border * 2,
            y: verticalOffset + padding * 2 + height + margin + border * 2,
          },
        ),
        margin: makeQuad(
          {
            x: horizontalOffset,
            y: verticalOffset,
          },
          {
            x: horizontalOffset + width + padding * 2 + margin * 2 + border * 2,
            y: verticalOffset + padding * 2 + height + margin * 2 + border * 2,
          },
        ),
        width: width + padding * 2 + border * 2,
        height: height + padding * 2 + border * 2,
      });
    });

    it('should work with fractional padding and margin', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<div
          style="position: absolute; left: 100px; top: 100px; width: 200px; height: 100px; border: 10px solid green; padding: 7.75px; margin: 10.5px;"
          id="box"
        ></div>`,
      );
      using element = (await page.$('#box'))!;
      const boxModel = (await element.boxModel())!;

      // The top left and bottom right corners of each box.
      expect([boxModel.margin[0], boxModel.margin[2]]).toEqual([
        {x: 100, y: 100},
        {x: 356.5, y: 256.5},
      ]);
      expect([boxModel.border[0], boxModel.border[2]]).toEqual([
        {x: 110.5, y: 110.5},
        {x: 346, y: 246},
      ]);
      expect([boxModel.padding[0], boxModel.padding[2]]).toEqual([
        {x: 120.5, y: 120.5},
        {x: 336, y: 236},
      ]);
      expect([boxModel.content[0], boxModel.content[2]]).toEqual([
        {x: 128.25, y: 128.25},
        {x: 328.25, y: 228.25},
      ]);
    });
  });

  describe('ElementHandle.contentFrame', function () {
    it('should work', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.EMPTY_PAGE);
      await attachFrame(page, 'frame1', server.EMPTY_PAGE);
      using elementHandle = (await page.$('#frame1'))!;
      const frame = await elementHandle.contentFrame();
      expect(frame).toBe(page.frames()[1]);
    });
  });

  describe('ElementHandle.isVisible and ElementHandle.isHidden', function () {
    it('should work', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div style="display: none">text</div>`);
      using element = (await page.waitForSelector('div'))!;
      await expect(element.isVisible()).resolves.toBeFalsy();
      await expect(element.isHidden()).resolves.toBeTruthy();
      await element.evaluate(e => {
        e.style.removeProperty('display');
      });
      await expect(element.isVisible()).resolves.toBeTruthy();
      await expect(element.isHidden()).resolves.toBeFalsy();
    });

    it('should not throw for a detached text node with no parent element', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div>x</div>`);
      using handle = await page.evaluateHandle(() => {
        return document.createTextNode('orphan');
      });
      using textHandle = handle.asElement()!;
      await expect(textHandle.isHidden()).resolves.toBeTruthy();
      await expect(textHandle.isVisible()).resolves.toBeFalsy();
    });

    it('should use the shadow host for a text node placed directly in a shadow root', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div id="host"></div>`);
      using handle = await page.evaluateHandle(() => {
        const host = document.getElementById('host')!;
        const root = host.attachShadow({mode: 'open'});
        root.textContent = 'hello';
        return root.firstChild!;
      });
      using textHandle = handle.asElement()!;
      await expect(textHandle.isVisible()).resolves.toBeTruthy();
      await expect(textHandle.isHidden()).resolves.toBeFalsy();
      await page.evaluate(() => {
        document.getElementById('host')!.style.visibility = 'hidden';
      });
      await expect(textHandle.isVisible()).resolves.toBeFalsy();
      await expect(textHandle.isHidden()).resolves.toBeTruthy();
    });
  });

  describe('ElementHandle.click', function () {
    it('should work', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/button.html');
      using button = (await page.$('button'))!;
      await button.click();
      expect(
        await page.evaluate(() => {
          return (globalThis as any).result;
        }),
      ).toBe('Clicked');
    });
    it('should return Point data', async () => {
      const {page} = await getTestState();

      const clicks: Array<[x: number, y: number]> = [];

      await page.exposeFunction('reportClick', (x: number, y: number): void => {
        clicks.push([x, y]);
      });

      await page.evaluate(() => {
        document.body.style.padding = '0';
        document.body.style.margin = '0';
        document.body.innerHTML = `
          <div style="cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;"></div>
        `;
        document.body.addEventListener('click', e => {
          (window as any).reportClick(e.clientX, e.clientY);
        });
      });

      using divHandle = (await page.$('div'))!;
      await divHandle.click();
      await divHandle.click({
        offset: {
          x: 10,
          y: 15,
        },
      });
      await shortWaitForArrayToHaveAtLeastNElements(clicks, 2);
      expect(clicks).toEqual([
        [45 + 60, 45 + 30], // margin + middle point offset
        [30 + 10, 30 + 15], // margin + offset
      ]);
    });
    it('should work for Shadow DOM v1', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/shadow.html');
      using buttonHandle = await page.evaluateHandle(() => {
        // @ts-expect-error button is expected to be in the page's scope.
        return button as HTMLButtonElement;
      });
      await buttonHandle.click();
      expect(
        await page.evaluate(() => {
          // @ts-expect-error clicked is expected to be in the page's scope.
          return clicked;
        }),
      ).toBe(true);
    });
    it('should click an element that is wider than its scroll container', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <div
          style="width: 150px; height: 200px; position: relative; overflow: auto"
        >
          <div
            style="margin: 30px; width: 600px; height: 75px; position: relative"
          ></div>
          <div
            id="target"
            style="margin: 30px; width: 600px; height: 75px; position: relative"
          ></div>
        </div>
      `);
      await page.evaluate(() => {
        (globalThis as any).clicked = [];
        document.addEventListener('click', event => {
          (globalThis as any).clicked.push((event.target as Element).id);
        });
      });
      using target = (await page.$('#target'))!;
      await target.click();
      expect(
        await page.evaluate(() => {
          return (globalThis as any).clicked;
        }),
      ).toEqual(['target']);
    });
    it('should click an element in a background page', async () => {
      const {page, context} = await getTestState();

      await page.setContent(html`
        <button
          id="target"
          onclick="window.clicked = true"
          >target</button
        >
      `);
      const page2 = await context.newPage();
      // Move page into background by focusing page2.
      await page2.bringToFront();

      using target = (await page.$('#target'))!;
      await target.click();
      expect(
        await page.evaluate(() => {
          return (globalThis as any).clicked;
        }),
      ).toBe(true);
    });
    it('should click an element when the page moves to the background while waiting for an IntersectionObserver', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <button
          id="target"
          onclick="window.clicked = true"
          >target</button
        >
      `);
      const waitForObservers = await stallIntersectionObservers(page);
      using target = (await page.$('#target'))!;
      const click = target.click();
      await waitForObservers();
      await moveToBackground(page);
      await click;
      expect(
        await page.evaluate(() => {
          return (globalThis as any).clicked;
        }),
      ).toBe(true);
    });
    it('should click an element below the fold in a background page in quirks mode', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      // No doctype: the page is in quirks mode, where the root element is as
      // tall as the document.
      await page.setContent(htmlRaw`
        <div style="height: 2000px"></div>
        <button id="target" onclick="window.clicked = true">target</button>
      `);
      await moveToBackground(page);

      using target = (await page.$('#target'))!;
      await target.click();
      expect(
        await page.evaluate(() => {
          return [(globalThis as any).clicked, window.scrollY > 0];
        }),
      ).toEqual([true, true]);
    });
    it('should clip the click box to scroll containers again when the page is back in the foreground', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <div
          style="width: 150px; height: 200px; position: relative; overflow: auto"
        >
          <div
            style="margin: 30px; width: 600px; height: 75px; position: relative"
          ></div>
          <div
            id="target"
            style="margin: 30px; width: 600px; height: 75px; position: relative"
          ></div>
        </div>
      `);
      await page.evaluate(() => {
        (globalThis as any).clicked = [];
        document.addEventListener('click', event => {
          (globalThis as any).clicked.push((event.target as Element).id);
        });
      });
      await moveToBackground(page);
      await page.bringToFront();
      using target = (await page.$('#target'))!;
      await target.click();
      expect(
        await page.evaluate(() => {
          return (globalThis as any).clicked;
        }),
      ).toEqual(['target']);
    });
    it('should not work for TextNodes', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/button.html');
      using buttonTextNode = await page.evaluateHandle(() => {
        return document.querySelector('button')!.firstChild as HTMLElement;
      });
      let error!: Error;
      await buttonTextNode.click().catch(error_ => {
        return (error = error_);
      });
      expect(error.message).atLeastOneToContain([
        'Node is not of type HTMLElement',
        'no such node',
      ]);
    });
    it('should throw for detached nodes', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/button.html');
      using button = (await page.$('button'))!;
      await page.evaluate(button => {
        return button.remove();
      }, button);
      let error!: Error;
      await button.click().catch(error_ => {
        return (error = error_);
      });
      expect(error.message).atLeastOneToContain([
        'Node is detached from document',
        'no such node',
      ]);
    });
    it('should throw for hidden nodes', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/button.html');
      using button = (await page.$('button'))!;
      await page.evaluate(button => {
        return (button.style.display = 'none');
      }, button);
      const error = await button.click().catch(error_ => {
        return error_;
      });
      expect(error.message).atLeastOneToContain([
        'Node is either not clickable or not an Element: the element has no layout box',
        'no such element',
      ]);
    });
    it('should throw for recursively hidden nodes', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/button.html');
      using button = (await page.$('button'))!;
      await page.evaluate(button => {
        return (button.parentElement!.style.display = 'none');
      }, button);
      const error = await button.click().catch(error_ => {
        return error_;
      });
      expect(error.message).atLeastOneToContain([
        'Node is either not clickable or not an Element',
        'no such element',
      ]);
    });
    it('should throw for zero-size elements', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<button
          style="width: 0; height: 0; padding: 0; border: 0"
        ></button>`,
      );
      using button = (await page.$('button'))!;
      const error = await button.click().catch(error_ => {
        return error_;
      });
      expect(error.message).toContain(
        'Node is either not clickable or not an Element: the element has a dimension smaller than 1px (0x0)',
      );
    });
    it('should throw for elements outside the viewport', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<button style="position: fixed; left: -500px; top: 0">
          button
        </button>`,
      );
      using button = (await page.$('button'))!;
      const error = await button.click().catch(error_ => {
        return error_;
      });
      expect(error.message).toContain(
        'Node is either not clickable or not an Element: the element is outside the viewport',
      );
    });
    it('should throw for elements clipped by an ancestor', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<div style="height: 0; overflow: hidden">
          <button>button</button>
        </div>`,
      );
      using button = (await page.$('button'))!;
      const error = await button.click().catch(error_ => {
        return error_;
      });
      expect(error.message).toContain(
        'Node is either not clickable or not an Element: the element is clipped by an ancestor',
      );
    });
    it('should throw for <br> elements', async () => {
      const {page} = await getTestState();

      await page.setContent(html`hello<br />goodbye`);
      using br = (await page.$('br'))!;
      const error = await br.click().catch(error_ => {
        return error_;
      });
      expect(error.message).atLeastOneToContain([
        'Node is either not clickable or not an Element',
        'no such node',
      ]);
    });
  });

  describe('ElementHandle.touchStart', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      const {events} = await initializeTouchEventReport(page);

      await page.evaluate(() => {
        document.body.style.padding = '0';
        document.body.style.margin = '0';
        document.body.innerHTML = `
          <div style="cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;"></div>
        `;
      });

      using divHandle = (await page.$('div'))!;
      await divHandle.touchStart();
      await shortWaitForArrayToHaveAtLeastNElements(events, 1);

      const expectedTouchLocation = [45 + 60, 45 + 30]; // margin + middle point offset

      expect(events).toEqual([
        {
          changed: [expectedTouchLocation],
          touches: [expectedTouchLocation],
        },
      ]);
    });

    it('should work with the returned Touch', async () => {
      const {page} = await getTestState();
      const {events} = await initializeTouchEventReport(page);

      await page.evaluate(() => {
        document.body.style.padding = '0';
        document.body.style.margin = '0';
        document.body.innerHTML = `
          <div style="cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;"></div>
        `;
      });

      using divHandle = (await page.$('div'))!;
      const touch = await divHandle.touchStart();
      await touch.move(150, 150);

      await shortWaitForArrayToHaveAtLeastNElements(events, 2);

      const expectedTouchLocation = [45 + 60, 45 + 30]; // margin + middle point offset

      expect(events).toEqual([
        {
          changed: [expectedTouchLocation],
          touches: [expectedTouchLocation],
        },
        {
          changed: [[150, 150]],
          touches: [[150, 150]],
        },
      ]);
    });
  });

  describe('ElementHandle.touchMove', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      const {events} = await initializeTouchEventReport(page);

      await page.evaluate(() => {
        document.body.style.padding = '0';
        document.body.style.margin = '0';
        document.body.innerHTML = `
          <div style="cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;"></div>
        `;
      });

      using divHandle = (await page.$('div'))!;

      await page.touchscreen.touchStart(200, 200);
      await divHandle.touchMove();

      await shortWaitForArrayToHaveAtLeastNElements(events, 2);

      const expectedDivTouchLocation = [45 + 60, 45 + 30]; // margin + middle point offset
      expect(events).toEqual([
        {
          changed: [[200, 200]],
          touches: [[200, 200]],
        },
        {
          changed: [expectedDivTouchLocation],
          touches: [expectedDivTouchLocation],
        },
      ]);
    });

    it('should work with a pre-existing Touch', async () => {
      const {page} = await getTestState();
      const {events} = await initializeTouchEventReport(page);

      await page.evaluate(() => {
        document.body.style.padding = '0';
        document.body.style.margin = '0';
        document.body.innerHTML = `
          <div style="cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;"></div>
        `;
      });

      using divHandle = (await page.$('div'))!;
      await page.touchscreen.touchStart(200, 200);
      const secondTouch = await page.touchscreen.touchStart(200, 100);
      await divHandle.touchMove(secondTouch);

      await shortWaitForArrayToHaveAtLeastNElements(events, 3);

      const expectedDivTouchLocation = [45 + 60, 45 + 30]; // margin + middle point offset

      expect(events).toEqual([
        {
          changed: [[200, 200]],
          touches: [[200, 200]],
        },
        {
          changed: [[200, 100]],
          touches: [
            [200, 200],
            [200, 100],
          ],
        },
        {
          changed: [expectedDivTouchLocation],
          touches: [[200, 200], expectedDivTouchLocation],
        },
      ]);
    });
  });

  describe('ElementHandle.touchEnd', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      const {events} = await initializeTouchEventReport(page);

      await page.evaluate(() => {
        document.body.style.padding = '0';
        document.body.style.margin = '0';
        document.body.innerHTML = `
          <div style="cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;"></div>
        `;
      });

      using divHandle = (await page.$('div'))!;

      await page.touchscreen.touchStart(100, 100);
      await divHandle.touchEnd();
      await shortWaitForArrayToHaveAtLeastNElements(events, 2);

      expect(events).toEqual([
        {
          changed: [[100, 100]],
          touches: [[100, 100]],
        },
        {
          changed: [[100, 100]],
          touches: [],
        },
      ]);
    });
  });

  describe('ElementHandle.clickablePoint', function () {
    it('should work', async () => {
      const {page} = await getTestState();

      await page.evaluate(() => {
        document.body.style.padding = '0';
        document.body.style.margin = '0';
        document.body.innerHTML = `
          <div style="cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;"></div>
        `;
      });
      await page.evaluate(async () => {
        return await new Promise(resolve => {
          return window.requestAnimationFrame(resolve);
        });
      });
      using divHandle = (await page.$('div'))!;
      expect(await divHandle.clickablePoint()).toEqual({
        x: 45 + 60, // margin + middle point offset
        y: 45 + 30, // margin + middle point offset
      });
      expect(
        await divHandle.clickablePoint({
          x: 10,
          y: 15,
        }),
      ).toEqual({
        x: 30 + 10, // margin + offset
        y: 30 + 15, // margin + offset
      });
    });
    it('should clip the click box to the viewport in a background page', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <div
          style="position: absolute; left: 400px; top: 100px; width: 200px; height: 50px"
        ></div>
      `);
      await moveToBackground(page);
      using divHandle = (await page.$('div'))!;
      expect(await divHandle.clickablePoint()).toEqual({x: 450, y: 125});
    });
    it('should not wait for an IntersectionObserver when the page moves to the background', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 500, height: 500});
      await page.setContent(html`
        <div
          style="position: absolute; left: 400px; top: 100px; width: 200px; height: 50px"
        ></div>
      `);
      const waitForObservers = await stallIntersectionObservers(page);
      using divHandle = (await page.$('div'))!;
      const point = divHandle.clickablePoint();
      await waitForObservers();
      await moveToBackground(page);
      expect(await point).toEqual({x: 450, y: 125});
    });

    it('should not work if the click box is not visible', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<button
          style="width: 10px; height: 10px; position: absolute; left: -20px"
        ></button>`,
      );
      using handle = await page.locator('button').waitHandle();
      await expect(handle.clickablePoint()).rejects.toBeInstanceOf(Error);

      await page.setContent(
        html`<button
          style="width: 10px; height: 10px; position: absolute; right: -20px"
        ></button>`,
      );
      using handle2 = await page.locator('button').waitHandle();
      await expect(handle2.clickablePoint()).rejects.toBeInstanceOf(Error);

      await page.setContent(
        html`<button
          style="width: 10px; height: 10px; position: absolute; top: -20px"
        ></button>`,
      );
      using handle3 = await page.locator('button').waitHandle();
      await expect(handle3.clickablePoint()).rejects.toBeInstanceOf(Error);

      await page.setContent(
        html`<button
          style="width: 10px; height: 10px; position: absolute; bottom: -20px"
        ></button>`,
      );
      using handle4 = await page.locator('button').waitHandle();
      await expect(handle4.clickablePoint()).rejects.toBeInstanceOf(Error);
    });

    it('should not work if the click box is not visible due to the iframe', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<iframe
          name="frame"
          style="position: absolute; left: -100px"
          srcdoc="<button style='width: 10px; height: 10px;'></button>"
        ></iframe>`,
      );
      const frame = await page.waitForFrame(async frame => {
        using element = await frame.frameElement();
        if (!element) {
          return false;
        }
        const name = await element.evaluate(frame => {
          return frame.name;
        });
        return name === 'frame';
      });

      using handle = await frame.locator('button').waitHandle();
      await expect(handle.clickablePoint()).rejects.toBeInstanceOf(Error);

      await page.setContent(
        html`<iframe
          name="frame2"
          style="position: absolute; top: -100px"
          srcdoc="<button style='width: 10px; height: 10px;'></button>"
        ></iframe>`,
      );
      const frame2 = await page.waitForFrame(async frame => {
        using element = await frame.frameElement();
        if (!element) {
          return false;
        }
        const name = await element.evaluate(frame => {
          return frame.name;
        });
        return name === 'frame2';
      });

      using handle2 = await frame2.locator('button').waitHandle();
      await expect(handle2.clickablePoint()).rejects.toBeInstanceOf(Error);
    });

    it('should clip the click box to scroll containers', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <div
          style="width: 150px; height: 200px; border: 5px solid; overflow: hidden"
        >
          <div
            id="wide"
            style="width: 600px; height: 75px"
          ></div>
        </div>
      `);
      using wide = (await page.$('#wide'))!;
      expect(await wide.clickablePoint()).toEqual({
        x: 5 + 150 / 2, // border + middle of the visible part
        y: 5 + 75 / 2, // border + middle point offset
      });
    });

    it('should clip absolutely positioned elements to the scroll container that contains them', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <div
          style="width: 100px; height: 100px; position: relative; overflow: hidden"
        >
          <div
            id="wide"
            style="position: absolute; left: 50px; top: 0; width: 200px; height: 20px"
          ></div>
        </div>
      `);
      using wide = (await page.$('#wide'))!;
      expect(await wide.clickablePoint()).toEqual({
        x: 50 + 50 / 2, // left + middle of the visible part
        y: 20 / 2,
      });
    });

    it('should not clip positioned elements to scroll containers that do not contain them', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <div style="width: 50px; height: 50px; overflow: hidden">
          <div
            id="absolute"
            style="position: absolute; left: 100px; top: 100px; width: 20px; height: 20px"
          ></div>
        </div>
        <div style="width: 50px; height: 50px; overflow: auto">
          <div
            id="fixed"
            style="position: fixed; left: 200px; top: 100px; width: 20px; height: 20px"
          ></div>
        </div>
      `);
      using absolute = (await page.$('#absolute'))!;
      expect(await absolute.clickablePoint()).toEqual({x: 110, y: 110});
      using fixed = (await page.$('#fixed'))!;
      expect(await fixed.clickablePoint()).toEqual({x: 210, y: 110});
    });

    it('should not treat display: contents ancestors as containing blocks', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <div style="width: 50px; height: 50px; overflow: hidden">
          <div style="display: contents; position: relative">
            <div
              id="absolute"
              style="position: absolute; left: 100px; top: 100px; width: 20px; height: 20px"
            ></div>
          </div>
        </div>
      `);
      using absolute = (await page.$('#absolute'))!;
      expect(await absolute.clickablePoint()).toEqual({x: 110, y: 110});
    });

    for (const containingBlock of [
      'transform: translateX(0)',
      'translate: 0',
      'rotate: 0deg',
      'scale: 1',
      'perspective: 100px',
      'filter: blur(0)',
      'backdrop-filter: blur(0)',
      'contain: paint',
      'will-change: transform',
      'will-change: backdrop-filter',
    ]) {
      it(`should clip fixed positioned elements to scroll containers with ${containingBlock}`, async () => {
        const {page} = await getTestState();

        await page.setContent(html`
          <style>
            body {
              margin: 0;
            }
          </style>
          <div
            style="width: 100px; height: 100px; overflow: hidden; ${containingBlock}"
          >
            <div
              id="fixed"
              style="position: fixed; left: 50px; top: 0; width: 200px; height: 20px"
            ></div>
          </div>
        `);
        using fixed = (await page.$('#fixed'))!;
        expect(await fixed.clickablePoint()).toEqual({
          x: 50 + 50 / 2, // left + middle of the visible part
          y: 20 / 2,
        });
      });
    }

    it('should clip the click box to inline svg elements', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <div>
          <svg
            width="100"
            height="100"
            style="vertical-align: top"
          >
            <rect
              id="wide"
              x="50"
              y="0"
              width="200"
              height="20"
            />
          </svg>
        </div>
      `);
      using wide = (await page.$('#wide'))!;
      expect(await wide.clickablePoint()).toEqual({
        x: 50 + 50 / 2, // x + middle of the visible part
        y: 20 / 2,
      });
    });

    it('should clip the click box to scaled svg elements', async () => {
      const {page} = await getTestState();

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <svg
          width="100"
          height="100"
          style="display: block; border: 5px solid; transform: scale(2); transform-origin: 0 0"
        >
          <rect
            id="wide"
            x="50"
            y="0"
            width="200"
            height="20"
          />
        </svg>
      `);
      using wide = (await page.$('#wide'))!;
      // The svg is scaled by 2, so its padding box spans 10 to 210 on x.
      expect(await wide.clickablePoint()).toEqual({
        x: 110 + 100 / 2, // 2 * (border + x) + middle of the visible part
        y: 10 + 40 / 2, // 2 * border + middle point offset
      });
    });

    it('should work for iframes', async () => {
      const {page} = await getTestState();
      await page.evaluate(() => {
        document.body.style.padding = '10px';
        document.body.style.margin = '10px';
        document.body.innerHTML = `
          <iframe style="border: none; margin: 0; padding: 0;" seamless sandbox srcdoc="<style>* { margin: 0; padding: 0;}</style><div style='cursor: pointer; width: 120px; height: 60px; margin: 30px; padding: 15px;' />"></iframe>
        `;
      });
      await page.evaluate(async () => {
        return await new Promise(resolve => {
          return window.requestAnimationFrame(resolve);
        });
      });
      const frame = page.frames()[1]!;
      using divHandle = (await frame.$('div'))!;
      expect(await divHandle.clickablePoint()).toEqual({
        x: 20 + 45 + 60, // iframe pos + margin + middle point offset
        y: 20 + 45 + 30, // iframe pos + margin + middle point offset
      });
      expect(
        await divHandle.clickablePoint({
          x: 10,
          y: 15,
        }),
      ).toEqual({
        x: 20 + 30 + 10, // iframe pos + margin + offset
        y: 20 + 30 + 15, // iframe pos + margin + offset
      });
    });

    it('should work for scaled iframes', async () => {
      const {page} = await getTestState();
      const srcdoc =
        "<style>body { margin: 0; }</style><div style='position: absolute; left: 40px; top: 50px; width: 20px; height: 20px'></div>";

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <div style="zoom: 2">
          <iframe
            style="border: 5px solid; padding: 10px"
            srcdoc="${srcdoc}"
          ></iframe>
        </div>
      `);
      using zoomed = (await page.frames()[1]!.$('div'))!;
      expect(await zoomed.clickablePoint()).toEqual({
        x: (5 + 10 + 40 + 10) * 2, // (border + padding + left + half width) * zoom
        y: (5 + 10 + 50 + 10) * 2,
      });

      await page.setContent(html`
        <style>
          body {
            margin: 0;
          }
        </style>
        <iframe
          style="border: 5px solid; padding: 10px; transform: scale(1.5); transform-origin: 0 0"
          srcdoc="${srcdoc}"
        ></iframe>
      `);
      using scaled = (await page.frames()[1]!.$('div'))!;
      expect(await scaled.clickablePoint()).toEqual({
        x: (5 + 10 + 40 + 10) * 1.5, // (border + padding + left + half width) * scale
        y: (5 + 10 + 50 + 10) * 1.5,
      });
    });
  });

  describe('Element.waitForSelector', () => {
    it('should wait correctly with waitForSelector on an element', async () => {
      const {page} = await getTestState();
      const waitFor = page.waitForSelector('.foo').catch(err => {
        return err;
      }) as Promise<ElementHandle<HTMLDivElement>>;
      // Set the page content after the waitFor has been started.
      await page.setContent(
        html`<div id="not-foo"></div>
          <div class="bar">bar2</div>
          <div class="foo">Foo1</div>`,
      );
      using element = (await waitFor)!;
      if (element instanceof Error) {
        throw element;
      }
      expect(element).toBeDefined();

      const innerWaitFor = element.waitForSelector('.bar').catch(err => {
        return err;
      }) as Promise<ElementHandle<HTMLDivElement>>;
      await element.evaluate(el => {
        el.innerHTML = '<div class="bar">bar1</div>';
      });
      using element2 = (await innerWaitFor)!;
      if (element2 instanceof Error) {
        throw element2;
      }
      expect(element2).toBeDefined();
      expect(
        await element2.evaluate(el => {
          return el.innerText;
        }),
      ).toStrictEqual('bar1');
    });

    it('should wait correctly with waitForSelector and xpath on an element', async () => {
      const {page} = await getTestState();
      // Set the page content after the waitFor has been started.
      await page.setContent(
        html`<div id="el1">
            el1
            <div id="el2">el2</div>
          </div>
          <div id="el3">el3</div>`,
      );

      using elById = (await page.waitForSelector(
        '#el1',
      )) as ElementHandle<HTMLDivElement>;

      using elByXpath = (await elById.waitForSelector(
        'xpath/.//div',
      )) as ElementHandle<HTMLDivElement>;
      expect(
        await elByXpath.evaluate(el => {
          return el.id;
        }),
      ).toStrictEqual('el2');
    });
  });

  describe('ElementHandle.hover', function () {
    it('should work', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/scrollable.html');
      using button = (await page.$('#button-6'))!;
      await button.hover();
      expect(
        await page.evaluate(() => {
          return document.querySelector('button:hover')!.id;
        }),
      ).toBe('button-6');
    });
  });

  describe('ElementHandle.focus', function () {
    it('should work for SVG elements', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<svg tabindex="0"></svg>`);
      using svg = (await page.$('svg'))!;
      await svg.focus();
      expect(
        await svg.evaluate(element => {
          return element === document.activeElement;
        }),
      ).toBe(true);
    });
  });

  describe('ElementHandle.isIntersectingViewport', function () {
    it('should work', async () => {
      const {page, server} = await getTestState();

      async function getVisibilityForButton(selector: string) {
        using button = (await page.$(selector))!;
        return await button.isIntersectingViewport();
      }

      await page.goto(server.PREFIX + '/offscreenbuttons.html');
      const buttonsPromises = [];
      // Firefox seems slow when using `isIntersectingViewport`
      // so we do all the tasks asynchronously
      for (let i = 0; i < 11; ++i) {
        buttonsPromises.push(getVisibilityForButton('#btn' + i));
      }
      const buttonVisibility = await Promise.all(buttonsPromises);
      for (let i = 0; i < 11; ++i) {
        // All but last button are visible.
        const visible = i < 10;
        expect(buttonVisibility[i]).toBe(visible);
      }
    });
    it('should work with threshold', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/offscreenbuttons.html');
      // a button almost cannot be seen
      // sometimes we expect to return false by isIntersectingViewport1
      using button = (await page.$('#btn11'))!;
      expect(
        await button.isIntersectingViewport({
          threshold: 0.001,
        }),
      ).toBe(false);
    });
    it('should work with threshold of 1', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/offscreenbuttons.html');
      // a button almost cannot be seen
      // sometimes we expect to return false by isIntersectingViewport1
      using button = (await page.$('#btn0'))!;
      expect(
        await button.isIntersectingViewport({
          threshold: 1,
        }),
      ).toBe(true);
    });
    it('should work with svg elements', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/inline-svg.html');
      const [visibleCircle, visibleSvg] = await Promise.all([
        page.$('circle'),
        page.$('svg'),
      ]);

      // Firefox seems slow when using `isIntersectingViewport`
      // so we do all the tasks asynchronously
      const [
        circleThresholdOne,
        circleThresholdZero,
        svgThresholdOne,
        svgThresholdZero,
      ] = await Promise.all([
        visibleCircle!.isIntersectingViewport({
          threshold: 1,
        }),
        visibleCircle!.isIntersectingViewport({
          threshold: 0,
        }),
        visibleSvg!.isIntersectingViewport({
          threshold: 1,
        }),
        visibleSvg!.isIntersectingViewport({
          threshold: 0,
        }),
      ]);

      expect(circleThresholdOne).toBe(true);
      expect(circleThresholdZero).toBe(true);
      expect(svgThresholdOne).toBe(true);
      expect(svgThresholdZero).toBe(true);

      const [invisibleCircle, invisibleSvg] = await Promise.all([
        page.$('div circle'),
        page.$('div svg'),
      ]);

      // Firefox seems slow when using `isIntersectingViewport`
      // so we do all the tasks asynchronously
      const [
        invisibleCircleThresholdOne,
        invisibleCircleThresholdZero,
        invisibleSvgThresholdOne,
        invisibleSvgThresholdZero,
      ] = await Promise.all([
        invisibleCircle!.isIntersectingViewport({
          threshold: 1,
        }),
        invisibleCircle!.isIntersectingViewport({
          threshold: 0,
        }),
        invisibleSvg!.isIntersectingViewport({
          threshold: 1,
        }),
        invisibleSvg!.isIntersectingViewport({
          threshold: 0,
        }),
      ]);

      expect(invisibleCircleThresholdOne).toBe(false);
      expect(invisibleCircleThresholdZero).toBe(false);
      expect(invisibleSvgThresholdOne).toBe(false);
      expect(invisibleSvgThresholdZero).toBe(false);
    });

    describe('in a background page', function () {
      it('should work', async () => {
        const {page, server} = await getTestState();

        await page.goto(server.PREFIX + '/offscreenbuttons.html');
        await moveToBackground(page);
        const visibility = [];
        for (let i = 0; i < 11; ++i) {
          using button = (await page.$('#btn' + i))!;
          visibility.push(await button.isIntersectingViewport());
        }
        // All but last button are visible.
        expect(visibility).toEqual([...Array(10).fill(true), false]);
      });
      it('should work with threshold', async () => {
        const {page, server} = await getTestState();

        await page.goto(server.PREFIX + '/offscreenbuttons.html');
        await moveToBackground(page);
        using almostHidden = (await page.$('#btn11'))!;
        expect(
          await almostHidden.isIntersectingViewport({threshold: 0.001}),
        ).toBe(false);
        // Half of the button is in the viewport.
        using half = (await page.$('#btn5'))!;
        expect(await half.isIntersectingViewport({threshold: 0.4})).toBe(true);
        expect(await half.isIntersectingViewport({threshold: 0.6})).toBe(false);
      });
      it('should work with threshold of 1', async () => {
        const {page, server} = await getTestState();

        await page.goto(server.PREFIX + '/offscreenbuttons.html');
        await moveToBackground(page);
        using inside = (await page.$('#btn0'))!;
        expect(await inside.isIntersectingViewport({threshold: 1})).toBe(true);
        using partly = (await page.$('#btn1'))!;
        expect(await partly.isIntersectingViewport({threshold: 1})).toBe(false);
      });
      it('should work with threshold of 1 for subpixel boxes', async () => {
        const {page} = await getTestState();

        await page.setContent(html`
          <div
            style="position: absolute; left: 10.3px; top: 10.7px; width: 33.3px; height: 17.9px; transform: rotate(10deg) scale(1.1)"
          ></div>
        `);
        await moveToBackground(page);
        using div = (await page.$('div'))!;
        expect(await div.isIntersectingViewport({threshold: 1})).toBe(true);
      });
      it('should work with svg elements', async () => {
        const {page, server} = await getTestState();

        await page.goto(server.PREFIX + '/inline-svg.html');
        await moveToBackground(page);
        using visibleCircle = (await page.$('circle'))!;
        using invisibleCircle = (await page.$('div circle'))!;
        expect(await visibleCircle.isIntersectingViewport({threshold: 1})).toBe(
          true,
        );
        expect(await invisibleCircle.isIntersectingViewport()).toBe(false);
      });
      it('should work in quirks mode', async () => {
        const {page} = await getTestState();

        await page.setViewport({width: 500, height: 500});
        // No doctype: the page is in quirks mode, where the root element is
        // as tall as the document.
        await page.setContent(htmlRaw`
          <button id="above">above</button>
          <div style="height: 2000px"></div>
          <button id="below">below</button>
        `);
        await moveToBackground(page);
        using above = (await page.$('#above'))!;
        using below = (await page.$('#below'))!;
        expect(await above.isIntersectingViewport()).toBe(true);
        expect(await below.isIntersectingViewport()).toBe(false);
      });
      it('should return false for elements that are not rendered', async () => {
        const {page} = await getTestState();

        await page.setContent(html`<div style="display: none">hidden</div>`);
        await moveToBackground(page);
        using div = (await page.$('div'))!;
        expect(await div.isIntersectingViewport()).toBe(false);
      });
      it('should not wait for an IntersectionObserver when the page moves to the background', async () => {
        const {page, server} = await getTestState();

        await page.goto(server.PREFIX + '/offscreenbuttons.html');
        const waitForObservers = await stallIntersectionObservers(page);
        using inside = (await page.$('#btn0'))!;
        using outside = (await page.$('#btn10'))!;
        const results = Promise.all([
          inside.isIntersectingViewport(),
          outside.isIntersectingViewport(),
        ]);
        await waitForObservers(2);
        await moveToBackground(page);
        expect(await results).toEqual([true, false]);
      });
    });
  });

  describe('Custom queries', function () {
    afterEach(() => {
      Puppeteer.clearCustomQueryHandlers();
    });
    it('should register and unregister', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div id="not-foo"></div> <div id="foo"></div>`,
      );

      // Register.
      Puppeteer.registerCustomQueryHandler('getById', {
        queryOne: (_element, selector) => {
          return document.querySelector(`[id="${selector}"]`);
        },
      });
      using element = (await page.$(
        'getById/foo',
      )) as ElementHandle<HTMLDivElement>;
      expect(
        await page.evaluate(element => {
          return element.id;
        }, element),
      ).toBe('foo');
      const handlerNamesAfterRegistering = Puppeteer.customQueryHandlerNames();
      expect(handlerNamesAfterRegistering.includes('getById')).toBeTruthy();

      // Unregister.
      Puppeteer.unregisterCustomQueryHandler('getById');
      try {
        await page.$('getById/foo');
        throw new Error('Custom query handler name not set - throw expected');
      } catch (error) {
        expect(error).not.toStrictEqual(
          new Error('Custom query handler name not set - throw expected'),
        );
      }
      const handlerNamesAfterUnregistering =
        Puppeteer.customQueryHandlerNames();
      expect(handlerNamesAfterUnregistering.includes('getById')).toBeFalsy();
    });
    it('should throw with invalid query names', async () => {
      try {
        Puppeteer.registerCustomQueryHandler('1/2/3', {
          queryOne: () => {
            return document.querySelector('foo');
          },
        });
        throw new Error(
          'Custom query handler name was invalid - throw expected',
        );
      } catch (error) {
        expect(error).toStrictEqual(
          new Error('Custom query handler names may only contain [a-zA-Z]'),
        );
      }
    });
    it('should work for multiple elements', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div id="not-foo"></div>
          <div class="foo">Foo1</div>
          <div class="foo baz">Foo2</div>`,
      );
      Puppeteer.registerCustomQueryHandler('getByClass', {
        queryAll: (_element, selector) => {
          return [...document.querySelectorAll(`.${selector}`)];
        },
      });
      const elements = (await page.$$('getByClass/foo')) as Array<
        ElementHandle<HTMLDivElement>
      >;
      const classNames = await Promise.all(
        elements.map(async element => {
          return await page.evaluate(element => {
            return element.className;
          }, element);
        }),
      );

      expect(classNames).toStrictEqual(['foo', 'foo baz']);
    });
    it('should eval correctly', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div id="not-foo"></div>
          <div class="foo">Foo1</div>
          <div class="foo baz">Foo2</div>`,
      );
      Puppeteer.registerCustomQueryHandler('getByClass', {
        queryAll: (_element, selector) => {
          return [...document.querySelectorAll(`.${selector}`)];
        },
      });
      const elements = await page.$$eval('getByClass/foo', divs => {
        return divs.length;
      });

      expect(elements).toBe(2);
    });
    it('should wait correctly with waitForSelector', async () => {
      const {page} = await getTestState();
      Puppeteer.registerCustomQueryHandler('getByClass', {
        queryOne: (element, selector) => {
          return (element as Element).querySelector(`.${selector}`);
        },
      });
      const waitFor = page.waitForSelector('getByClass/foo').catch(err => {
        return err;
      });

      // Set the page content after the waitFor has been started.
      await page.setContent(
        html`<div id="not-foo"></div> <div class="foo">Foo1</div>`,
      );
      const element = await waitFor;

      if (element instanceof Error) {
        throw element;
      }

      expect(element).toBeDefined();
    });

    it('should wait correctly with waitForSelector on an element', async () => {
      const {page} = await getTestState();
      Puppeteer.registerCustomQueryHandler('getByClass', {
        queryOne: (element, selector) => {
          return (element as Element).querySelector(`.${selector}`);
        },
      });
      const waitFor = page.waitForSelector('getByClass/foo').catch(err => {
        return err;
      }) as Promise<ElementHandle<HTMLElement>>;

      // Set the page content after the waitFor has been started.
      await page.setContent(
        html`<div id="not-foo"></div>
          <div class="bar">bar2</div>
          <div class="foo">Foo1</div>`,
      );
      using element = (await waitFor)!;
      if (element instanceof Error) {
        throw element;
      }
      expect(element).toBeDefined();

      const innerWaitFor = element
        .waitForSelector('getByClass/bar')
        .catch(err => {
          return err;
        }) as Promise<ElementHandle<HTMLElement>>;

      await element.evaluate(el => {
        el.innerHTML = '<div class="bar">bar1</div>';
      });

      using element2 = (await innerWaitFor)!;
      if (element2 instanceof Error) {
        throw element2;
      }
      expect(element2).toBeDefined();
      expect(
        await element2.evaluate(el => {
          return el.innerText;
        }),
      ).toStrictEqual('bar1');
    });

    it('should work when both queryOne and queryAll are registered', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div id="not-foo"></div>
          <div class="foo"
            ><div
              id="nested-foo"
              class="foo"
            ></div
          ></div>
          <div class="foo baz">Foo2</div>`,
      );
      Puppeteer.registerCustomQueryHandler('getByClass', {
        queryOne: (element, selector) => {
          return (element as Element).querySelector(`.${selector}`);
        },
        queryAll: (element, selector) => {
          return [...(element as Element).querySelectorAll(`.${selector}`)];
        },
      });

      using element = (await page.$('getByClass/foo'))!;
      expect(element).toBeDefined();

      const elements = await page.$$('getByClass/foo');
      expect(elements).toHaveLength(3);
    });
    it('should eval when both queryOne and queryAll are registered', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div id="not-foo"></div>
          <div class="foo">text</div>
          <div class="foo baz">content</div>`,
      );
      Puppeteer.registerCustomQueryHandler('getByClass', {
        queryOne: (element, selector) => {
          return (element as Element).querySelector(`.${selector}`);
        },
        queryAll: (element, selector) => {
          return [...(element as Element).querySelectorAll(`.${selector}`)];
        },
      });

      const txtContent = await page.$eval('getByClass/foo', div => {
        return div.textContent;
      });
      expect(txtContent).toBe('text');

      const txtContents = await page.$$eval('getByClass/foo', divs => {
        return divs
          .map(d => {
            return d.textContent;
          })
          .join('');
      });
      expect(txtContents).toBe('textcontent');
    });

    it('should work with function shorthands', async () => {
      const {page} = await getTestState();
      await page.setContent(
        html`<div id="not-foo"></div> <div id="foo"></div>`,
      );

      Puppeteer.registerCustomQueryHandler('getById', {
        // This is a function shorthand
        queryOne(_element, selector) {
          return document.querySelector(`[id="${selector}"]`);
        },
      });

      using element = (await page.$(
        'getById/foo',
      )) as ElementHandle<HTMLDivElement>;
      expect(
        await page.evaluate(element => {
          return element.id;
        }, element),
      ).toBe('foo');
    });
  });

  describe('ElementHandle.toElement', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      await page.setContent(html`<div class="foo">Foo1</div>`);
      using element = await page.$('.foo');
      using div = await element?.toElement('div');
      expect(div).toBeDefined();
    });

    it('should work for SVG elements', async () => {
      const {page} = await getTestState();
      await page.setContent(html`
        <svg>
          <linearGradient></linearGradient>
        </svg>
      `);
      using svg = (await page.$('svg'))!;
      expect(await svg.toElement('svg')).toBe(svg);
      using gradient = (await page.$('linearGradient'))!;
      expect(await gradient.toElement('linearGradient')).toBe(gradient);
    });

    it('should throw if the tag name does not match', async () => {
      const {page} = await getTestState();
      await page.setContent(html`
        <div></div>
        <svg></svg>
      `);
      for (const selector of ['div', 'svg']) {
        using element = (await page.$(selector))!;
        await expect(element.toElement('path')).rejects.toThrow(
          'Element is not a(n) `path` element',
        );
      }
    });
  });

  describe('ElementHandle.dispose', () => {
    it('should dispose cached isolated handler', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<button>Click me!</button>`);

      using button = (await page.waitForSelector('button'))!;

      // Cache the handle on the isolated world
      await button.click();
      const spy = sinon.spy(button['isolatedHandle']!, 'dispose');
      await button.dispose();
      expect(button).toBeInstanceOf(ElementHandle);
      expect(spy.calledOnce).toBeTruthy();
      expect(button.disposed).toBeTruthy();
      expect(button['isolatedHandle']?.disposed).toBeTruthy();
    });
  });

  describe('ElementHandle[Symbol.dispose]', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      using handle = await page.evaluateHandle('document');
      const spy = sinon.spy(handle, disposeSymbol);
      {
        using _ = handle;
      }
      expect(handle).toBeInstanceOf(ElementHandle);
      expect(spy.calledOnce).toBeTruthy();
      expect(handle.disposed).toBeTruthy();
    });
  });

  describe('ElementHandle[Symbol.asyncDispose]', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      using handle = await page.evaluateHandle('document');
      const spy = sinon.spy(handle, asyncDisposeSymbol);
      {
        await using _ = handle;
      }
      expect(handle).toBeInstanceOf(ElementHandle);
      expect(spy.calledOnce).toBeTruthy();
      expect(handle.disposed).toBeTruthy();
    });
  });

  describe('ElementHandle.move', () => {
    it('should work', async () => {
      const {page} = await getTestState();
      using handle = await page.evaluateHandle('document');
      const spy = sinon.spy(handle, disposeSymbol);
      {
        using _ = handle;
        handle.move();
      }
      expect(handle).toBeInstanceOf(ElementHandle);
      expect(spy.calledOnce).toBeTruthy();
      expect(handle.disposed).toBeFalsy();
    });
  });
});
