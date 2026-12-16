---
sidebar_label: Page.setResponseInterception
---

# Page.setResponseInterception() method

Activating response interception enables [HTTPResponse.abort()](./puppeteer.httpresponse.abort.md), [HTTPResponse.continue()](./puppeteer.httpresponse.continue.md) and [HTTPResponse.respond()](./puppeteer.httpresponse.respond.md) methods. This provides the capability to read and modify responses before the page receives them.

Once response interception is enabled, every response emitted with the [response](./puppeteer.pageevent.md) event will stall unless it's continued, responded or aborted. Responses served from the memory cache, and failed requests, are not intercepted.

Response interception is independent of request interception, and the two can be enabled together.

### Signature

```typescript
class Page {
  abstract setResponseInterception(value: boolean): Promise<void>;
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

value

</td><td>

boolean

</td><td>

Whether to enable response interception.

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;void&gt;

## Remarks

While a response is intercepted, [HTTPResponse.timing()](./puppeteer.httpresponse.timing.md), [HTTPResponse.remoteAddress()](./puppeteer.httpresponse.remoteaddress.md) and [HTTPResponse.securityDetails()](./puppeteer.httpresponse.securitydetails.md) are not available yet. They are filled in after the response is continued.

With WebDriver BiDi, reading the body of an intercepted response (for example, with [HTTPResponse.content()](./puppeteer.httpresponse.content.md)) is not supported yet.

## Example

```ts
await page.setResponseInterception(true);
page.on('response', async response => {
  if (response.url().endsWith('/api/data')) {
    const body = await response.text();
    await response.respond({
      status: response.status(),
      headers: response.headers(),
      body: body.replace('foo', 'bar'),
    });
    return;
  }
  await response.continue();
});
```
