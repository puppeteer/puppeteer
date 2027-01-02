/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {describe, it} from 'node:test';

import expect from 'expect';

import {
  ChromeLauncher,
  getFeatures,
  removeMatchingFlags,
} from './ChromeLauncher.js';

describe('getFeatures', () => {
  it('returns an empty array when no options are provided', () => {
    const result = getFeatures('--foo');
    expect(result).toEqual([]);
  });

  it('returns an empty array when no options match the flag', () => {
    const result = getFeatures('--foo', ['--bar', '--baz']);
    expect(result).toEqual([]);
  });

  it('returns an array of values when options match the flag', () => {
    const result = getFeatures('--foo', ['--foo=bar', '--foo=baz']);
    expect(result).toEqual(['bar', 'baz']);
  });

  it('does not handle whitespace', () => {
    const result = getFeatures('--foo', ['--foo bar', '--foo baz ']);
    expect(result).toEqual([]);
  });

  it('handles equals sign around the flag and value', () => {
    const result = getFeatures('--foo', ['--foo=bar', '--foo=baz ']);
    expect(result).toEqual(['bar', 'baz']);
  });

  it('handles comma-separated values', () => {
    const result = getFeatures('--foo', ['--foo=bar,baz', '--foo=qux']);
    expect(result).toEqual(['bar', 'baz', 'qux']);
  });
});

describe('removeMatchingFlags', () => {
  it('empty', () => {
    const a: string[] = [];
    expect(removeMatchingFlags(a, '--foo')).toEqual([]);
  });

  it('with one match', () => {
    const a: string[] = ['--foo=1', '--bar=baz'];
    expect(removeMatchingFlags(a, '--foo')).toEqual(['--bar=baz']);
  });

  it('with multiple matches', () => {
    const a: string[] = ['--foo=1', '--foo=2', '--bar=baz'];
    expect(removeMatchingFlags(a, '--foo')).toEqual(['--bar=baz']);
  });

  it('with no matches', () => {
    const a: string[] = ['--foo=1', '--bar=baz'];
    expect(removeMatchingFlags(a, '--baz')).toEqual(['--foo=1', '--bar=baz']);
  });
});

