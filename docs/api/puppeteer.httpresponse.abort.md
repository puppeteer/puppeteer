---
sidebar_label: HTTPResponse.abort
---

# HTTPResponse.abort() method

Aborts an intercepted response. The request fails with the given error.

### Signature

```typescript
class HTTPResponse {
  abort(errorCode?: ErrorCode): Promise<void>;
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

errorCode

</td><td>

[ErrorCode](./puppeteer.errorcode.md)

</td><td>

_(Optional)_ optional error code to provide.

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;void&gt;

## Remarks

To use this, response interception should be enabled with [Page.setResponseInterception()](./puppeteer.page.setresponseinterception.md).

Exception is immediately thrown if the response interception is not enabled.
