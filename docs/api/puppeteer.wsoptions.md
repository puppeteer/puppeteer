---
sidebar_label: WsOptions
---

# WsOptions interface

Options for the WebSocket connection to the browser.

### Signature

```typescript
export interface WsOptions
```

## Remarks

Only used in the Node.js environment.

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

<span id="handshaketimeout">handshakeTimeout</span>

</td><td>

`optional`

</td><td>

number

</td><td>

Time in milliseconds to wait for the WebSocket opening handshake before failing. Without it, connecting to a host that accepts the TCP connection but never answers the upgrade request waits until the operating system gives up. Node.js only.

</td><td>

no timeout

</td></tr>
<tr><td>

<span id="headers">headers</span>

</td><td>

`optional`

</td><td>

Record&lt;string, string&gt;

</td><td>

Headers to use for the web socket connection.

</td><td>

</td></tr>
<tr><td>

<span id="keepalive">keepAlive</span>

</td><td>

`optional`

</td><td>

boolean

</td><td>

Whether to send WebSocket pings and drop the connection when a pong does not come back within the same interval. Detects a connection that died without a close frame, which otherwise leaves calls hanging until `protocolTimeout`.

</td><td>

`false`

</td></tr>
<tr><td>

<span id="keepaliveintervalms">keepAliveIntervalMs</span>

</td><td>

`optional`

</td><td>

number

</td><td>

Ping period in milliseconds. Only used when [WsOptions.keepAlive](./puppeteer.wsoptions.md#keepalive) is set.

</td><td>

`30_000`

</td></tr>
<tr><td>

<span id="maxpayload">maxPayload</span>

</td><td>

`optional`

</td><td>

number

</td><td>

Maximum size in bytes of a single message received from the browser. Messages exceeding it close the connection. Raise it when a protocol response, such as a large PDF, does not fit.

</td><td>

`256 * 1024 * 1024`

</td></tr>
<tr><td>

<span id="onresponseheaders">onResponseHeaders</span>

</td><td>

`optional`

</td><td>

(headers: Record&lt;string, string \| string\[\] \| undefined&gt;) =&gt; void

</td><td>

Called with the HTTP response headers from the WebSocket upgrade handshake (`101 Switching Protocols`) before the connection resolves. Header names are lowercased. Node.js only.

</td><td>

</td></tr>
</tbody></table>
