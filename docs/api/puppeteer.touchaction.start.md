---
sidebar_label: TouchAction.start
---

# TouchAction.start() method

Starts a new touch source.

### Signature

```typescript
interface TouchAction {
  start(
    x: number,
    y: number,
    options?: Readonly<TouchActionOptions>,
  ): TouchActionHandle;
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

x

</td><td>

number

</td><td>

</td></tr>
<tr><td>

y

</td><td>

number

</td><td>

</td></tr>
<tr><td>

options

</td><td>

Readonly&lt;[TouchActionOptions](./puppeteer.touchactionoptions.md)&gt;

</td><td>

_(Optional)_

</td></tr>
</tbody></table>

**Returns:**

[TouchActionHandle](./puppeteer.touchactionhandle.md)
