---
sidebar_label: HTTPResponse.finalizeInterceptions
---

# HTTPResponse.finalizeInterceptions() method

Awaits pending interception handlers and then decides how to resolve the response interception.

### Signature

```typescript
class HTTPResponse {
  finalizeInterceptions(): Promise<void>;
}
```

**Returns:**

Promise&lt;void&gt;
