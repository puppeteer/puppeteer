---
sidebar_label: HTTPResponse.respond
---

# HTTPResponse.respond() method

Replaces an intercepted response with the given one.

### Signature

```typescript
class HTTPResponse {
  respond(
    response: Partial<ResponseForRequest>,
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

response

</td><td>

Partial&lt;[ResponseForRequest](./puppeteer.responseforrequest.md)&gt;

</td><td>

the response to replace the intercepted one with.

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
page.on('response', async response => {
  if (!response.url().endsWith('/data.json')) {
    return await response.continue();
  }
  const data = await response.json();
  await response.respond({
    status: response.status(),
    headers: response.headers(),
    body: JSON.stringify({...data, patched: true}),
  });
});
```
