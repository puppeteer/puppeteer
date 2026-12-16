---
sidebar_label: HTTPResponse.continue
---

# HTTPResponse.continue() method

Continues an intercepted response, optionally changing its status and headers.

### Signature

```typescript
class HTTPResponse {
  continue(
    overrides?: ContinueResponseOverrides,
    priority?: number,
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

overrides

</td><td>

[ContinueResponseOverrides](./puppeteer.continueresponseoverrides.md)

</td><td>

_(Optional)_ optional overrides to apply to the response.

</td></tr>
<tr><td>

priority

</td><td>

number

</td><td>

_(Optional)_ If provided, intercept is resolved using cooperative handling rules. Otherwise, intercept is resolved immediately.

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;void&gt;

## Remarks

To use this, response interception should be enabled with [Page.setResponseInterception()](./puppeteer.page.setresponseinterception.md).

Exception is immediately thrown if the response interception is not enabled.

## Example

```ts
await page.setResponseInterception(true);
page.on('response', response => {
  response.continue({
    headers: {...response.headers(), 'cache-control': 'no-store'},
  });
});
```
