---
sidebar_label: Mouse.compoundAction
---

# Mouse.compoundAction() method

Sends a sequence of pointer actions as a single WebDriver BiDi command.

### Signature

```typescript
class Mouse {
  compoundAction(callback: (mouse: MouseAction) => void): Promise<void>;
}
```

## Parameters

<table><thead><tr><th>

Parameter

</th><th>

Type

</th><th>

Description

</th></tr></thead>
<tbody><tr><td>

callback

</td><td>

(mouse: [MouseAction](./puppeteer.mouseaction.md)) =&gt; void

</td><td>

Synchronously records the actions in performance order.

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;void&gt;

## Exceptions

[UnsupportedOperation](./puppeteer.unsupportedoperation.md) when using Chrome DevTools Protocol.

## Remarks

Use [Page.compoundAction()](./puppeteer.page.compoundaction.md) to combine pointer, keyboard, wheel, and touch sources. This method is a compatibility wrapper for mouse-only actions. The callback must be synchronous; actions are sent after it returns. Buttons pressed at the end of the sequence stay pressed for later mouse calls.

## Example

Double-click and hold the left button, then move before releasing it.

```ts
await page.mouse.compoundAction(mouse => {
  mouse.move(50, 50);
  mouse.down();
  mouse.up();
  mouse.down();
});
await page.mouse.move(100, 50);
await page.mouse.up();
```
