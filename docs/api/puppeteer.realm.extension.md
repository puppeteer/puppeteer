---
sidebar_label: Realm.extension
---

# Realm.extension() method

Returns the [Extension](./puppeteer.extension.md) that created this realm, if applicable. This is typically populated when the realm was created by an extension content script injected into a page.

### Signature

```typescript
class Realm {
  abstract extension(): Extension | null;
}
```

**Returns:**

[Extension](./puppeteer.extension.md) \| null

The [Extension](./puppeteer.extension.md) or `null` if not created by an extension or if the extension is not yet known to Puppeteer.

## Remarks

Extensions installed via [Browser.installExtension()](./puppeteer.browser.installextension.md) or listed via [Browser.extensions()](./puppeteer.browser.extensions.md) are always known. For extensions installed outside Puppeteer, call [Browser.extensions()](./puppeteer.browser.extensions.md) first to make sure they are known.
