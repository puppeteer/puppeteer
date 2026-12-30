/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {formatJSONAsJS} from '../src/JSONUtils.js';
import {StepType, AssertedEventType} from '../src/Schema.js';

describe('JSONUtils', () => {
  it('should format JSON as JS', async t => {
    const json = {
      title: 'test',
      test: true,
      steps: [
        {
          type: StepType.Click as const,
          target: 'main',
          selectors: ['aria/Test', ['.cls', '.cls']],
          offsetX: 1,
          offsetY: 1,
          assertedEvents: [{type: AssertedEventType.Navigation as const}],
        },
        {
          type: StepType.Click as const,
          target: 'main',
          selectors: ['aria/Test'],
          offsetX: 1,
          offsetY: 1,
          assertedEvents: [{type: AssertedEventType.Navigation as const}],
        },
      ],
      otherTest: 1.234,
      undefinedTest: undefined,
      nullTest: null,
    };
    const str = formatJSONAsJS(json, '  ');
    t.assert.snapshot(str);
    delete json['undefinedTest'];
    assert.deepStrictEqual(Function(`'use strict';return (${str})`)(), json);
  });

  it('should preserve keys that are not JavaScript identifiers', () => {
    const json = {
      attributes: {
        'data-testid': 'submit',
        'with spaces': 'value',
        '007': 'leading zeros',
        '': 'empty name',
        ['mix \'single\' and "double" quotes']: 'quoted name',
        'title\nline': 'line break',
        café: 'unicode identifier',
      },
    };

    const str = formatJSONAsJS(json, '  ');
    assert.deepStrictEqual(Function(`'use strict';return (${str})`)(), json);
  });

  it('should quote a property key without using a template literal', () => {
    const key = `both "'" quotes`;
    const json = {[key]: 1};
    const str = formatJSONAsJS(json, '  ');
    assert.doesNotMatch(str, /`/);
    assert.deepStrictEqual(Function(`'use strict';return (${str})`)(), json);
  });

  it('should preserve __proto__ as an own property', () => {
    const json = {['__proto__']: {value: 1}};
    const str = formatJSONAsJS(json, '  ');
    const result = Function(`'use strict';return (${str})`)();
    assert.deepStrictEqual(result, json);
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
  });

  it('should properly escape <script>', async t => {
    t.assert.snapshot(
      formatJSONAsJS(
        '<script>test</script><script>test</script><script>test</script>',
        '',
      ),
    );
  });
});
