---
sidebar_label: HTTPRequest.initiatorRequest
---

# HTTPRequest.initiatorRequest() method

The earlier request that loaded the resource which started this request.

### Signature

```typescript
class HTTPRequest {
  abstract initiatorRequest(): HTTPRequest | null;
}
```

**Returns:**

[HTTPRequest](./puppeteer.httprequest.md) \| null

## Remarks

The resource is the one named by the [initiator](./puppeteer.httprequest.initiator.md): the script on top of the initiator stack for script initiated requests, the document or stylesheet for parser initiated requests. It is matched to a request by URL, the same way the Initiator tab of the Chrome DevTools Network panel does, taking the first document, script or stylesheet request for that URL in the current document of the request's frame, then in the current documents of its parent frames, then in the current documents of the other frames of the page. The initiator can be in another frame, for example when a script creates an iframe, calls `fetch` of a child frame or navigates `top`.

Returns `null` when the initiator has no URL, or when no request for it is known, for example for an inline script in a document that was loaded before Puppeteer attached. Requests made by workers have no initiator request.

To keep memory bounded, when a frame navigates away from a document or is detached, the request for that document no longer links to its initiator, and `initiatorRequest()` returns `null` for it from then on. The requests made by the document keep their links.

The initiator request is always an earlier request, so following `initiatorRequest()` repeatedly ends. For example, if a page loads `a.js`, `a.js` adds `b.js` and `b.js` calls `fetch('/api')`:

```ts
page.on('request', request => {
  if (request.url().endsWith('/api')) {
    const chain = [];
    for (
      let initiator = request.initiatorRequest();
      initiator;
      initiator = initiator.initiatorRequest()
    ) {
      chain.push(initiator.url());
    }
    console.log(chain);
    // ['https://example.com/b.js', 'https://example.com/a.js',
    //  'https://example.com/']
  }
});
```
