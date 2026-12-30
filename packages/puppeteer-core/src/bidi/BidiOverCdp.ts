/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {ProtocolMapping} from 'devtools-protocol/types/protocol-mapping.js';

import {BidiMapper} from '../../third_party/chromium-bidi/chromium-bidi.js';
import {
  CDPSessionEvent,
  type CDPEvents,
  type CDPSession,
} from '../api/CDPSession.js';
import type {Connection as CdpConnection} from '../cdp/Connection.js';
import type {ConnectionTransport} from '../common/ConnectionTransport.js';
import type {DebugPrefix, Logger} from '../common/Debug.js';
import {TargetCloseError} from '../common/Errors.js';
import type {Handler} from '../common/EventEmitter.js';

import {BidiConnection} from './Connection.js';

const scheduleMacrotask =
  typeof setImmediate === 'function'
    ? setImmediate
    : (callback: () => void) => {
        setTimeout(callback, 0);
      };

/**
 * @internal
 */
export async function connectBidiOverCdp(
  cdp: CdpConnection,
  logger: Logger,
): Promise<BidiConnection> {
  const bidiServerLogger = logger
    ? (prefix: string): ((...args: unknown[]) => void) | undefined => {
        return logger(`bidi:${prefix}` as DebugPrefix);
      }
    : undefined;

  const transportBiDi = new NoOpTransport();
  const cdpConnectionAdapter = new CdpConnectionAdapter(cdp);
  let bidiServer: BidiMapper.BidiServer | undefined;
  let closed = false;
  let forceClosed = false;
  let pendingResponses = 0;
  let pendingDisconnectClose = false;
  const onCdpDisconnected = () => {
    closeResources();
    if (pendingResponses > 0) {
      pendingDisconnectClose = true;
    } else {
      pptrTransport.onclose?.();
    }
  };
  const closeResources = () => {
    if (closed) {
      return;
    }
    closed = true;
    cdp.off(CDPSessionEvent.Disconnected, onCdpDisconnected);
    bidiServer?.close();
    cdpConnectionAdapter.close();
  };
  const pptrTransport: ConnectionTransport = {
    send(message: string): void {
      // Forwards a BiDi command sent by Puppeteer to the input of the BidiServer.
      transportBiDi.emitMessage(JSON.parse(message));
    },
    close(): void {
      forceClosed = true;
      pendingDisconnectClose = false;
      closeResources();
      cdp.dispose();
    },
    onmessage(_message: string): void {
      // The method is overridden by the Connection.
    },
  };
  transportBiDi.on('bidiResponse', (message: object) => {
    // Forwards a BiDi event sent by BidiServer to Puppeteer.
    // Dispatch in a macrotask (matching PipeTransport and ws
    // allowSynchronousEvents: false) so microtasks from each BiDi message
    // drain before the next message runs.
    if (forceClosed) {
      return;
    }
    const raw = JSON.stringify(message);
    pendingResponses++;
    scheduleMacrotask(() => {
      pendingResponses--;
      if (!forceClosed) {
        pptrTransport.onmessage?.(raw);
      }
      if (pendingDisconnectClose && pendingResponses === 0) {
        pendingDisconnectClose = false;
        pptrTransport.onclose?.();
      }
    });
  });
  const pptrBiDiConnection = new BidiConnection(
    cdp.url(),
    pptrTransport,
    cdp._idGenerator,
    cdp.delay,
    cdp.timeout,
    logger,
  );
  if (cdp._closed) {
    onCdpDisconnected();
    return pptrBiDiConnection;
  }
  cdp.on(CDPSessionEvent.Disconnected, onCdpDisconnected);
  try {
    bidiServer = await BidiMapper.BidiServer.createAndStart(
      transportBiDi,
      cdpConnectionAdapter,
      cdpConnectionAdapter.browserClient(),
      /* selfTargetId= */ '',
      undefined,
      bidiServerLogger,
    );
  } catch (error) {
    forceClosed = true;
    pendingDisconnectClose = false;
    closeResources();
    pptrBiDiConnection.unbind();
    throw error;
  }
  if (closed) {
    bidiServer.close();
  }
  return pptrBiDiConnection;
}

