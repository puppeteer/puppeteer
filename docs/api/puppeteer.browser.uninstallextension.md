---
sidebar_label: Browser.uninstallExtension
---

# Browser.uninstallExtension() method

Uninstalls an extension.

### Signature

```typescript
class Browser {
  abstract uninstallExtension(extensionOrId: Extension | string): Promise<void>;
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

extensionOrId

</td><td>

[Extension](./puppeteer.extension.md) \| string

</td><td>

The [Extension](./puppeteer.extension.md) or the ID of the extension to uninstall.

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;void&gt;
