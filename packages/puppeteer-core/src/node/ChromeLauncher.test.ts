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

  it('removes disabled features if they are enabled with parameters or trial syntax', () => {
    const launcher = new ChromeLauncher({} as any, () => {
      return undefined;
    });
    const args = launcher.defaultArgs({
      args: [
        '--enable-features=Translate:param/val,AcceptCHFrame<TrialName,MediaRouter.Group:mode/test',
        '--disable-features=PdfOopif<PdfTrial',
      ],
    });
    const disableFeaturesFlag = args.find(arg => {
      return arg.startsWith('--disable-features=');
    });
    expect(disableFeaturesFlag).toBeDefined();
    const disabledFeatures = disableFeaturesFlag!.split('=')[1]!.split(',');
    expect(disabledFeatures).not.toContain('Translate');
    expect(disabledFeatures).not.toContain('AcceptCHFrame');
    expect(disabledFeatures).not.toContain('MediaRouter');
    expect(disabledFeatures).toContain('PdfOopif<PdfTrial');

    const enableFeaturesFlag = args.find(arg => {
      return arg.startsWith('--enable-features=');
    });
    expect(enableFeaturesFlag).toBe(
      '--enable-features=PdfOopif,Translate:param/val,AcceptCHFrame<TrialName,MediaRouter.Group:mode/test',
    );
  });

  it('disables Autofill startup device-reauth features by default on Windows only', () => {
    const launcher = new ChromeLauncher({} as any, () => {
      return undefined;
    });
    const originalPlatform = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    )!;
    const getDisabledFeatures = (
      platform: NodeJS.Platform,
      extraArgs: string[] = [],
    ) => {
      Object.defineProperty(process, 'platform', {
        ...originalPlatform,
        value: platform,
      });
      const args = launcher.defaultArgs({args: extraArgs});
      const disableFeaturesFlag = args.find(arg => {
        return arg.startsWith('--disable-features=');
      });
      expect(disableFeaturesFlag).toBeDefined();
      return disableFeaturesFlag!.split('=')[1]!.split(',');
    };

    try {
      const winDisabled = getDisabledFeatures('win32');
      expect(winDisabled).toContain('AutofillAiWalletPrivatePasses');
      expect(winDisabled).toContain('AutofillAmbientAutofill');

      const winOverridden = getDisabledFeatures('win32', [
        '--enable-features=AutofillAmbientAutofill.Treatment:mode/test',
      ]);
      expect(winOverridden).toContain('AutofillAiWalletPrivatePasses');
      expect(winOverridden).not.toContain('AutofillAmbientAutofill');

      const linuxDisabled = getDisabledFeatures('linux');
      expect(linuxDisabled).not.toContain('AutofillAiWalletPrivatePasses');
      expect(linuxDisabled).not.toContain('AutofillAmbientAutofill');

      const macDisabled = getDisabledFeatures('darwin');
      expect(macDisabled).not.toContain('AutofillAiWalletPrivatePasses');
      expect(macDisabled).not.toContain('AutofillAmbientAutofill');
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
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
