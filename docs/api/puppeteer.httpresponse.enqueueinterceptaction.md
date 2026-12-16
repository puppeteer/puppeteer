---
sidebar_label: HTTPResponse.enqueueInterceptAction
---

# HTTPResponse.enqueueInterceptAction() method

Adds an async response handler to the processing queue. Deferred handlers are not guaranteed to execute in any particular order, but they are guaranteed to resolve before the response interception is finalized.

### Signature

```typescript
class HTTPResponse {
  enqueueInterceptAction(
    pendingHandler: () => void | PromiseLike<unknown>,
  ): void;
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

pendingHandler

</td><td>

() =&gt; void \| PromiseLike&lt;unknown&gt;

</td><td>

</td></tr>
</tbody></table>

**Returns:**

void
