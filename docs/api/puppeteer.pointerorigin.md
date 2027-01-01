---
sidebar_label: PointerOrigin
---

# PointerOrigin type

The origin for a pointer or wheel action.

### Signature

```typescript
export type PointerOrigin =
  | 'viewport'
  | 'pointer'
  | {
      type: 'element';
      element: ElementHandle;
    };
```

**References:** [ElementHandle](./puppeteer.elementhandle.md)
