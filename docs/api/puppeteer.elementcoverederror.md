---
sidebar_label: ElementCoveredError
---

# ElementCoveredError class

ElementCoveredError is thrown when [ElementHandle.click()](./puppeteer.elementhandle.click.md) finds that another element covers the click point, even after the element has been scrolled to the center of the viewport.

### Signature

```typescript
export declare class ElementCoveredError extends PuppeteerError
```

**Extends:** [PuppeteerError](./puppeteer.puppeteererror.md)
