---
sidebar_label: HTTPResponse.interceptResolutionState
---

# HTTPResponse.interceptResolutionState() method

An InterceptResolutionState object describing the current resolution action and priority of an intercepted response.

### Signature

```typescript
class HTTPResponse {
  interceptResolutionState(): InterceptResolutionState;
}
```

**Returns:**

[InterceptResolutionState](./puppeteer.interceptresolutionstate.md)

## Remarks

Response interception is enabled with [Page.setResponseInterception()](./puppeteer.page.setresponseinterception.md).
