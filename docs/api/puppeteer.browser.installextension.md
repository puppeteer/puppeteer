---
sidebar_label: Browser.installExtension
---

# Browser.installExtension() method

Installs an extension and returns the corresponding [Extension](./puppeteer.extension.md).

### Signature

```typescript
class Browser {
  abstract installExtension(
    path: string,
    options?: ExtensionInstallOptions,
  ): Promise<Extension>;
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

path

</td><td>

string

</td><td>

</td></tr>
<tr><td>

options

</td><td>

[ExtensionInstallOptions](./puppeteer.extensioninstalloptions.md)

</td><td>

_(Optional)_

</td></tr>
</tbody></table>

**Returns:**

Promise&lt;[Extension](./puppeteer.extension.md)&gt;

## Remarks

In WebDriver BiDi only [Extension.id](./puppeteer.extension.md#id) and [Extension.path](./puppeteer.extension.md#path) are populated.
