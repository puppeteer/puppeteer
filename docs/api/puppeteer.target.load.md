---
sidebar_label: Target.load
---

# Target.load() method

Loads an unloaded `"tab"` target without focusing the tab, waits for its initial navigation to finish, and returns its [Page](./puppeteer.page.md).

### Signature

```typescript
class Target {
  load(options?: LoadTargetOptions): Promise<Page>;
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

options

</td><td>

[LoadTargetOptions](./puppeteer.loadtargetoptions.md)

</td><td>

_(Optional)_

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;[Page](./puppeteer.page.md)&gt;

## Remarks

If the tab already has a primary page target (for example, it is already loaded or crashed), returns its [Page](./puppeteer.page.md) without reloading or waiting for a navigation.

Throws if the target is not of type `"tab"` or is already closed. Rejects if the tab closes or the browser disconnects while loading, if the load times out, or if `signal` aborts.

Only supported for Chrome and the CDP protocol. With WebDriver BiDi, throws [UnsupportedOperation](./puppeteer.unsupportedoperation.md).
