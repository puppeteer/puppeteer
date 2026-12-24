---
sidebar_label: LoadTargetOptions
---

# LoadTargetOptions interface

Options for [Target.load()](./puppeteer.target.load.md).

### Signature

```typescript
export interface LoadTargetOptions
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

<span id="signal">signal</span>

</td><td>

`optional`

</td><td>

AbortSignal

</td><td>

A signal object that allows you to cancel the load wait.

</td><td>

</td></tr>
<tr><td>

<span id="timeout">timeout</span>

</td><td>

`optional`

</td><td>

number

</td><td>

Maximum wait time in milliseconds. Pass `0` to disable the timeout.

</td><td>

`30_000`

</td></tr>
<tr><td>

<span id="waituntil">waitUntil</span>

</td><td>

`optional`

</td><td>

[PuppeteerLifeCycleEvent](./puppeteer.puppeteerlifecycleevent.md) \| [PuppeteerLifeCycleEvent](./puppeteer.puppeteerlifecycleevent.md)\[\]

</td><td>

When to consider loading succeeded. Given an array of event strings, loading is considered to be successful after all events have been fired.

</td><td>

`'load'`

</td></tr>
</tbody></table>
