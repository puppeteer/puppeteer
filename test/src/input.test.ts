/**
 * @license
 * Copyright 2017 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {getEventListeners} from 'node:events';
import path from 'node:path';

import expect from 'expect';
import {TimeoutError} from 'puppeteer';
import {CdpPage} from 'puppeteer-core/internal/cdp/Page.js';
import {TargetCloseError} from 'puppeteer-core/internal/common/Errors.js';
import sinon from 'sinon';

import {getTestState, setupTestBrowserHooks} from './mocha-utils.js';
import {html} from './utils.js';

const FILE_TO_UPLOAD = path.join(
  import.meta.dirname,
  '/../assets/file-to-upload.txt',
);

describe('input tests', function () {
  setupTestBrowserHooks();

  describe('ElementHandle.uploadFile', function () {
    it('should upload the file', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/fileupload.html');
      using input = (await page.$('input'))!;
      await input.evaluate(e => {
        (globalThis as any)._inputEvents = [];
        e.addEventListener('change', ev => {
          return (globalThis as any)._inputEvents.push(ev.type);
        });
        e.addEventListener('input', ev => {
          return (globalThis as any)._inputEvents.push(ev.type);
        });
      });

      const file = path.relative(process.cwd(), FILE_TO_UPLOAD);
      await input.uploadFile(file);

      expect(
        await input.evaluate(e => {
          return e.files?.[0]?.name;
        }),
      ).toBe('file-to-upload.txt');
      expect(
        await input.evaluate(e => {
          return e.files?.[0]?.type;
        }),
      ).toBe('text/plain');
      expect(
        await page.evaluate(() => {
          return (globalThis as any)._inputEvents;
        }),
      ).toEqual(['input', 'change']);
    });

    it('should read the file', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.PREFIX + '/input/fileupload.html');
      using input = (await page.$('input'))!;
      await input.evaluate(e => {
        (globalThis as any)._inputEvents = [];
        e.addEventListener('change', ev => {
          return (globalThis as any)._inputEvents.push(ev.type);
        });
        e.addEventListener('input', ev => {
          return (globalThis as any)._inputEvents.push(ev.type);
        });
      });

      const file = path.relative(process.cwd(), FILE_TO_UPLOAD);
      await input.uploadFile(file);

      expect(
        await input.evaluate(e => {
          const file = e.files?.[0];
          if (!file) {
            throw new Error('No file found');
          }

          const reader = new FileReader();
          const promise = new Promise(fulfill => {
            reader.addEventListener('load', fulfill);
          });
          reader.readAsText(file);

          return promise.then(() => {
            return reader.result;
          });
        }),
      ).toBe('contents of the file');
    });
  });

  describe('Page.waitForFileChooser', function () {
    it('should work when file input is attached to DOM', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.click('input'),
      ]);
      expect(chooser).toBeTruthy();
    });
    it('should work when file input is in an iframe', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<iframe srcdoc="<input type='file' />"></iframe>`,
      );
      const frame = page.frames()[1]!;
      await frame.waitForSelector('input');
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        frame.click('input'),
      ]);
      await chooser.accept([FILE_TO_UPLOAD]);
      expect(
        await frame.$eval('input', input => {
          return input.files!.length;
        }),
      ).toBe(1);
    });
    it('should work when file input is not attached to DOM', async () => {
      const {page} = await getTestState();

      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.evaluate(() => {
          const el = document.createElement('input');
          el.type = 'file';
          el.click();
        }),
      ]);
      expect(chooser).toBeTruthy();
    });
    it('should respect timeout', async () => {
      const {page} = await getTestState();

      let error!: Error;
      await page.waitForFileChooser({timeout: 1}).catch(error_ => {
        return (error = error_);
      });
      expect(error).toBeInstanceOf(TimeoutError);
    });
    it('should respect default timeout when there is no custom timeout', async () => {
      const {page} = await getTestState();

      page.setDefaultTimeout(1);
      let error!: Error;
      await page.waitForFileChooser().catch(error_ => {
        return (error = error_);
      });
      expect(error).toBeInstanceOf(TimeoutError);
    });
    it('should prioritize exact timeout over default timeout', async () => {
      const {page} = await getTestState();

      page.setDefaultTimeout(0);
      let error!: Error;
      await page.waitForFileChooser({timeout: 1}).catch(error_ => {
        return (error = error_);
      });
      expect(error).toBeInstanceOf(TimeoutError);
    });
    it('should work with no timeout', async () => {
      const {page} = await getTestState();

      const [chooser] = await Promise.all([
        page.waitForFileChooser({timeout: 0}),
        page.evaluate(() => {
          return setTimeout(() => {
            const el = document.createElement('input');
            el.type = 'file';
            el.click();
          }, 50);
        }),
      ]);
      expect(chooser).toBeTruthy();
    });
    it('should return the same file chooser when there are many watchdogs simultaneously', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const [fileChooser1, fileChooser2] = await Promise.all([
        page.waitForFileChooser(),
        page.waitForFileChooser(),
        page.$eval('input', input => {
          return input.click();
        }),
      ]);
      expect(fileChooser1 === fileChooser2).toBe(true);
    });

    it('should reject concurrent waits on page close and remove listeners', async () => {
      const {page} = await getTestState();
      const controller = new AbortController();
      const waits = [1, 2].map(() => {
        return page.waitForFileChooser({timeout: 0, signal: controller.signal});
      });
      const results = Promise.allSettled(waits);
      const watchdog = setTimeout(() => {
        return controller.abort();
      }, 2_000);
      try {
        await page.evaluate(() => {
          return 1;
        });
        await page.close();
        const outcomes = await results;
        for (const outcome of outcomes) {
          expect(outcome.status).toBe('rejected');
          if (outcome.status === 'rejected') {
            expect(outcome.reason).toBeInstanceOf(TargetCloseError);
          }
        }
        expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      } finally {
        clearTimeout(watchdog);
        controller.abort();
      }
    });

    it('should preserve the first outcome when abort and close race', async () => {
      const {page} = await getTestState();
      const first = new AbortController();
      const second = new AbortController();
      const reason = new Error('aborted first');
      const aborted = page.waitForFileChooser({
        timeout: 0,
        signal: first.signal,
      });
      const closed = page.waitForFileChooser({
        timeout: 0,
        signal: second.signal,
      });
      const outcomes = Promise.allSettled([aborted, closed]);
      await page.evaluate(() => {
        return 1;
      });
      first.abort(reason);
      page.once('close', () => {
        return second.abort(new Error('aborted after close'));
      });
      await page.close();
      const [a, b] = await outcomes;
      expect(a).toEqual({status: 'rejected', reason});
      expect(b?.status).toBe('rejected');
      if (b?.status === 'rejected') {
        expect(b.reason).toBeInstanceOf(TargetCloseError);
      }
    });

    it('should preserve abort when enabling interception fails later', async function () {
      const {page} = await getTestState();
      if (!(page instanceof CdpPage)) {
        this.skip();
      }
      let rejectEnable!: (error: Error) => void;
      const enable = new Promise<void>((_resolve, reject) => {
        rejectEnable = reject;
      });
      const send = sinon.stub(page._client(), 'send').callThrough();
      send
        .withArgs('Page.setInterceptFileChooserDialog', {enabled: true})
        .returns(enable as never);
      const controller = new AbortController();
      const reason = new Error('abort first');
      const result = page.waitForFileChooser({signal: controller.signal});
      const outcome = Promise.allSettled([result]);
      controller.abort(reason);
      rejectEnable(new Error('enable failed'));
      expect((await outcome)[0]).toEqual({status: 'rejected', reason});
    });

    it('should reject immediately when the signal is already aborted', async () => {
      const {page} = await getTestState();

      await expect(
        page.waitForFileChooser({signal: AbortSignal.abort(), timeout: 1000}),
      ).rejects.toThrow(/aborted/);
    });
    it('should be able to abort', async () => {
      const {page} = await getTestState();

      const abortController = new AbortController();
      const task = page.waitForFileChooser({signal: abortController.signal});

      abortController.abort();
      await expect(task).rejects.toThrow(/aborted/);
    });
    it('should remove the abort listener once the wait settles', async () => {
      const {page} = await getTestState();

      const abortController = new AbortController();
      await expect(
        page.waitForFileChooser({
          signal: abortController.signal,
          timeout: 1,
        }),
      ).rejects.toThrow(TimeoutError);

      expect(getEventListeners(abortController.signal, 'abort')).toHaveLength(
        0,
      );
    });

    it('should not throw unhandled rejection when file picker is opened without an input element', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.EMPTY_PAGE);
      await page.setContent(
        html`<button
          onclick="window.showOpenFilePicker?.().catch(() => {})"
        ></button>`,
      );

      const unhandledRejections: unknown[] = [];
      const onUnhandledRejection = (reason: unknown) => {
        unhandledRejections.push(reason);
      };
      process.on('unhandledRejection', onUnhandledRejection);
      try {
        await expect(
          Promise.all([
            page.waitForFileChooser({timeout: 200}),
            page.click('button'),
          ]),
        ).rejects.toThrow(TimeoutError);
        expect(unhandledRejections).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandledRejection);
      }
    });

    it('should stop intercepting file choosers when no longer waiting', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const client = (page as CdpPage)._client();
      let fileChooserOpenedEvents = 0;
      const onFileChooserOpened = () => {
        fileChooserOpenedEvents++;
      };
      client.on('Page.fileChooserOpened', onFileChooserOpened);
      try {
        const [chooser] = await Promise.all([
          page.waitForFileChooser(),
          page.click('input'),
        ]);
        await chooser.accept([FILE_TO_UPLOAD]);
        expect(fileChooserOpenedEvents).toBe(1);

        // Nobody is waiting, so this file chooser must not be intercepted.
        await page.click('input');

        // Events arrive in order, so an intercepted file chooser from the click
        // above would be reported before this one.
        await Promise.all([page.waitForFileChooser(), page.click('input')]);
        expect(fileChooserOpenedEvents).toBe(2);
      } finally {
        client.off('Page.fileChooserOpened', onFileChooserOpened);
      }
    });

    it('should stop intercepting file choosers after a timeout', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const client = (page as CdpPage)._client();
      let fileChooserOpenedEvents = 0;
      const onFileChooserOpened = () => {
        fileChooserOpenedEvents++;
      };
      client.on('Page.fileChooserOpened', onFileChooserOpened);
      try {
        await expect(page.waitForFileChooser({timeout: 1})).rejects.toThrow(
          TimeoutError,
        );

        // Nobody is waiting, so this file chooser must not be intercepted.
        await page.click('input');

        // Events arrive in order, so an intercepted file chooser from the click
        // above would be reported before this one.
        await Promise.all([page.waitForFileChooser(), page.click('input')]);
        expect(fileChooserOpenedEvents).toBe(1);
      } finally {
        client.off('Page.fileChooserOpened', onFileChooserOpened);
      }
    });
  });

  describe('FileChooser.accept', function () {
    it('should accept single file', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<input
          type="file"
          oninput="javascript:console.timeStamp()"
        />`,
      );
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.click('input'),
      ]);
      await Promise.all([chooser.accept([FILE_TO_UPLOAD])]);
      expect(
        await page.$eval('input', input => {
          return input.files!.length;
        }),
      ).toBe(1);
      expect(
        await page.$eval('input', input => {
          return input.files![0]!.name;
        }),
      ).toBe('file-to-upload.txt');
    });
    it('should be able to read selected file', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      void page.waitForFileChooser().then(chooser => {
        return chooser.accept([FILE_TO_UPLOAD]);
      });
      expect(
        await page.$eval('input', async pick => {
          pick.click();
          await new Promise(x => {
            return (pick.oninput = x);
          });
          const reader = new FileReader();
          const promise = new Promise(fulfill => {
            return (reader.onload = fulfill);
          });
          reader.readAsText(pick.files![0]!);
          return await promise.then(() => {
            return reader.result;
          });
        }),
      ).toBe('contents of the file');
    });
    it('should be able to reset selected files with empty file list', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      void page.waitForFileChooser().then(chooser => {
        return chooser.accept([FILE_TO_UPLOAD]);
      });
      expect(
        await page.$eval('input', async pick => {
          pick.click();
          await new Promise(x => {
            return (pick.oninput = x);
          });
          return pick.files!.length;
        }),
      ).toBe(1);
      void page.waitForFileChooser().then(chooser => {
        return chooser.accept([]);
      });
      expect(
        await page.$eval('input', async pick => {
          pick.click();
          await new Promise(x => {
            return (pick.oninput = x);
          });
          return pick.files!.length;
        }),
      ).toBe(0);
    });
    it('should not accept multiple files for single-file input', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.click('input'),
      ]);
      let error!: Error;
      await chooser
        .accept([
          path.relative(
            process.cwd(),
            import.meta.dirname + '/../assets/file-to-upload.txt',
          ),
          path.relative(
            process.cwd(),
            import.meta.dirname + '/../assets/pptr.png',
          ),
        ])
        .catch(error_ => {
          return (error = error_);
        });
      expect(error).not.toBe(null);
    });
    it('should succeed even for non-existent files', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.click('input'),
      ]);
      let error!: Error;
      await chooser.accept(['file-does-not-exist.txt']).catch(error_ => {
        return (error = error_);
      });
      expect(error).toBeUndefined();
    });
    it('should error on read of non-existent files', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      void page.waitForFileChooser().then(chooser => {
        return chooser.accept(['file-does-not-exist.txt']);
      });
      expect(
        await page.$eval('input', async pick => {
          pick.click();
          await new Promise(x => {
            return (pick.oninput = x);
          });
          const reader = new FileReader();
          const promise = new Promise(fulfill => {
            return (reader.onerror = fulfill);
          });
          reader.readAsText(pick.files![0]!);
          return await promise.then(() => {
            return false;
          });
        }),
      ).toBeFalsy();
    });
    it('should fail when accepting file chooser twice', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const [fileChooser] = await Promise.all([
        page.waitForFileChooser(),
        page.$eval('input', input => {
          return input.click();
        }),
      ]);
      await fileChooser.accept([]);
      let error!: Error;
      await fileChooser.accept([]).catch(error_ => {
        return (error = error_);
      });
      expect(error.message).toBe(
        'Cannot accept FileChooser which is already handled!',
      );
    });
  });

  describe('FileChooser.cancel', function () {
    it('should cancel dialog', async () => {
      const {page} = await getTestState();

      // Consider file chooser canceled if we can summon another one.
      // There's no reliable way in WebPlatform to see that FileChooser was
      // canceled.
      await page.setContent(html`<input type="file" />`);
      const [fileChooser1] = await Promise.all([
        page.waitForFileChooser(),
        page.$eval('input', input => {
          return input.click();
        }),
      ]);
      await fileChooser1.cancel();
      // If this resolves, than we successfully canceled file chooser.
      await Promise.all([
        page.waitForFileChooser(),
        page.$eval('input', input => {
          return input.click();
        }),
      ]);
    });
    it('should fail when canceling file chooser twice', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const [fileChooser] = await Promise.all([
        page.waitForFileChooser(),
        page.$eval('input', input => {
          return input.click();
        }),
      ]);
      await fileChooser.cancel();
      let error!: Error;

      try {
        await fileChooser.cancel();
      } catch (error_) {
        error = error_ as Error;
      }

      expect(error.message).toBe(
        'Cannot cancel FileChooser which is already handled!',
      );
    });
  });

  describe('FileChooser.isMultiple', () => {
    it('should work for single file pick', async () => {
      const {page} = await getTestState();

      await page.setContent(html`<input type="file" />`);
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.click('input'),
      ]);
      expect(chooser.isMultiple()).toBe(false);
    });
    it('should work for "multiple"', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<input
          multiple
          type="file"
        />`,
      );
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.click('input'),
      ]);
      expect(chooser.isMultiple()).toBe(true);
    });
    it('should work for "webkitdirectory"', async () => {
      const {page} = await getTestState();

      await page.setContent(
        html`<input
          multiple
          webkitdirectory
          type="file"
        />`,
      );
      const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.click('input'),
      ]);
      expect(chooser.isMultiple()).toBe(true);
    });
  });
});
