---
sidebar_label: HTTPResponse
---

# HTTPResponse class

The HTTPResponse class represents responses which are received by the [Page](./puppeteer.page.md) class.

### Signature

```typescript
export declare abstract class HTTPResponse
```

## Remarks

The constructor for this class is marked as internal. Third-party code should not call the constructor directly or create subclasses that extend the `HTTPResponse` class.

## Methods

<table><thead><tr><th>

Method

</th><th>

Modifiers

</th><th>

Description

</th></tr></thead>
<tbody><tr><td>

<span id="abort">[abort(errorCode, priority)](./puppeteer.httpresponse.abort.md)</span>

</td><td>

</td><td>

Aborts an intercepted response. The request fails with the given error.

**Remarks:**

To use this, response interception should be enabled with [Page.setResponseInterception()](./puppeteer.page.setresponseinterception.md).

Exception is immediately thrown if the response interception is not enabled.

</td></tr>
<tr><td>

<span id="asfetchresponse">[asFetchResponse()](./puppeteer.httpresponse.asfetchresponse.md)</span>

</td><td>

</td><td>

Converts the response to a Fetch API Response instance.

**Remarks:**

Headers are copied to the new Response instance, with multi-line `set-cookie` headers parsed into individual header entries. For responses with null body statuses (101, 204, 205, 304), the body is omitted.

</td></tr>
<tr><td>

<span id="buffer">[buffer()](./puppeteer.httpresponse.buffer.md)</span>

</td><td>

</td><td>

Promise which resolves to a buffer with response body.

**Remarks:**

The buffer might be re-encoded by the browser based on HTTP-headers or other heuristics. If the browser failed to detect the correct encoding, the buffer might be encoded incorrectly. See https://github.com/puppeteer/puppeteer/issues/6478.

</td></tr>
<tr><td>

<span id="content">[content()](./puppeteer.httpresponse.content.md)</span>

</td><td>

</td><td>

Promise which resolves to a buffer with response body.

**Remarks:**

The buffer might be re-encoded by the browser based on HTTP-headers or other heuristics. If the browser failed to detect the correct encoding, the buffer might be encoded incorrectly. See https://github.com/puppeteer/puppeteer/issues/6478.

</td></tr>
<tr><td>

<span id="continue">[continue(overrides, priority)](./puppeteer.httpresponse.continue.md)</span>

</td><td>

</td><td>

Continues an intercepted response, optionally changing its status and headers.

**Remarks:**

To use this, response interception should be enabled with [Page.setResponseInterception()](./puppeteer.page.setresponseinterception.md).

Exception is immediately thrown if the response interception is not enabled.

</td></tr>
<tr><td>

<span id="encodeddatalength">[encodedDataLength()](./puppeteer.httpresponse.encodeddatalength.md)</span>

</td><td>

</td><td>

Total number of bytes received for this request over the network.

**Remarks:**

The value is updated when the response finishes loading. During the `response` event, it only covers the bytes received up to the response headers. To get the total encoded transfer size (headers + compressed body), read it in a `requestfinished` handler or after awaiting [HTTPResponse.content()](./puppeteer.httpresponse.content.md). If the request fails after the response is received, the value is not updated. If the browser does not report a size, e.g. for `data:` or `file:` URLs, the value is `0`.

</td></tr>
<tr><td>

<span id="enqueueinterceptaction">[enqueueInterceptAction(pendingHandler)](./puppeteer.httpresponse.enqueueinterceptaction.md)</span>

</td><td>

</td><td>

Adds an async response handler to the processing queue. Deferred handlers are not guaranteed to execute in any particular order, but they are guaranteed to resolve before the response interception is finalized.

</td></tr>
<tr><td>

<span id="finalizeinterceptions">[finalizeInterceptions()](./puppeteer.httpresponse.finalizeinterceptions.md)</span>

</td><td>

</td><td>

Awaits pending interception handlers and then decides how to resolve the response interception.

</td></tr>
<tr><td>

<span id="frame">[frame()](./puppeteer.httpresponse.frame.md)</span>

</td><td>

</td><td>

A [Frame](./puppeteer.frame.md) that initiated this response, or `null` if navigating to error pages.

</td></tr>
<tr><td>

<span id="fromcache">[fromCache()](./puppeteer.httpresponse.fromcache.md)</span>

</td><td>

</td><td>

