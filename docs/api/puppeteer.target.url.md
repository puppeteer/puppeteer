---
sidebar_label: Target.url
---

# Target.url() method

Returns the URL of the target.

### Signature

```typescript
class Target {
  abstract url(): string;
}
```

**Returns:**

string

## Remarks

For a `"tab"` target with CDP, `url()` returns the URL of its primary child target and falls back to the tab target's own URL when no primary child has a URL (for example, when the tab is unloaded).

During normal navigations, `targetchanged` fires on the `"page"` target and not on the `"tab"` target. Callers using [Browser.waitForTarget()](./puppeteer.browser.waitfortarget.md) to wait for a URL should therefore match the `"page"` target.
