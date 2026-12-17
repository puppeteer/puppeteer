---
sidebar_label: HTTPRequest.initiatorChain
---

# HTTPRequest.initiatorChain() method

The chain of earlier requests that led to this request, nearest first.

### Signature

```typescript
class HTTPRequest {
  abstract initiatorChain(): HTTPRequest[];
}
```

**Returns:**

[HTTPRequest](./puppeteer.httprequest.md)\[\]

the initiating requests, nearest first, not including this request. The array is empty if no initiating request is known.

## Remarks

Each step is the request that fetched the resource named by the [initiator](./puppeteer.httprequest.initiator.md) of the previous step: the script on top of the initiator stack for script initiated requests, the document or stylesheet for parser initiated requests. This is the same matching that the Initiator tab of the Chrome DevTools Network panel uses: by URL, within the same page, taking the first request for that URL.

Only document, script and stylesheet requests made since the last main frame navigation are matched. The chain ends when the initiator has no URL, when no earlier request for that URL is known (for example, an inline script in a document loaded before Puppeteer attached), or when the next step is already in the chain.

For example, if a page loads `a.js`, `a.js` adds `b.js` and `b.js` calls `fetch('/api')`:

```ts
page.on('request', request => {
  if (request.url().endsWith('/api')) {
    console.log(request.initiatorChain().map(r => r.url()));
    // ['https://example.com/b.js', 'https://example.com/a.js',
    //  'https://example.com/']
  }
});
```
