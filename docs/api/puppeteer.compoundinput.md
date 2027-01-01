---
sidebar_label: CompoundInput
---

# CompoundInput interface

Input sources available to [Page.compoundAction()](./puppeteer.page.compoundaction.md).

### Signature

```typescript
export interface CompoundInput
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

<span id="keyboard">keyboard</span>

</td><td>

`readonly`

</td><td>

[KeyboardAction](./puppeteer.keyboardaction.md)

</td><td>

Keyboard input source.

</td><td>

</td></tr>
<tr><td>

<span id="mouse">mouse</span>

</td><td>

`readonly`

</td><td>

[MouseAction](./puppeteer.mouseaction.md)

</td><td>

Pointer input source.

</td><td>

</td></tr>
<tr><td>

<span id="touch">touch</span>

</td><td>

`readonly`

</td><td>

[TouchAction](./puppeteer.touchaction.md)

</td><td>

Touch input sources.

</td><td>

</td></tr>
<tr><td>

<span id="wheel">wheel</span>

</td><td>

`readonly`

</td><td>

[WheelAction](./puppeteer.wheelaction.md)

</td><td>

Wheel input source.

</td><td>

</td></tr>
</tbody></table>

## Methods

<table><thead><tr><th>

Method

</th><th>

Description

</th></tr></thead>
<tbody><tr><td>

<span id="pause">[pause(duration)](./puppeteer.compoundinput.pause.md)</span>

</td><td>

Pauses all input sources for the given duration.

</td></tr>
<tr><td>

<span id="tick">[tick(callback)](./puppeteer.compoundinput.tick.md)</span>

</td><td>

Groups actions into one synchronized WebDriver BiDi tick. The callback must be synchronous.

</td></tr>
</tbody></table>
