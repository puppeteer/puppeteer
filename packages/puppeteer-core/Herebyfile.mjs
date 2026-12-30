/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import Module from 'node:module';
import path from 'node:path';
import posixPath from 'node:path/posix';

import esbuild from 'esbuild';
import {execa} from 'execa';
import {task} from 'hereby';

const require = Module.createRequire(import.meta.url);

export const generateInjectedTask = task({
  name: 'generate:injected',
  run: async () => {
    const {
      outputFiles: [{text}],
    } = await esbuild.build({
      entryPoints: ['src/injected/injected.ts'],
      bundle: true,
      format: 'cjs',
      target: ['chrome125', 'firefox125'],
      minify: true,
      write: false,
      legalComments: 'none',
    });
    const template = await readFile('src/templates/injected.ts.tmpl', 'utf8');
    await mkdir('src/generated', {recursive: true});
    await writeFile(
      'src/generated/injected.ts',
      template.replace('SOURCE_CODE', JSON.stringify(text)),
    );
  },
});

export const generateTask = task({
  name: 'generate',
  dependencies: [generateInjectedTask],
});

export const buildTscTask = task({
  name: 'build:tsc',
  dependencies: [generateTask],
  run: async () => {
    await execa('tsc', ['-b']);
  },
});

export const buildTask = task({
  name: 'build',
  dependencies: [buildTscTask],
  run: async () => {
    const packages = (await readdir('third_party', {withFileTypes: true}))
      .filter(dirent => {
        return dirent.isDirectory();
      })
      .map(({name}) => {
        return name;
      });
    const builders = [];
    const folder = posixPath.join('lib', 'third_party');
    for (const name of packages) {
      const sourceEntrypoint = posixPath.join(
        'third_party',
        name,
        `${name}.ts`,
      );
      const entrypoint = posixPath.join(folder, name, `${name}.js`);
      const buildResult = await esbuild.build({
        entryPoints: [sourceEntrypoint],
        outfile: entrypoint,
        bundle: true,
        allowOverwrite: true,
        format: 'esm',
        target: 'node22',
        // Do not minify for readability and leave minification to
        // consumers.
        minify: false,
        legalComments: 'inline',
        metafile: true,
        // chromium-bidi uses the global DisposableStack, which Node 22 lacks.
        inject: name === 'chromium-bidi' ? ['src/util/disposable.ts'] : [],
      });
      builders.push(buildResult);
      let license = '';
      switch (name) {
        case 'chromium-bidi': {
          const bundledPackages = new Set(
            Object.keys(buildResult.metafile.inputs)
              .map(inputPath => {
                const matches = inputPath.match(
                  /node_modules\/(@[^/]+\/[^/]+|[^/]+)/g,
                );
                return matches
                  ? matches[matches.length - 1].slice('node_modules/'.length)
                  : null;
              })
              .filter(Boolean),
          );
          if (bundledPackages.size === 0) {
            throw new Error(
              'Expected chromium-bidi bundle to include third-party packages',
            );
          }
          const licenses = [];
          for (const pkg of [...bundledPackages].sort()) {
            switch (pkg) {
              case 'chromium-bidi':
                licenses.push(
                  await readFile(
                    path.join(
                      path.dirname(
                        require.resolve('chromium-bidi/package.json'),
                      ),
                      'LICENSE',
                    ),
                    'utf-8',
                  ),
                );
                break;
              case 'mitt':
                licenses.push(
                  await readFile(
                    path.join(
                      path.dirname(
                        require.resolve('mitt', {
                          paths: [
                            path.dirname(
                              require.resolve('chromium-bidi/package.json'),
                            ),
                          ],
                        }),
                      ),
                      '..',
                      'LICENSE',
                    ),
                    'utf-8',
                  ),
                );
                break;
              default:
                throw new Error(
                  `Add license handling for bundled chromium-bidi dependency: ${pkg}`,
                );
            }
          }
          license = licenses.join('\n\n---\n\n');
          break;
        }
        case 'rxjs':
          license = await readFile(
            path.join(
              path.dirname(require.resolve('rxjs')),
              '..',
              '..',
              'LICENSE.txt',
            ),
            'utf-8',
          );
          break;
        case 'parsel-js':
          license = await readFile(
            path.join(
              path.dirname(require.resolve('parsel-js')),
              '..',
              'LICENSE',
            ),
            'utf-8',
          );
          break;
        case 'urlpattern-polyfill':
          license = await readFile(
            path.join(
              path.dirname(require.resolve('urlpattern-polyfill')),
              'LICENSE',
            ),
            'utf-8',
          );
          break;
        default:
          throw new Error(`Add license handling for ${name}`);
      }
      const content = await readFile(entrypoint, 'utf-8');
      await writeFile(
        entrypoint,
        `/**
${license}
*/
${content}`,
        'utf-8',
      );
    }
    await Promise.all(builders);
  },
});
