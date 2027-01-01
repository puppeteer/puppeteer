---
sidebar_label: Page.compoundAction
---

# Page.compoundAction() method

Sends synchronized input actions as a single WebDriver BiDi command.

### Signature

```typescript
class Page {
  compoundAction(callback: (input: CompoundInput) => void): Promise<void>;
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

(input: [CompoundInput](./puppeteer.compoundinput.md)) =&gt; void

</td><td>

Synchronously records actions on the input sources. Use [CompoundInput.tick()](./puppeteer.compoundinput.tick.md) to group simultaneous actions.

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;void&gt;

## Exceptions

[UnsupportedOperation](./puppeteer.unsupportedoperation.md) when using Chrome DevTools Protocol.

## Example

```ts
await page.compoundAction(input => {
  input.mouse.move(50, 50);
  input.mouse.down();
  input.mouse.up();
  input.mouse.down();
});
```