True if the response was served from either the browser's disk cache or memory cache.

</td></tr>
<tr><td>

<span id="fromserviceworker">[fromServiceWorker()](./puppeteer.httpresponse.fromserviceworker.md)</span>

</td><td>

</td><td>

True if the response was served by a service worker.

</td></tr>
<tr><td>

<span id="headers">[headers()](./puppeteer.httpresponse.headers.md)</span>

</td><td>

</td><td>

An object with HTTP headers associated with the response. All header names are lower-case. Duplicate header values are combined into a single comma-separated list except for `Set-Cookie` that is separated by `\n`.

</td></tr>
<tr><td>

<span id="interceptresolutionstate">[interceptResolutionState()](./puppeteer.httpresponse.interceptresolutionstate.md)</span>

</td><td>

</td><td>

An InterceptResolutionState object describing the current resolution action and priority of an intercepted response.

**Remarks:**

Response interception is enabled with [Page.setResponseInterception()](./puppeteer.page.setresponseinterception.md).

</td></tr>
<tr><td>

<span id="isinterceptresolutionhandled">[isInterceptResolutionHandled()](./puppeteer.httpresponse.isinterceptresolutionhandled.md)</span>

</td><td>

</td><td>

Is `true` if the intercepted response has already been handled, `false` otherwise.

</td></tr>
<tr><td>

<span id="json">[json()](./puppeteer.httpresponse.json.md)</span>

</td><td>

</td><td>

Promise which resolves to a JSON representation of response body.

**Remarks:**

This method will throw if the response body is not parsable via `JSON.parse`.

</td></tr>
<tr><td>

<span id="ok">[ok()](./puppeteer.httpresponse.ok.md)</span>

</td><td>

</td><td>

True if the response was successful (status in the range 200-299).

</td></tr>
<tr><td>

<span id="remoteaddress">[remoteAddress()](./puppeteer.httpresponse.remoteaddress.md)</span>

</td><td>

</td><td>

The IP address and port number used to connect to the remote server.

</td></tr>
<tr><td>

<span id="request">[request()](./puppeteer.httpresponse.request.md)</span>

</td><td>

</td><td>

A matching [HTTPRequest](./puppeteer.httprequest.md) object.

</td></tr>
<tr><td>

<span id="respond">[respond(response, priority)](./puppeteer.httpresponse.respond.md)</span>

</td><td>

</td><td>

Replaces an intercepted response with the given one.

**Remarks:**

To use this, response interception should be enabled with [Page.setResponseInterception()](./puppeteer.page.setresponseinterception.md).

Exception is immediately thrown if the response interception is not enabled.

</td></tr>
<tr><td>

<span id="securitydetails">[securityDetails()](./puppeteer.httpresponse.securitydetails.md)</span>

</td><td>

</td><td>

[SecurityDetails](./puppeteer.securitydetails.md) if the response was received over the secure connection, or `null` otherwise.

</td></tr>
<tr><td>

<span id="status">[status()](./puppeteer.httpresponse.status.md)</span>

</td><td>

</td><td>

The status code of the response (e.g., 200 for a success).

</td></tr>
<tr><td>

<span id="statustext">[statusText()](./puppeteer.httpresponse.statustext.md)</span>

</td><td>

</td><td>

The status text of the response (e.g. usually an "OK" for a success).

</td></tr>
<tr><td>

<span id="stream">[stream()](./puppeteer.httpresponse.stream.md)</span>

</td><td>

</td><td>

**_(Experimental)_** Returns the response body as a stream of chunks as they arrive from the network.

**Remarks:**

Call this from the [response](./puppeteer.pageevent.md) event to receive the body while it is still loading. If the body has already finished loading, the stream contains the whole body as a single chunk.

</td></tr>
<tr><td>

<span id="text">[text()](./puppeteer.httpresponse.text.md)</span>

</td><td>

</td><td>

Promise which resolves to a text (utf8) representation of response body.

**Remarks:**

This method will throw if the content is not utf-8 string

</td></tr>
<tr><td>

<span id="timing">[timing()](./puppeteer.httpresponse.timing.md)</span>

</td><td>

</td><td>

Timing information related to the response.

</td></tr>
<tr><td>

<span id="url">[url()](./puppeteer.httpresponse.url.md)</span>

</td><td>

</td><td>

The URL of the response.

</td></tr>
</tbody></table>