describe('ChromeLauncher', () => {
  it('removes disabled features if they are enabled explicitly', () => {
    const launcher = new ChromeLauncher({} as any, () => {
      return undefined;
    });
    const args = launcher.defaultArgs({
      args: ['--enable-features=Translate'],
    });
    const disableFeaturesFlag = args.find(arg => {
      return arg.startsWith('--disable-features=');
    });
    expect(disableFeaturesFlag).toBeDefined();
    const disabledFeatures = disableFeaturesFlag!.split('=')[1]!.split(',');
    expect(disabledFeatures).not.toContain('Translate');
  });

  describe('merging feature flags', () => {
    const getMergedFeatures = (args: string[]) => {
      const launcher = new ChromeLauncher({} as any, () => {
        return undefined;
      });
      const result = launcher.defaultArgs({args});
      return {
        enabled: getFeatures('--enable-features', result),
        disabled: getFeatures('--disable-features', result),
      };
    };

    it('lets user enabled features override default disabled features', () => {
      const {enabled, disabled} = getMergedFeatures([
        '--enable-features=Translate:param/val,AcceptCHFrame<Trial,MediaRouter.Group:mode/test',
      ]);
      expect(disabled).not.toContain('Translate');
      expect(disabled).not.toContain('AcceptCHFrame');
      expect(disabled).not.toContain('MediaRouter');
      expect(disabled).toContain('OptimizationHints');
      expect(enabled).toEqual([
        'PdfOopif',
        'Translate:param/val',
        'AcceptCHFrame<Trial',
        'MediaRouter.Group:mode/test',
      ]);
    });

    for (const feature of ['PdfOopif', 'PdfOopif<PdfTrial']) {
      it(`lets user disabled ${feature} override the default enabled feature`, () => {
        const {enabled, disabled} = getMergedFeatures([
          `--disable-features=${feature}`,
        ]);
        expect(enabled).not.toContain('PdfOopif');
        expect(disabled).toContain(feature);
      });
    }

    it('lets user enabled features override user disabled features', () => {
      const {enabled, disabled} = getMergedFeatures([
        '--disable-features=Foo,Bar<Trial,Baz',
        '--enable-features=Foo:param/val,Bar',
      ]);
      expect(enabled).toEqual(['PdfOopif', 'Foo:param/val', 'Bar']);
      expect(disabled).not.toContain('Foo');
      expect(disabled).not.toContain('Bar<Trial');
      expect(disabled).toContain('Baz');
    });

    it('disables AutofillAiWalletPrivatePasses on Windows only', () => {
      const originalPlatform = Object.getOwnPropertyDescriptor(
        process,
        'platform',
      )!;
      const getDisabledFeatures = (platform: NodeJS.Platform) => {
        Object.defineProperty(process, 'platform', {
          ...originalPlatform,
          value: platform,
        });
        return getMergedFeatures([]).disabled;
      };

      try {
        const feature = 'AutofillAiWalletPrivatePasses';
        expect(getDisabledFeatures('win32')).toContain(feature);
        expect(getDisabledFeatures('linux')).not.toContain(feature);
        expect(getDisabledFeatures('darwin')).not.toContain(feature);
      } finally {
        Object.defineProperty(process, 'platform', originalPlatform);
      }
    });
  });

  it('does not mutate options.args and returns the same result on repeated calls', () => {
    const launcher = new ChromeLauncher({} as any, () => {
      return undefined;
    });
    const args = [
      '--no-sandbox',
      '--enable-features=WebGPUUndelayedSwapOnPresentation,Foo',
      '--enable-features=Bar',
      '--disable-features=UserDisabledFeature',
    ];
    const options = {args};
    const originalArgs = [...args];

    const first = launcher.defaultArgs(options);
    const second = launcher.defaultArgs(options);

    expect(options.args).toBe(args);
    expect(options.args).toEqual(originalArgs);
    expect(second).toEqual(first);
  });

  it('merges multiple --enable-features flags and keeps user --disable-features', () => {
    const launcher = new ChromeLauncher({} as any, () => {
      return undefined;
    });
    const args = launcher.defaultArgs({
      args: [
        '--no-sandbox',
        '--enable-features=WebGPUUndelayedSwapOnPresentation,Foo',
        '--enable-features=Bar',
        '--disable-features=UserDisabledFeature',
      ],
    });

    const enableFeatureArgs = args.filter(arg => {
      return arg.startsWith('--enable-features=');
    });
    expect(enableFeatureArgs).toEqual([
      '--enable-features=PdfOopif,WebGPUUndelayedSwapOnPresentation,Foo,Bar',
    ]);

    const disableFeatureArg = args.find(arg => {
      return arg.startsWith('--disable-features=');
    });
    expect(disableFeatureArg).toBeDefined();
    expect(disableFeatureArg!.split('=')[1]!.split(',')).toContain(
      'UserDisabledFeature',
    );
    expect(
      args.filter(arg => {
        return arg.startsWith('--disable-features=');
      }),
    ).toHaveLength(1);
    expect(args).toContain('--no-sandbox');
  });

  describe('computeLaunchArguments', () => {
    const compute = (args: string[]) => {
      const launcher = new ChromeLauncher({} as any, () => {
        return undefined;
      });
      return launcher.computeLaunchArguments({
        args,
        ignoreDefaultArgs: true,
        executablePath: process.execPath,
      });
    };

    it('reads the user data directory from the argument', async () => {
      const result = await compute(['--user-data-dir=/tmp/profile']);

      expect(result.userDataDir).toBe('/tmp/profile');
      expect(result.isTempUserDataDir).toBe(false);
      expect(result.args).toContain('--user-data-dir=/tmp/profile');
    });

    it('keeps an equals sign in the user data directory', async () => {
      const result = await compute(['--user-data-dir=/tmp/profile=1']);

      expect(result.userDataDir).toBe('/tmp/profile=1');
    });

    it('keeps every equals sign in the user data directory', async () => {
      const result = await compute(['--user-data-dir=/tmp/a=b=c']);

      expect(result.userDataDir).toBe('/tmp/a=b=c');
    });

    it('rejects a user data directory argument without a value', async () => {
      await expect(compute(['--user-data-dir'])).rejects.toThrow(
        '`--user-data-dir` is malformed',
      );
    });
  });
});
