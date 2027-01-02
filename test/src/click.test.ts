/**
 * @license
 * Copyright 2018 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import expect from 'expect';
import {ElementCoveredError, KnownDevices} from 'puppeteer';
import type {Frame} from 'puppeteer-core/internal/api/Frame.js';

import {getTestState, setupTestBrowserHooks} from './mocha-utils.js';
import {attachFrame, html, htmlRaw, waitEvent} from './utils.js';

describe('Page.click', function () {
  setupTestBrowserHooks();

  it('should click a fixed element in quirks mode', async () => {
    const {page} = await getTestState();

    await page.setContent(htmlRaw`
      <p>text</p>
      <button
        style="position: fixed; bottom: 10px; right: 10px"
        onclick="globalThis.result = 'Clicked'"
      >
        Click
      </button>
    `);
    expect(
      await page.evaluate(() => {
        return document.compatMode;
      }),
    ).toBe('BackCompat');
    await page.click('button');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should click an element in a fixed iframe of a quirks mode page', async () => {
    const {page, server} = await getTestState();

    await page.setContent(htmlRaw`
      <style>
        iframe {
          position: fixed;
          bottom: 10px;
          left: 10px;
        }
      </style>
      <p>text</p>
    `);
    const frame = await attachFrame(
      page,
      'frame1',
      server.PREFIX + '/input/button.html',
    );
    await frame.click('button');
    expect(
      await frame.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should click the button', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/button.html');
    await page.click('button');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should click svg', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <svg
        height="100"
        width="100"
      >
        <circle
          onclick="javascript:window.__CLICKED=42"
          cx="50"
          cy="50"
          r="40"
          stroke="black"
          stroke-width="3"
          fill="red"
        />
      </svg>
    `);
    await page.click('circle');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).__CLICKED;
      }),
    ).toBe(42);
  });
  it('should click the button if window.Node is removed', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/button.html');
    await page.evaluate(() => {
      // @ts-expect-error Expected.
      return delete window.Node;
    });
    await page.click('button');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  // @see https://github.com/puppeteer/puppeteer/issues/4281
  it('should click on a span with an inline element inside', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <style>
        span::before {
          content: 'q';
        }
      </style>
      <span onclick="javascript:window.CLICKED=42"></span>
    `);
    await page.click('span');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).CLICKED;
      }),
    ).toBe(42);
  });
  it('should not throw UnhandledPromiseRejection when page closes', async () => {
    const {page} = await getTestState();

    const newPage = await page.browser().newPage();
    await Promise.all([newPage.close(), newPage.mouse.click(1, 2)]).catch(
      () => {},
    );
  });
  it('should click the button after navigation', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/button.html');
    await page.click('button');
    await page.goto(server.PREFIX + '/input/button.html');
    await page.click('button');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should click with disabled javascript', async () => {
    const {page, server} = await getTestState();

    await page.setJavaScriptEnabled(false);
    await page.goto(server.PREFIX + '/wrappedlink.html');
    await Promise.all([page.click('a'), page.waitForNavigation()]);
    expect(page.url()).toBe(server.PREFIX + '/wrappedlink.html#clicked');
  });
  it('should scroll and click with disabled javascript', async () => {
    const {page, server} = await getTestState();

    await page.setJavaScriptEnabled(false);
    await page.goto(server.PREFIX + '/wrappedlink.html');
    using body = await page.waitForSelector('body');
    await body!.evaluate(el => {
      el.style.paddingTop = '3000px';
    });
    await Promise.all([page.click('a'), page.waitForNavigation()]);
    expect(page.url()).toBe(server.PREFIX + '/wrappedlink.html#clicked');
  });
  it('should click when one of inline box children is outside of viewport', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <style>
        i {
          position: absolute;
          top: -1000px;
        }
      </style>
      <span onclick="javascript:window.CLICKED = 42;"
        ><i>woof</i><b>doggo</b></span
      >
    `);
    await page.click('span');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).CLICKED;
      }),
    ).toBe(42);
  });
  it('should select the text by triple clicking', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/textarea.html');
    await page.focus('textarea');
    const text =
      "This is the text that we are going to try to select. Let's see how it goes.";
    await page.keyboard.type(text);
    await page.evaluate(() => {
      (window as any).clicks = [];
      window.addEventListener('click', event => {
        return (window as any).clicks.push(event.detail);
      });
    });
    await page.click('textarea', {count: 3});
    expect(
      await page.evaluate(() => {
        return (window as any).clicks;
      }),
    ).toMatchObject({0: 1, 1: 2, 2: 3});
    expect(
      await page.evaluate(() => {
        const textarea = document.querySelector('textarea');
        return textarea!.value.substring(
          textarea!.selectionStart,
          textarea!.selectionEnd,
        );
      }),
    ).toBe(text);
  });
  it('should click offscreen buttons', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/offscreenbuttons.html');
    const messages: string[] = [];
    page.on('console', msg => {
      if (msg.type() === 'log') {
        return messages.push(msg.text());
      }
      return;
    });
    for (let i = 0; i < 11; ++i) {
      // We might've scrolled to click a button - reset to (0, 0).
      await page.evaluate(() => {
        return window.scrollTo(0, 0);
      });
      // The console event can arrive after the click resolves.
      await Promise.all([
        waitEvent(page, 'console', msg => {
          return msg.text() === `button #${i} clicked`;
        }),
        page.click(`#btn${i}`),
      ]);
    }
    expect(messages).toEqual([
      'button #0 clicked',
      'button #1 clicked',
      'button #2 clicked',
      'button #3 clicked',
      'button #4 clicked',
      'button #5 clicked',
      'button #6 clicked',
      'button #7 clicked',
      'button #8 clicked',
      'button #9 clicked',
      'button #10 clicked',
    ]);
  });

  it('should click half-offscreen elements', async () => {
    const {page} = await getTestState();

    await page.setContent(
      html`<!DOCTYPE html>
        <style>
          body {
            overflow: hidden;
          }
          #target {
            width: 200px;
            height: 200px;
            background: red;
            position: fixed;
            left: -150px;
            top: -150px;
          }
        </style>
        <div
          id="target"
          onclick="window.CLICKED=true;"
        ></div>`,
    );
    await page.click('#target');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).CLICKED;
      }),
    ).toBe(true);
    using element = await page.locator('#target').waitHandle();
    expect(await element.boundingBox()).toStrictEqual({
      height: 200,
      width: 200,
      x: -150,
      y: -150,
    });
    expect(await element.clickablePoint()).toStrictEqual({
      x: 25,
      y: 25,
    });
  });

  it('should click wrapped links', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/wrappedlink.html');
    await page.click('a');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).__clicked;
      }),
    ).toBe(true);
  });

  it('should click on checkbox input and toggle', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/checkbox.html');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.check;
      }),
    ).toBe(null);
    await page.click('input#agree');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.check;
      }),
    ).toBe(true);
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.events;
      }),
    ).toEqual([
      'mouseover',
      'mouseenter',
      'mousemove',
      'mousedown',
      'mouseup',
      'click',
      'input',
      'change',
    ]);
    await page.click('input#agree');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.check;
      }),
    ).toBe(false);
  });

  it('should click on checkbox label and toggle', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/checkbox.html');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.check;
      }),
    ).toBe(null);
    await page.click('label[for="agree"]');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.check;
      }),
    ).toBe(true);
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.events;
      }),
    ).toEqual(['click', 'input', 'change']);
    await page.click('label[for="agree"]');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result.check;
      }),
    ).toBe(false);
  });

  it('should fail to click a missing button', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/button.html');
    let error!: Error;
    await page.click('button.does-not-exist').catch(error_ => {
      return (error = error_);
    });
    expect(error.message).toBe(
      'No element found for selector: button.does-not-exist',
    );
  });
  // @see https://github.com/puppeteer/puppeteer/issues/161
  it('should not hang with touch-enabled viewports', async () => {
    const {page} = await getTestState();

    await page.setViewport(KnownDevices['iPhone 6'].viewport);
    await page.mouse.down();
    await page.mouse.move(100, 10);
    await page.mouse.up();
  });
  it('should scroll and click the button', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/scrollable.html');
    await page.click('#button-5');
    expect(
      await page.evaluate(() => {
        return document.querySelector('#button-5')!.textContent;
      }),
    ).toBe('clicked');
    await page.click('#button-80');
    expect(
      await page.evaluate(() => {
        return document.querySelector('#button-80')!.textContent;
      }),
    ).toBe('clicked');
  });
  it('should scroll the element into view when a sticky element covers it', async () => {
    const {page} = await getTestState();

    await page.setViewport({width: 800, height: 400});
    await page.setContent(html`
      <style>
        body {
          margin: 0;
          height: 3000px;
        }
        #sticky {
          position: sticky;
          top: 0;
          height: 100px;
        }
        #spacer {
          height: 430px;
        }
        #target {
          display: block;
          margin-left: 50px;
          width: 120px;
          height: 40px;
        }
      </style>
      <div id="sticky">sticky header</div>
      <div id="spacer"></div>
      <button id="target">target</button>
      <script>
        window.clicked = [];
        document.addEventListener(
          'click',
          event => {
            window.clicked.push(event.target.id);
          },
          true,
        );
      </script>
    `);
    // The button is fully inside the viewport, but behind the sticky header.
    await page.evaluate(() => {
      window.scrollTo(0, 500);
    });
    expect(
      await page.evaluate(() => {
        return document.querySelector('#target')!.getBoundingClientRect().top;
      }),
    ).toBe(30);

    await page.click('#target');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).clicked;
      }),
    ).toEqual(['target']);
  });
  it('should not scroll when the element is not covered', async () => {
    const {page} = await getTestState();

    await page.setViewport({width: 800, height: 400});
    await page.setContent(html`
      <style>
        body {
          margin: 0;
          height: 3000px;
        }
        #target {
          position: absolute;
          top: 300px;
          left: 50px;
          width: 120px;
          height: 40px;
        }
      </style>
      <button id="target">target</button>
    `);
    await page.click('#target');
    expect(
      await page.evaluate(() => {
        return window.scrollY;
      }),
    ).toBe(0);
  });
  it('should throw when the element is still covered after scrolling', async () => {
    const {page} = await getTestState();

    await page.setViewport({width: 800, height: 400});
    await page.setContent(html`
      <style>
        body {
          margin: 0;
        }
        #overlay {
          position: fixed;
          inset: 0;
        }
        #target {
          position: absolute;
          top: 200px;
          left: 50px;
          width: 120px;
          height: 40px;
        }
      </style>
      <button id="target">target</button>
      <div id="overlay"></div>
      <script>
        window.clicked = [];
        document.addEventListener(
          'click',
          event => {
            window.clicked.push(event.target.id);
          },
          true,
        );
      </script>
    `);
    const error = await page.click('#target').catch(error_ => {
      return error_;
    });
    expect(error).toBeInstanceOf(ElementCoveredError);
    expect(error.message).toBe(
      'Node is covered by <div#overlay> at the click point',
    );
    expect(
      await page.evaluate(() => {
        return (globalThis as any).clicked;
      }),
    ).toEqual([]);
  });
  it('should reject a click intercepted by a fixed overlay on an ancestor', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <style>
        #container::after {
          content: '';
          position: fixed;
          inset: 0 0 auto;
          height: 54px;
          z-index: 1;
        }
        #target {
          position: absolute;
          top: 14px;
          left: 86px;
          width: 83px;
          height: 42px;
        }
      </style>
      <div id="container">
        <button id="target">Save</button>
      </div>
      <script>
        document.addEventListener('click', event => {
          document.title = event.target.id;
        });
      </script>
    `);

    const initialTitle = await page.title();
    const error = await page.click('#target').catch((error: unknown) => {
      return error;
    });
    expect(await page.title()).toBe(initialTitle);
    expect(error).toEqual(
      new Error('Node is covered by <div#container> at the click point'),
    );

    await page.click('#target', {checkCoverage: false});
    expect(await page.title()).toBe('container');

    await page.$eval('#container', element => {
      element.removeAttribute('id');
    });
    await page.locator('#target').click();
    expect(await page.title()).toBe('target');
  });
  it('should click a checkbox that is covered by an element in its label', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <style>
        label {
          position: relative;
          display: inline-block;
          width: 60px;
          height: 30px;
        }
        input {
          position: absolute;
          inset: 0;
          opacity: 0;
          margin: 0;
        }
        span {
          position: absolute;
          inset: 0;
        }
      </style>
      <label
        ><input
          id="checkbox"
          type="checkbox" /><span></span
      ></label>
    `);
    await page.click('#checkbox');
    expect(
      await page.$eval('#checkbox', element => {
        return (element as HTMLInputElement).checked;
      }),
    ).toBe(true);
  });
  it('should check the click point given by the offset', async () => {
    const {page} = await getTestState();

    await page.setViewport({width: 800, height: 400});
    await page.setContent(html`
      <style>
        body {
          margin: 0;
          height: 3000px;
        }
        #target {
          position: absolute;
          top: 200px;
          left: 50px;
          width: 200px;
          height: 40px;
        }
        #overlay {
          position: absolute;
          top: 200px;
          left: 140px;
          width: 120px;
          height: 40px;
        }
      </style>
      <button id="target">target</button>
      <div id="overlay"></div>
      <script>
        window.clicked = [];
        document.addEventListener(
          'click',
          event => {
            window.clicked.push(event.target.id);
          },
          true,
        );
      </script>
    `);
    await using handle = await page.$('#target');
    await handle!.click({offset: {x: 10, y: 10}});
    expect(
      await page.evaluate(() => {
        return (globalThis as any).clicked;
      }),
    ).toEqual(['target']);
    const error = await handle!.click().catch(error_ => {
      return error_;
    });
    expect(error).toBeInstanceOf(ElementCoveredError);
    expect(error.message).toBe(
      'Node is covered by <div#overlay> at the click point',
    );
  });
  describe('with an offset in an element that is larger than the viewport', () => {
    const offsets = [
      {x: 1500, y: 1400},
      {x: 50, y: 60},
      {x: 2950, y: 2940},
    ];
    const canvas = `
      <style>
        html {
          scroll-behavior: smooth;
        }
        body {
          margin: 0;
        }
      </style>
      <canvas
        width="3000"
        height="3000"
        style="display: block"
      ></canvas>
      <script>
        window.clicks = [];
        document.querySelector('canvas').addEventListener('click', event => {
          window.clicks.push({x: event.offsetX, y: event.offsetY});
        });
      </script>
    `;
    const getClicks = async (frame: Frame) => {
      return await frame.evaluate(() => {
        return (globalThis as any).clicks;
      });
    };

    it('should click the offset', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      for (const checkCoverage of [true, false]) {
        await page.setContent(html`${canvas}`);
        for (const offset of offsets) {
          await page.click('canvas', {offset, checkCoverage});
        }
        expect(await getClicks(page.mainFrame())).toEqual(offsets);
      }
    });

    it('should click the offset in the root element', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      const offset = {x: 50, y: 2000};
      await page.setContent(html`${canvas}`);
      await page.click('html', {offset});
      expect(await getClicks(page.mainFrame())).toEqual([offset]);

      await page.setContent(htmlRaw`${canvas}`);
      await page.click('html', {offset});
      expect(await getClicks(page.mainFrame())).toEqual([offset]);
    });

    it('should click a link that has more lines than the viewport', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <style>
          body {
            margin: 0;
            font: 16px/20px monospace;
          }
        </style>
        <a>${'line<br />'.repeat(300)}</a>
      `);
      await page.$eval('a', link => {
        (globalThis as any).clicks = [];
        link.addEventListener('click', () => {
          (globalThis as any).clicks.push('link');
        });
        window.scrollTo(0, 2015);
      });
      await page.click('a', {offset: {x: 10, y: 2}});
      expect(await getClicks(page.mainFrame())).toEqual(['link']);
    });

    it('should not scroll if the offset is visible', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`${canvas}`);
      const getScroll = async () => {
        return await page.evaluate(() => {
          return [window.scrollX, window.scrollY];
        });
      };
      await page.click('canvas', {offset: {x: 1500, y: 1400}});
      const scroll = await getScroll();
      await page.click('canvas', {offset: {x: 1600, y: 1500}});
      expect(await getScroll()).toEqual(scroll);
    });

    it('should click the offset in a scaled iframe', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <iframe
          style="width: 3000px; height: 3000px; border: 50px solid; transform: scale(1, 0.5); transform-origin: 0 0"
        ></iframe>
      `);
      const frame = page.frames()[1]!;
      await frame.setContent(html`${canvas}`);
      for (const {x, y} of offsets) {
        await frame.click('canvas', {offset: {x, y: y * 0.5}});
      }
      expect(await getClicks(frame)).toEqual(offsets);
    });

    it('should click the offset in a scroll container', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <div style="height: 300px"></div>
        <div style="width: 300px; height: 400px; overflow: auto">${canvas}</div>
      `);
      for (const offset of offsets) {
        await page.click('canvas', {offset});
      }
      expect(await getClicks(page.mainFrame())).toEqual(offsets);
    });

    it('should click the offset in a scaled scroll container', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <div
          style="width: 200px; height: 200px; overflow: auto; transform: scale(2); transform-origin: 0 0"
        >
          ${canvas}
        </div>
      `);
      for (const {x, y} of offsets) {
        await page.click('canvas', {offset: {x: x * 2, y: y * 2}});
      }
      expect(await getClicks(page.mainFrame())).toEqual(offsets);
    });

    it('should click the offset in a slotted element', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`<div id="host">${canvas}</div>`);
      await page.$eval('#host', host => {
        host.attachShadow({mode: 'open'}).innerHTML =
          '<div style="width: 300px; height: 400px; overflow: auto"><slot></slot></div>';
      });
      for (const offset of offsets) {
        await page.click('canvas', {offset});
      }
      expect(await getClicks(page.mainFrame())).toEqual(offsets);
    });

    it('should click the offset if it is covered by a sticky header', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <div
          style="position: fixed; top: 0; width: 100%; height: 100px; background: red"
        ></div>
        ${canvas}
      `);
      await page.evaluate(() => {
        window.scrollTo({top: 1000, behavior: 'instant'});
      });
      const offset = {x: 50, y: 1050};
      await page.click('canvas', {offset});
      expect(await getClicks(page.mainFrame())).toEqual([offset]);
    });

    it('should click the offset if the page is wider than the screen', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 375, height: 667, isMobile: true});
      await page.setContent(html`
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1"
        />
        <canvas
          width="1000"
          height="400"
          style="display: block"
        ></canvas>
      `);
      await page.$eval('canvas', canvas => {
        canvas.addEventListener('click', event => {
          (globalThis as any).clicks = [{x: event.offsetX, y: event.offsetY}];
        });
      });
      const offset = {x: 900, y: 60};
      await page.click('canvas', {offset});
      expect(await getClicks(page.mainFrame())).toEqual([offset]);
    });

    it('should click the offset if the center of the viewport is covered', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <div
          style="position: fixed; top: 0; width: 100%; height: 100px; background: red"
        ></div>
        <div
          style="position: fixed; top: 270px; left: 370px; width: 60px; height: 60px; background: blue"
        ></div>
        <button
          style="width: 300px; height: 300px; margin: 1000px 380px; border: 0"
        >
          Click
        </button>
      `);
      await page.$eval('button', button => {
        window.scrollTo(0, button.offsetTop - 50);
        button.addEventListener('click', event => {
          (globalThis as any).clicks = [{x: event.offsetX, y: event.offsetY}];
        });
      });
      const offset = {x: 20, y: 20};
      await page.click('button', {offset});
      expect(await getClicks(page.mainFrame())).toEqual([offset]);
    });

    it('should not scroll for an offset outside of the element', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <div
          id="menu"
          style="position: relative; width: 100px; height: 50px; margin: 500px 0 3000px"
        >
          <button
            style="position: absolute; top: 0; left: 120px; width: 50px; height: 50px"
          ></button>
        </div>
      `);
      await page.$eval('button', button => {
        button.addEventListener('click', () => {
          (globalThis as any).clicks = [window.scrollY];
        });
      });
      await page.click('#menu', {offset: {x: 140, y: 20}});
      expect(await getClicks(page.mainFrame())).toEqual([0]);
    });

    it('should click the visible part of a fixed element if the offset is not visible', async () => {
      const {page} = await getTestState();

      await page.setViewport({width: 800, height: 600});
      await page.setContent(html`
        <button
          style="position: fixed; top: -20px; left: -20px; width: 100px; height: 100px; border: 0"
        ></button>
        <div style="height: 5000px"></div>
      `);
      await page.$eval('button', button => {
        window.scrollTo(0, 1000);
        button.addEventListener('click', event => {
          (globalThis as any).clicks = [
            {x: event.clientX, y: event.clientY, scroll: window.scrollY},
          ];
        });
      });
      await page.click('button', {offset: {x: 10, y: 50}});
      expect(await getClicks(page.mainFrame())).toEqual([
        {x: 0, y: 30, scroll: 1000},
      ]);

      await page.evaluate(() => {
        const overlay = document.createElement('div');
        overlay.style = 'position: fixed; inset: 0';
        document.body.append(overlay);
      });
      await expect(
        page.click('button', {offset: {x: 10, y: 50}}),
      ).rejects.toThrow('Node is covered by <div> at the click point');
    });
  });
  it('should click an element that has slotted content in a shadow root', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <div id="host"><span id="slotted">slotted</span></div>
      <script>
        const shadowRoot = document.querySelector('#host').attachShadow({
          mode: 'open',
        });
        shadowRoot.innerHTML = '<button id="inner"><slot></slot></button>';
        window.clicked = [];
        shadowRoot.querySelector('#inner').addEventListener('click', () => {
          window.clicked.push('inner');
        });
      </script>
    `);
    await using handle = await page.evaluateHandle(() => {
      return document
        .querySelector('#host')!
        .shadowRoot!.querySelector('#inner')!;
    });
    await handle.asElement()!.click();
    expect(
      await page.evaluate(() => {
        return (globalThis as any).clicked;
      }),
    ).toEqual(['inner']);
  });
  it('should click a label that is covered by its control', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <style>
        label {
          position: absolute;
          top: 20px;
          left: 20px;
          width: 100px;
          height: 30px;
        }
        input {
          position: absolute;
          top: 20px;
          left: 20px;
          width: 100px;
          height: 30px;
          margin: 0;
          opacity: 0;
        }
      </style>
      <label for="checkbox">label</label>
      <input
        id="checkbox"
        type="checkbox"
      />
    `);
    await page.click('label');
    expect(
      await page.$eval('#checkbox', element => {
        return (element as HTMLInputElement).checked;
      }),
    ).toBe(true);
  });
  it('should click an element in an iframe that is clipped by the parent', async () => {
    const {page} = await getTestState();

    await page.setViewport({width: 400, height: 300});
    await page.setContent(html`
      <style>
        body {
          margin: 0;
        }
        iframe {
          position: absolute;
          top: 0;
          left: 0;
          width: 700px;
          height: 200px;
          border: 0;
        }
      </style>
      <iframe
        srcdoc='<style>body{margin:0}button{position:absolute;left:300px;top:50px;width:350px;height:40px}</style><button id="target" onclick="window.clicked=true">target</button>'
      ></iframe>
    `);
    const frame = page.frames()[1]!;
    await frame.waitForSelector('#target');
    await frame.click('#target');
    expect(
      await frame.evaluate(() => {
        return (globalThis as any).clicked;
      }),
    ).toBe(true);
  });
  it('should click an element that has slotted content in a closed shadow root', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <div id="host"><span id="slotted">slotted</span></div>
    `);
    await using handle = await page.evaluateHandle(() => {
      const host = document.querySelector('#host')!;
      const shadowRoot = host.attachShadow({mode: 'closed'});
      shadowRoot.innerHTML = '<button id="inner"><slot></slot></button>';
      const button = shadowRoot.querySelector('#inner')!;
      (globalThis as any).clicked = [];
      button.addEventListener('click', () => {
        (globalThis as any).clicked.push('inner');
      });
      return button;
    });
    await handle.asElement()!.click();
    expect(
      await page.evaluate(() => {
        return (globalThis as any).clicked;
      }),
    ).toEqual(['inner']);
  });
  it('should click an element in a label that is covered by the control', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <style>
        label {
          position: relative;
          display: block;
          width: 100px;
          height: 30px;
        }
        input {
          position: absolute;
          inset: 0;
          margin: 0;
          opacity: 0;
          z-index: 1;
        }
        #checkmark {
          position: absolute;
          inset: 0;
        }
      </style>
      <label>
        <input
          id="checkbox"
          type="checkbox"
        />
        <span id="checkmark"></span>
      </label>
    `);
    await page.click('#checkmark');
    expect(
      await page.$eval('#checkbox', element => {
        return (element as HTMLInputElement).checked;
      }),
    ).toBe(true);
  });
  it('should click a covered element when the covered check is turned off', async () => {
    const {page} = await getTestState();

    await page.setContent(html`
      <style>
        #overlay {
          position: absolute;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
        }
      </style>
      <button id="target">target</button>
      <div id="overlay"></div>
    `);
    await using button = (await page.$('#target'))!;
    await button.click({checkCoverage: false});
  });
  it('should double click the button', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/button.html');
    await page.evaluate(() => {
      (globalThis as any).double = false;
      const button = document.querySelector('button');
      button!.addEventListener('dblclick', () => {
        (globalThis as any).double = true;
      });
    });
    using button = (await page.$('button'))!;
    await button!.click({count: 2});
    expect(await page.evaluate('double')).toBe(true);
    expect(await page.evaluate('result')).toBe('Clicked');
  });
  it('should double multiple times', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/button.html');
    await page.evaluate(() => {
      (globalThis as any).count = 0;
      const button = document.querySelector('button');
      button!.addEventListener('dblclick', () => {
        (globalThis as any).count++;
      });
    });
    using button = (await page.$('button'))!;
    await button!.click({count: 2});
    await button!.click({count: 2});
    expect(await page.evaluate('count')).toBe(2);
  });
  it('should click a partially obscured button', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/button.html');
    await page.evaluate(() => {
      const button = document.querySelector('button');
      button!.textContent = 'Some really long text that will go offscreen';
      button!.style.position = 'absolute';
      button!.style.left = '368px';
    });
    await page.click('button');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should click a rotated button', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/rotatedButton.html');
    await page.click('button');
    expect(
      await page.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should fire contextmenu event on right click', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/scrollable.html');
    await page.click('#button-8', {button: 'right'});
    expect(
      await page.evaluate(() => {
        return document.querySelector('#button-8')!.textContent;
      }),
    ).toBe('context menu');
  });
  it('should fire aux event on middle click', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/scrollable.html');
    await page.click('#button-8', {button: 'middle'});
    expect(
      await page.evaluate(() => {
        return document.querySelector('#button-8')!.textContent;
      }),
    ).toBe('aux click');
  });
  it('should fire back click', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/scrollable.html');
    await page.click('#button-8', {button: 'back'});
    expect(
      await page.evaluate(() => {
        return document.querySelector('#button-8')!.textContent;
      }),
    ).toBe('back click');
  });
  it('should fire forward click', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.PREFIX + '/input/scrollable.html');
    await page.click('#button-8', {button: 'forward'});
    expect(
      await page.evaluate(() => {
        return document.querySelector('#button-8')!.textContent;
      }),
    ).toBe('forward click');
  });
  // @see https://github.com/puppeteer/puppeteer/issues/206
  it('should click links which cause navigation', async () => {
    const {page, server} = await getTestState();

    await page.setContent(html`<a href="${server.EMPTY_PAGE}">empty.html</a>`);
    // This await should not hang.
    await page.click('a');
  });
  it('should click the button inside an iframe', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.EMPTY_PAGE);
    await page.setContent(
      html`<div style="width:100px;height:100px">spacer</div>`,
    );
    await attachFrame(
      page,
      'button-test',
      server.PREFIX + '/input/button.html',
    );
    const frame = page.frames()[1];
    using button = await frame!.$('button');
    await button!.click();
    expect(
      await frame!.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should click the button inside a scaled iframe', async () => {
    const {page} = await getTestState();

    const srcdoc =
      "<button style='position: absolute; left: 100px; top: 100px; width: 50px; height: 50px' onclick='window.result = 1'></button>";
    for (const style of ['zoom: 2', 'transform: scale(1.5)']) {
      await page.setContent(
        html`<iframe
          style="${style}; width: 300px; height: 300px"
          srcdoc="${srcdoc}"
        ></iframe>`,
      );
      const frame = page.frames()[1]!;
      using button = (await frame.$('button'))!;
      await button.click();
      expect(
        await frame.evaluate(() => {
          return (globalThis as any).result;
        }),
      ).toBe(1);
    }
  });
  // @see https://github.com/puppeteer/puppeteer/issues/4110
  it('should click the button with fixed position inside an iframe', async () => {
    const {page, server} = await getTestState();

    await page.goto(server.EMPTY_PAGE);
    await page.setViewport({width: 500, height: 500});
    await page.setContent(
      html`<div style="width:100px;height:2000px">spacer</div>`,
    );
    await attachFrame(
      page,
      'button-test',
      server.CROSS_PROCESS_PREFIX + '/input/button.html',
    );
    const frame = page.frames()[1];
    await frame!.$eval('button', button => {
      return button.style.setProperty('position', 'fixed');
    });
    await frame!.click('button');
    expect(
      await frame!.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
  it('should click the button with deviceScaleFactor set', async () => {
    const {page, server} = await getTestState();

    await page.setViewport({width: 400, height: 400, deviceScaleFactor: 5});
    expect(
      await page.evaluate(() => {
        return window.devicePixelRatio;
      }),
    ).toBe(5);
    await page.setContent(
      html`<div style="width:100px;height:100px">spacer</div>`,
    );
    await attachFrame(
      page,
      'button-test',
      server.PREFIX + '/input/button.html',
    );
    const frame = page.frames()[1];
    using button = await frame!.$('button');
    await button!.click();
    expect(
      await frame!.evaluate(() => {
        return (globalThis as any).result;
      }),
    ).toBe('Clicked');
  });
});
