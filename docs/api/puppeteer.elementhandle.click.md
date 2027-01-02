---
sidebar_label: ElementHandle.click
---

# ElementHandle.click() method

This method scrolls element into view if needed, and then uses [Page.mouse](./puppeteer.page.md#mouse) to click in the center of the element. With [\`options.offset\`](./puppeteer.clickoptions.md#offset), that point of the element is scrolled into view and clicked instead. If the element is detached from DOM, the method throws an error. If another element covers the click point, the element is scrolled to the center of the viewport, and the method throws an [ElementCoveredError](./puppeteer.elementcoverederror.md) if the click point is still covered. The covered check does not run for elements in child frames and can be turned off with [\`options.checkCoverage\`](./puppeteer.clickoptions.md#checkcoverage).

### Signature

```typescript
class ElementHandle {
  click(
    this: ElementHandle<Element>,
    options?: Readonly<ClickOptions>,
  ): Promise<void>;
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

this

</td><td>

[ElementHandle](./puppeteer.elementhandle.md)&lt;Element&gt;

</td><td>

</td></tr>
<tr><td>

options

</td><td>

Readonly&lt;[ClickOptions](./puppeteer.clickoptions.md)&gt;

</td><td>

_(Optional)_

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;void&gt;
