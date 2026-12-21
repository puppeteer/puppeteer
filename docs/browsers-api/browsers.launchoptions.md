---
sidebar_label: LaunchOptions
---

# LaunchOptions interface

### Signature

```typescript
export interface LaunchOptions
```

## Properties

<table><thead><tr><th>

Property

</th><th>

Modifiers

</th><th>

Type

</th><th>

Description

</th><th>

Default

</th></tr></thead>
<tbody><tr><td>

<span id="args">args</span>

</td><td>

`optional`

</td><td>

string\[\]

</td><td>

Additional arguments to pass to the executable when launching.

</td><td>

</td></tr>
<tr><td>

<span id="detached">detached</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Whether to spawn process in the [detached](https://nodejs.org/api/child_process.html#optionsdetached) mode.

</td><td>

`true` except on Windows.

</td></tr>
<tr><td>

<span id="dumpio">dumpio</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

If true, forwards the browser's process stdout and stderr to the Node's process stdout and stderr.

</td><td>

`false`.

</td></tr>
<tr><td>

<span id="env">env</span>

</td><td>

`optional`

</td><td>

Record&lt;string, string \| undefined&gt;

</td><td>

Environment variables to set for the browser process.

</td><td>

</td></tr>
<tr><td>

<span id="executablepath">executablePath</span>

</td><td>

</td><td>

string

</td><td>

Absolute path to the browser's executable.

</td><td>

</td></tr>
<tr><td>

<span id="handleexit">handleExit</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Whether to kill the browser process when the Node process exits.

**Remarks:**

Set this to `false` together with [LaunchOptions.handleSIGINT](./browsers.launchoptions.md#handlesigint), [LaunchOptions.handleSIGTERM](./browsers.launchoptions.md#handlesigterm), and [LaunchOptions.handleSIGHUP](./browsers.launchoptions.md#handlesighup) set to `false` when the browser should keep running after the Node script exits. The child process and its stdio streams are unreferenced so the script can exit naturally. Reconnect later using the WebSocket endpoint printed by the browser.

Provide an explicit user data directory. A temporary profile is not cleaned up when the Node process exits while the browser is still running.

This option is incompatible with [LaunchOptions.pipe](./browsers.launchoptions.md#pipe): pipe transport ends when the parent process exits. Use the WebSocket endpoint.

Firefox prints a WebDriver BiDi endpoint. Reconnect with `protocol: 'webDriverBiDi'`.

On Windows, also set [LaunchOptions.detached](./browsers.launchoptions.md#detached) to `true` so the browser is not tied to the parent console.

</td><td>

`true`.

</td></tr>
<tr><td>

<span id="handlesighup">handleSIGHUP</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Handles SIGHUP in the Node process and tries to gracefully close the browser process.

</td><td>

`true`.

</td></tr>
<tr><td>

<span id="handlesigint">handleSIGINT</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Handles SIGINT in the Node process and tries to kill the browser process.

</td><td>

`true`.

</td></tr>
<tr><td>

<span id="handlesigterm">handleSIGTERM</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Handles SIGTERM in the Node process and tries to gracefully close the browser process.

</td><td>

`true`.

</td></tr>
<tr><td>

<span id="logger">logger</span>

</td><td>

`optional`

</td><td>

Logger

</td><td>

Replace the default internal logger with a custom one.

</td><td>

</td></tr>
<tr><td>

<span id="onexit">onExit</span>

</td><td>

`optional`

</td><td>

() =&gt; Promise&lt;void&gt;

</td><td>

A callback to run after the browser process exits or before the process will be closed via the [Process.close()](./browsers.process.close.md) call (including when handling signals). The callback is only run once.

</td><td>

</td></tr>
<tr><td>

<span id="pipe">pipe</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Configures stdio streams to open two additional streams for automation over those streams instead of WebSocket.

</td><td>

`false`.

</td></tr>
<tr><td>

<span id="signal">signal</span>

</td><td>

`optional`

</td><td>

AbortSignal

</td><td>

If provided, the process will be killed when the signal is aborted.

</td><td>

</td></tr>
<tr><td>

<span id="windowshide">windowsHide</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Whether to spawn process with the [windowsHide](https://nodejs.org/api/child_process.html#child_processspawncommand-args-options) option. It only has an effect on Windows.

**Remarks:**

Set it to `false` when launching a headful browser. `windowsHide` also hides the first window that the browser shows, and Chrome cannot show it again when it is launched with `--window-size` or `--window-position`.

</td><td>

`true`

</td></tr>
</tbody></table>
