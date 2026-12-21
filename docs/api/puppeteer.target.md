---
sidebar_label: Target
---

# Target class

Target represents a [CDP target](https://chromedevtools.github.io/devtools-protocol/tot/Target/). In CDP a target is something that can be debugged, such as a frame, a page or a worker.

### Signature

```typescript
export declare abstract class Target
```

## Remarks

With CDP, Puppeteer reports all targets that it attaches to. This includes `"tab"` targets and targets with a [subtype](./puppeteer.target.subtype.md), such as prerendered pages. Each tab has a `"tab"` target and a `"page"` target with the same URL. To find the target that shows the content of a tab, check the type and the subtype:

```ts
const target = await browser.waitForTarget(target => {
  return (
    target.type() === 'page' &&
    !target.subtype() &&
    target.url() === 'https://www.example.com/'
  );
});
```

The constructor for this class is marked as internal. Third-party code should not call the constructor directly or create subclasses that extend the `Target` class.

## Properties

<table><thead><tr><th>

Property

</th><th>

Modifiers

</th><th>

Type

</th><th>

Description

</th></tr></thead>
<tbody><tr><td>

<span id="logger">logger</span>

</td><td>

`protected`

</td><td>

[Logger](./puppeteer.logger.md)

</td><td>

</td></tr>
</tbody></table>

## Methods

<table><thead><tr><th>

Method

</th><th>

Modifiers

</th><th>

Description

</th></tr></thead>
<tbody><tr><td>

<span id="aspage">[asPage()](./puppeteer.target.aspage.md)</span>

</td><td>

</td><td>

Forcefully creates a page for a target of any type. It is useful if you want to handle a CDP target of type `other` as a page. If you deal with a regular page target, use [Target.page()](./puppeteer.target.page.md).

**Remarks:**

For a `"tab"` target, forces a page for the child target that shows the content of the tab, and throws if the tab has no such child yet. Throws for a target with the `"prerender"` [subtype](./puppeteer.target.subtype.md).

</td></tr>
<tr><td>

<span id="browser">[browser()](./puppeteer.target.browser.md)</span>

</td><td>

</td><td>

Get the browser the target belongs to.

</td></tr>
<tr><td>

<span id="browsercontext">[browserContext()](./puppeteer.target.browsercontext.md)</span>

</td><td>

</td><td>

Get the browser context the target belongs to.

</td></tr>
<tr><td>

<span id="close">[close()](./puppeteer.target.close.md)</span>

</td><td>

</td><td>

**_(Experimental)_** Closes the target.

**Remarks:**

It does not create a [Page](./puppeteer.page.md) for the target, so it also closes a page target whose page could not be created. It does not run `beforeunload` handlers.

Throws if the target does not support closing, for example the browser target, the target of a frame or a dedicated worker.

Chrome destroys a service worker only after all CDP sessions attached to it detach. While a different session, for example one from [Target.createCDPSession()](./puppeteer.target.createcdpsession.md), stays attached to a service worker, `close()` might not resolve.

</td></tr>
<tr><td>

<span id="createcdpsession">[createCDPSession()](./puppeteer.target.createcdpsession.md)</span>

</td><td>

</td><td>

Creates a Chrome Devtools Protocol session attached to the target.

</td></tr>
<tr><td>

<span id="isunloaded">[isUnloaded()](./puppeteer.target.isunloaded.md)</span>

</td><td>

</td><td>

Returns `true` if the target is a `"tab"` target and the tab has no loaded document, for example after a discard, after session restore without a load, or after a renderer crash.

**Remarks:**

An unloaded tab without a page target (for example, a discarded tab or a tab that session restore did not load yet) returns `null` from [Target.page()](./puppeteer.target.page.md), throws from [Target.asPage()](./puppeteer.target.aspage.md), and is not included in [Browser.pages()](./puppeteer.browser.pages.md). A crashed tab keeps its page target, so [Target.page()](./puppeteer.target.page.md) still returns its [Page](./puppeteer.page.md).

A [Page](./puppeteer.page.md) that is open when its tab is discarded closes. When the tab loads again, it gets a new page target and a new [Page](./puppeteer.page.md).

Puppeteer emits `targetchanged` for the tab target when its unloaded state changes.

Only supported for Chrome and the CDP protocol. With WebDriver BiDi, returns `false`.

</td></tr>
<tr><td>

<span id="load">[load(options)](./puppeteer.target.load.md)</span>

</td><td>

</td><td>

**_(Experimental)_** Loads an unloaded `"tab"` target without focusing the tab, waits for its initial navigation to finish, and returns its [Page](./puppeteer.page.md).

**Remarks:**

If the tab already has a primary page target (for example, it is already loaded or crashed), returns its [Page](./puppeteer.page.md) without reloading or waiting for a navigation.

Throws if the target is not of type `"tab"` or is already closed. Rejects if the tab closes or the browser disconnects while loading, if the load times out, or if `signal` aborts.

Only supported for Chrome and the CDP protocol. With WebDriver BiDi, throws [UnsupportedOperation](./puppeteer.unsupportedoperation.md).

</td></tr>
<tr><td>

<span id="opener">[opener()](./puppeteer.target.opener.md)</span>

</td><td>

</td><td>

Get the target that opened this target. Top-level targets return `null`.

</td></tr>
<tr><td>

<span id="page">[page()](./puppeteer.target.page.md)</span>

</td><td>

</td><td>

Returns the [Page](./puppeteer.page.md) of the target, or `null` if the target has no page.

**Remarks:**

- A `"tab"` target and its primary `"page"` target return the same [Page](./puppeteer.page.md). - A target with the `"prerender"` [subtype](./puppeteer.target.subtype.md) returns `null`. After Chrome activates the prerendered page, the target returns the [Page](./puppeteer.page.md) of the tab. - Targets that are not of type `"page"`, `"tab"`, `"webview"` or `"background_page"` return `null`.

</td></tr>
<tr><td>

<span id="parent">[parent()](./puppeteer.target.parent.md)</span>

</td><td>

</td><td>

Returns the target that Puppeteer attached this target through. For example, the parent of a `"page"` target is the `"tab"` target of its tab. Returns `undefined` for top-level targets, such as `"tab"` targets.

**Remarks:**

Only supported for Chrome and the CDP protocol. With WebDriver BiDi, returns `undefined`.

</td></tr>
<tr><td>

<span id="subtype">[subtype()](./puppeteer.target.subtype.md)</span>

</td><td>

</td><td>

Returns the subtype of the target, as CDP reports it. For example, a prerendered page has the subtype `"prerender"`. Returns `undefined` if the target has no subtype.

**Remarks:**

Only supported for Chrome and the CDP protocol. With WebDriver BiDi, returns `undefined`.

</td></tr>
<tr><td>

<span id="type">[type()](./puppeteer.target.type.md)</span>

</td><td>

</td><td>

Identifies what kind of target this is.

**Remarks:**

See [docs](https://developer.chrome.com/extensions/background_pages) for more info about background pages.

</td></tr>
<tr><td>

<span id="url">[url()](./puppeteer.target.url.md)</span>

</td><td>

</td><td>

Returns the URL of the target.

**Remarks:**

For a `"tab"` target with CDP, `url()` returns the URL of its primary child target and falls back to the tab target's own URL when no primary child has a URL (for example, when the tab is unloaded).

During normal navigations, `targetchanged` fires on the `"page"` target and not on the `"tab"` target. Callers using [Browser.waitForTarget()](./puppeteer.browser.waitfortarget.md) to wait for a URL should therefore match the `"page"` target.

</td></tr>
<tr><td>

<span id="worker">[worker()](./puppeteer.target.worker.md)</span>

</td><td>

</td><td>

If the target is not of type `"service_worker"` or `"shared_worker"`, returns `null`.

</td></tr>
</tbody></table>