/**
 * Manages CDPSessions for BidiServer.
 * @internal
 */
class CdpConnectionAdapter {
  #cdp: CdpConnection;
  #adapters = new Map<CDPSession, CDPClientAdapter<CDPSession>>();
  #browserCdpConnection: CDPClientAdapter<CdpConnection>;

  constructor(cdp: CdpConnection) {
    this.#cdp = cdp;
    this.#browserCdpConnection = new CDPClientAdapter(cdp);
  }

  browserClient(): CDPClientAdapter<CdpConnection> {
    return this.#browserCdpConnection;
  }

  getCdpClient(id: string) {
    const session = this.#cdp.session(id);
    if (!session) {
      throw new Error(`Unknown CDP session with id ${id}`);
    }
    if (!this.#adapters.has(session)) {
      const adapter = new CDPClientAdapter(
        session,
        id,
        this.#browserCdpConnection,
      );
      this.#adapters.set(session, adapter);
      return adapter;
    }
    return this.#adapters.get(session)!;
  }

  close() {
    this.#browserCdpConnection.close();
    for (const adapter of this.#adapters.values()) {
      adapter.close();
    }
  }
}

/**
 * Wrapper on top of CDPSession/CDPConnection to satisfy CDP interface that
 * BidiServer needs.
 *
 * @internal
 */
class CDPClientAdapter<T extends CDPSession | CdpConnection>
  extends BidiMapper.EventEmitter<CDPEvents>
  implements BidiMapper.CdpClient
{
  #closed = false;
  #client: T;
  sessionId: string | undefined = undefined;
  #browserClient?: BidiMapper.CdpClient;

  constructor(
    client: T,
    sessionId?: string,
    browserClient?: BidiMapper.CdpClient,
  ) {
    super();
    this.#client = client;
    this.sessionId = sessionId;
    this.#browserClient = browserClient;
    this.#client.on('*', this.#forwardMessage as Handler<any>);
  }

  browserClient(): BidiMapper.CdpClient {
    return this.#browserClient!;
  }

  #forwardMessage = <T extends keyof CDPEvents>(
    method: T,
    event: CDPEvents[T],
  ) => {
    this.emit(method, event);
  };

  async sendCommand<T extends keyof ProtocolMapping.Commands>(
    method: T,
    ...params: ProtocolMapping.Commands[T]['paramsType']
  ): Promise<ProtocolMapping.Commands[T]['returnType']> {
    if (this.#closed) {
      return;
    }
    try {
      return await this.#client.send(method, ...params);
    } catch (err) {
      if (this.#closed) {
        return;
      }
      throw err;
    }
  }

  close() {
    this.#client.off('*', this.#forwardMessage as Handler<any>);
    this.#closed = true;
  }

  isCloseError(error: unknown): boolean {
    return error instanceof TargetCloseError;
  }
}

/**
 * This transport is given to the BiDi server instance and allows Puppeteer
 * to send and receive commands to the BiDiServer.
 * @internal
 */
class NoOpTransport
  extends BidiMapper.EventEmitter<{
    bidiResponse: any;
  }>
  implements BidiMapper.BidiTransport
{
  #onMessage: (message: any) => Promise<void> | void = async (
    _m: any,
  ): Promise<void> => {
    return;
  };

  emitMessage(message: any) {
    void this.#onMessage(message);
  }

  setOnMessage(onMessage: (message: any) => Promise<void> | void): void {
    this.#onMessage = onMessage;
  }

  async sendMessage(message: any): Promise<void> {
    this.emit('bidiResponse', message);
  }

  close() {
    this.#onMessage = async (_m: any): Promise<void> => {
      return;
    };
  }
}
