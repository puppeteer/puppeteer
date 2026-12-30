/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';

import expect from 'expect';

import {getTestState, setupTestBrowserHooks} from './mocha-utils.js';
import {waitEvent} from './utils.js';

const parseStackTrace = (stack: string): string => {
  stack = stack.replace(new RegExp(import.meta.url, 'g'), '<filename>');
  stack = stack.replace(/<filename>:(\d+):(\d+)/g, '<filename>:<line>:<col>');
  stack = stack.replace(/<anonymous>:(\d+):(\d+)/g, '<anonymous>:<line>:<col>');
  return stack;
};

describe('Stack trace', function () {
  setupTestBrowserHooks();

  it('should work', async () => {
    const {page} = await getTestState();

    const error = (await page
      .evaluate(() => {
        throw new Error('Test');
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    expect(error.name).toEqual('Error');
    expect(error.message).toEqual('Test');
    assert(error.stack);

    expect(
      parseStackTrace(error.stack).split('\n    at ').slice(0, 2),
    ).toMatchObject({
      ...[
        'Error: Test',
        'evaluate (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
      ],
    });
  });

  it('should work with handles', async () => {
    const {page} = await getTestState();

    const error = (await page
      .evaluateHandle(() => {
        throw new Error('Test');
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    expect(error.name).toEqual('Error');
    expect(error.message).toEqual('Test');
    assert(error.stack);
    expect(
      parseStackTrace(error.stack).split('\n    at ').slice(0, 2),
    ).toMatchObject({
      ...[
        'Error: Test',
        'evaluateHandle (evaluateHandle at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
      ],
    });
  });

  it('should work with contiguous evaluation', async () => {
    const {page} = await getTestState();

    using thrower = await page.evaluateHandle(() => {
      return () => {
        throw new Error('Test');
      };
    });
    const error = (await thrower
      .evaluate(thrower => {
        thrower();
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    expect(error.name).toEqual('Error');
    expect(error.message).toEqual('Test');
    assert(error.stack);
    expect(
      parseStackTrace(error.stack).split('\n    at ').slice(0, 3),
    ).toMatchObject({
      ...[
        'Error: Test',
        'evaluateHandle (evaluateHandle at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
        'evaluate (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
      ],
    });
  });

  it('should work with nested function calls', async () => {
    const {page} = await getTestState();

    const error = (await page
      .evaluate(() => {
        function a() {
          throw new Error('Test');
        }
        function b() {
          a();
        }
        function c() {
          b();
        }
        function d() {
          c();
        }
        d();
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    expect(error.name).toEqual('Error');
    expect(error.message).toEqual('Test');
    assert(error.stack);
    expect(
      parseStackTrace(error.stack).split('\n    at ').slice(0, 6),
    ).toMatchObject({
      ...[
        'Error: Test',
        'a (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
        'b (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
        'c (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
        'd (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
        'evaluate (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
      ],
    });
  });

  it('should not include built-in functions in the message', async () => {
    const {page} = await getTestState();

    const error = (await page
      .evaluate(() => {
        [1].forEach(() => {
          throw new Error('Test\nwith two lines');
        });
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    expect(error.name).toEqual('Error');
    expect(error.message).toEqual('Test\nwith two lines');
  });

  it('should not include async functions in the message', async () => {
    const {page} = await getTestState();

    const error = (await page
      .evaluate(async () => {
        async function a() {
          await Promise.resolve();
          throw new Error('Test');
        }
        async function b() {
          await a();
        }
        await b();
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    expect(error.name).toEqual('Error');
    expect(error.message).toEqual('Test');
  });

  it('should work for none error objects', async () => {
    const {page} = await getTestState();

    const [error] = await Promise.all([
      waitEvent<Error>(page, 'pageerror'),
      page.evaluate(() => {
        // This can happen when a 404 with HTML is returned
        void Promise.reject(new Response());
      }),
    ]);

    expect(error).toBeTruthy();
  });

  it('should list functions of the page in call order', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/error.html');

    const error = (await page
      .evaluate(() => {
        (globalThis as any).a();
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    assert(error.stack);
    expect(
      parseStackTrace(error.stack)
        .replace(/error\.html:\d+:\d+/g, 'error.html:<line>:<col>')
        .split('\n    at ')
        .slice(0, 5),
    ).toEqual([
      'Error: Fancy error!',
      `c (${server.PREFIX}/error.html:<line>:<col>)`,
      `b (${server.PREFIX}/error.html:<line>:<col>)`,
      `a (${server.PREFIX}/error.html:<line>:<col>)`,
      'evaluate (evaluate at Context.<anonymous> (<filename>:<line>:<col>), <anonymous>:<line>:<col>)',
    ]);
  });

  it('should point to the failing line', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/error.html');

    const error = (await page
      .evaluate(() => {
        (globalThis as any).a();
      })
      .catch((error: Error) => {
        return error;
      })) as Error;

    // `throw new Error('Fancy error!')` is on line 14.
    expect(error.stack).toContain('error.html:14:');
  });

  it('should work with a long Node.js stack', async () => {
    const {page} = await getTestState();

    const evaluate = async (depth: number): Promise<void> => {
      if (depth > 0) {
        return await evaluate(depth - 1);
      }
      await page.evaluate(() => {
        function a() {
          throw new Error('Test');
        }
        function b() {
          a();
        }
        b();
      });
    };
    // Mocha removes the limit.
    const stackTraceLimit = Error.stackTraceLimit;
    Error.stackTraceLimit = 10;
    try {
      const error = (await evaluate(10).catch((error: Error) => {
        return error;
      })) as Error;

      assert(error.stack);
      expect(
        error.stack
          .split('\n    at ')
          .slice(0, 4)
          .map(line => {
            return line.split(' (')[0];
          }),
      ).toEqual(['Error: Test', 'a', 'b', 'evaluate']);
    } finally {
      Error.stackTraceLimit = stackTraceLimit;
    }
  });
});
