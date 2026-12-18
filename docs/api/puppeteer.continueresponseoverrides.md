---
sidebar_label: ContinueResponseOverrides
---

# ContinueResponseOverrides interface

Overrides for an intercepted response that is continued.

### Signature

```typescript
export interface ContinueResponseOverrides
```

## Properties

<table><thead><tr><th>

Property

</th><th>

Modifiers

</th><th>

Type

</th><th>

Description

</th><th>

Default

</th></tr></thead>
<tbody><tr><td>

<span id="headers">headers</span>

</td><td>

`optional`

</td><td>

[HeadersInput](./puppeteer.headersinput.md)

</td><td>

Replaces all response headers. Either a [Headers](https://developer.mozilla.org/en-US/docs/Web/API/Headers) instance or a plain record of headers.

</td><td>

</td></tr>
<tr><td>

<span id="status">status</span>

</td><td>

`optional`

</td><td>

number

</td><td>

</td><td>

</td></tr>
<tr><td>

<span id="statustext">statusText</span>

</td><td>

`optional`

</td><td>

string

</td><td>

Defaults to the standard reason phrase for `status`.

</td><td>

</td></tr>
</tbody></table>
