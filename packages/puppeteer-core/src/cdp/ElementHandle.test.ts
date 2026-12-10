/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {afterEach, beforeEach, describe, it} from 'node:test';

import type {Protocol} from 'devtools-protocol';
import expect from 'expect';
import sinon from 'sinon';

import type {CDPSession} from '../api/CDPSession.js';
import {EventEmitter} from '../common/EventEmitter.js';
import {TimeoutSettings} from '../common/TimeoutSettings.js';
import {AsyncIterableUtil} from '../util/AsyncIterableUtil.js';
import {Deferred} from '../util/Deferred.js';
import {disposeSymbol} from '../util/disposable.js';

import type {CdpElementHandle} from './ElementHandle.js';
import type {ExecutionContext} from './ExecutionContext.js';
import type {CdpFrame} from './Frame.js';
import {IsolatedWorld} from './IsolatedWorld.js';
import {MAIN_WORLD, PUPPETEER_WORLD} from './IsolatedWorlds.js';
import {CdpJSHandle} from './JSHandle.js';

type StubContext = EventEmitter<{disposed: undefined}> &
  ExecutionContext & {
    evaluate: sinon.SinonStub;
  };

function createContext(id: number): StubContext {
  const emitter = new EventEmitter<{disposed: undefined}>();
  return Object.assign(emitter, {
    id,
    evaluate: sinon.stub().resolves(false),
    [disposeSymbol]: sinon.stub().callsFake(() => {
      emitter.emit('disposed', undefined);
    }),
  }) as unknown as StubContext;
}

function createClientSendStub(describeNodeId = 42): sinon.SinonStub {
  const clientSend = sinon.stub().resolves({});
  clientSend
    .withArgs('DOM.describeNode')
    .resolves({node: {backendNodeId: describeNodeId, frameId: 'child-frame'}});
  clientSend
    .withArgs('DOM.resolveNode')
    .callsFake(
      async (
        _method: string,
        params: Protocol.DOM.ResolveNodeRequest,
      ): Promise<Protocol.DOM.ResolveNodeResponse> => {
        return {
          object: {
            type: 'object',
            subtype: 'node',
            objectId: `obj-${params.executionContextId}-${params.backendNodeId}`,
          },
        };
      },
    );
  return clientSend;
}

function createTestWorlds(frameId = 'frame-1', setInitialContexts = true) {
  const clientSend = createClientSendStub();
  const client = {send: clientSend} as unknown as CDPSession;
  const childFrame = {_id: 'child-frame'} as unknown as CdpFrame;

  const logger = sinon.stub();
  const timeoutSettings = new TimeoutSettings();

  const frame = {
    _id: frameId,
    _loaderId: 'loader-1',
    _frameManager: {
      frame: sinon.stub().withArgs('child-frame').returns(childFrame),
    },
    client,
    url: sinon.stub().returns('https://example.com'),
    clearDocumentHandle: sinon.stub(),
    mainRealm: () => {
      return mainWorld;
    },
    isolatedRealm: () => {
      return isolatedWorld;
    },
  } as unknown as CdpFrame & {
    _id: string;
    client: CDPSession;
    _loaderId: string;
  };

  const mainWorld = new IsolatedWorld(
    frame,
    timeoutSettings,
    MAIN_WORLD,
    logger,
  );
  const isolatedWorld = new IsolatedWorld(
    frame,
    timeoutSettings,
    PUPPETEER_WORLD,
    logger,
  );

  const mainContext = createContext(1);
  const isolatedContext = createContext(2);
  if (setInitialContexts) {
    mainWorld.setContext(mainContext);
    isolatedWorld.setContext(isolatedContext);
  }

  return {
    frame,
    childFrame,
    client,
    clientSend,
    mainWorld,
    isolatedWorld,
    mainContext,
    isolatedContext,
  };
}

describe('CdpElementHandle and IsolatedWorld', () => {
  let frame: CdpFrame & {_id: string; client: CDPSession; _loaderId: string};
  let clientSend: sinon.SinonStub;
  let mainWorld: IsolatedWorld;
  let isolatedWorld: IsolatedWorld;
  let mainContext: StubContext;
  let isolatedContext: StubContext;
  let childFrame: CdpFrame;

  beforeEach(() => {
    ({
      frame,
      clientSend,
      mainWorld,
      isolatedWorld,
      mainContext,
      isolatedContext,
      childFrame,
    } = createTestWorlds());
  });

  afterEach(() => {
    sinon.restore();
  });

  describe('backendNodeId caching and adoption', () => {
    it('seeds backendNodeId in adoptBackendNode and skips DOM.describeNode on adoptHandle', async () => {
      const handle = (await mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;

      sinon.assert.calledOnceWithExactly(clientSend, 'DOM.resolveNode', {
        backendNodeId: 99,
        executionContextId: 1,
      });
      sinon.resetHistory();

      expect(await handle.backendNodeId()).toBe(99);
      const adopted = await isolatedWorld.adoptHandle(handle);
      expect(await adopted.backendNodeId()).toBe(99);

      sinon.assert.neverCalledWith(clientSend, 'DOM.describeNode');
      sinon.assert.calledOnceWithExactly(clientSend, 'DOM.resolveNode', {
        backendNodeId: 99,
        executionContextId: 2,
      });
    });

    it('validates liveness via DOM.describeNode before Autofill.trigger and rejects on frameId swap', async () => {
      const handle = (await mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      clientSend
        .withArgs('DOM.describeNode')
        .resolves({node: {backendNodeId: 99}});
      sinon.resetHistory();

      await handle.autofill({
        address: {fields: [{name: 'ADDRESS_HOME_CITY', value: 'London'}]},
      });

      sinon.assert.callCount(clientSend, 2);
      sinon.assert.calledWithExactly(clientSend.firstCall, 'DOM.describeNode', {
        objectId: 'obj-1-99',
      });
      sinon.assert.calledWithExactly(
        clientSend.secondCall,
        'Autofill.trigger',
        {
          fieldId: 99,
          frameId: 'frame-1',
          card: undefined,
          address: {fields: [{name: 'ADDRESS_HOME_CITY', value: 'London'}]},
        },
      );

      // Mutate frame._id mid-flight (simulating swapFrameTree / updateId).
      sinon.resetHistory();
      clientSend.withArgs('DOM.describeNode').callsFake(async () => {
        frame._id = 'frame-swapped';
        return {node: {backendNodeId: 99}};
      });

      await expect(
        handle.autofill({
          address: {fields: [{name: 'ADDRESS_HOME_CITY', value: 'Paris'}]},
        }),
      ).rejects.toThrow('Execution context was destroyed');
      sinon.assert.neverCalledWith(clientSend, 'Autofill.trigger');
    });

    it('caches backendNodeId on both source and target handles on first adoptHandle', async () => {
      const handle = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'obj-1-initial',
      }) as CdpElementHandle<Element>;

      const adopted = await isolatedWorld.adoptHandle(handle);
      sinon.assert.callCount(clientSend, 2);
      sinon.assert.calledWithExactly(clientSend.firstCall, 'DOM.describeNode', {
        objectId: 'obj-1-initial',
      });
      sinon.assert.calledWithExactly(clientSend.secondCall, 'DOM.resolveNode', {
        backendNodeId: 42,
        executionContextId: 2,
      });

      sinon.resetHistory();
      expect(await handle.backendNodeId()).toBe(42);
      expect(await adopted.backendNodeId()).toBe(42);
      sinon.assert.notCalled(clientSend);
    });

    it('reuses cached backendNodeId in transferHandle and disposes the source handle', async () => {
      const source = (await isolatedWorld.adoptBackendNode(
        77,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      const transferred = await mainWorld.transferHandle(source);

      expect(source.disposed).toBe(true);
      expect(transferred.realm).toBe(mainWorld);
      sinon.assert.neverCalledWith(clientSend, 'DOM.describeNode');
      sinon.assert.callCount(clientSend, 2);
      sinon.assert.calledWithExactly(clientSend.firstCall, 'DOM.resolveNode', {
        backendNodeId: 77,
        executionContextId: 1,
      });
      sinon.assert.calledWithExactly(
        clientSend.secondCall,
        'Runtime.releaseObject',
        {objectId: 'obj-2-77'},
      );

      sinon.resetHistory();
      expect(await transferred.backendNodeId()).toBe(77);
      sinon.assert.notCalled(clientSend);
    });

    it('reuses cached backendNodeId in uploadFile without extra DOM.describeNode calls', async () => {
      const input = (await mainWorld.adoptBackendNode(
        88,
      )) as CdpElementHandle<HTMLInputElement>;
      sinon.resetHistory();

      await input.uploadFile('/tmp/example.txt');

      sinon.assert.neverCalledWith(clientSend, 'DOM.describeNode');
      sinon.assert.calledWithExactly(clientSend.firstCall, 'DOM.resolveNode', {
        backendNodeId: 88,
        executionContextId: 2,
      });
      sinon.assert.calledWithExactly(
        clientSend.secondCall,
        'DOM.setFileInputFiles',
        {
          objectId: 'obj-2-88',
          files: ['/tmp/example.txt'],
          backendNodeId: 88,
        },
      );
    });

    it('rejects uploadFile if context changes during evaluate before setting files', async () => {
      const input = (await mainWorld.adoptBackendNode(
        88,
      )) as CdpElementHandle<HTMLInputElement>;
      isolatedContext.evaluate.callsFake(async () => {
        // Simulate a cross-origin navigation while evaluate is in flight.
        frame._loaderId = 'loader-2';
        isolatedWorld.setContext(createContext(4));
        return false;
      });
      sinon.resetHistory();

      await expect(input.uploadFile('/tmp/secret.txt')).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.setFileInputFiles');
    });

    it('fails closed in uploadFile when context is undefined or handle is disposed mid-flight', async () => {
      const input = (await isolatedWorld.adoptBackendNode(
        88,
      )) as CdpElementHandle<HTMLInputElement>;
      isolatedContext[disposeSymbol]();
      sinon.stub(input, 'evaluate').resolves(false);
      sinon.resetHistory();

      await expect(input.uploadFile('/tmp/secret.txt')).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.setFileInputFiles');

      // Concurrent disposal during evaluate must reject with disposed error.
      const freshContext = createContext(5);
      isolatedWorld.setContext(freshContext);
      const input2 = (await isolatedWorld.adoptBackendNode(
        89,
      )) as CdpElementHandle<HTMLInputElement>;
      freshContext.evaluate.callsFake(async () => {
        await input2.dispose();
        return false;
      });
      sinon.resetHistory();

      await expect(input2.uploadFile('/tmp/secret.txt')).rejects.toThrow(
        'Attempted to use disposed CdpElementHandle.',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.setFileInputFiles');

      // Zero-file path must also fail closed when context changes or handle
      // is disposed during the initial evaluate(element => element.multiple).
      const clearContext = createContext(6);
      isolatedWorld.setContext(clearContext);
      const input3 = (await isolatedWorld.adoptBackendNode(
        90,
      )) as CdpElementHandle<HTMLInputElement>;
      clearContext.evaluate.callsFake(async () => {
        clearContext[disposeSymbol]();
        return false;
      });
      await expect(input3.uploadFile()).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.calledOnce(clearContext.evaluate);

      const disposeClearContext = createContext(7);
      isolatedWorld.setContext(disposeClearContext);
      const input4 = (await isolatedWorld.adoptBackendNode(
        91,
      )) as CdpElementHandle<HTMLInputElement>;
      disposeClearContext.evaluate.callsFake(async () => {
        await input4.dispose();
        return false;
      });
      await expect(input4.uploadFile()).rejects.toThrow(
        'Attempted to use disposed CdpElementHandle.',
      );
      sinon.assert.calledOnce(disposeClearContext.evaluate);
    });

    it('falls back to DOM.describeNode on target session for cross-session handles', async () => {
      const other = createTestWorlds('oopif-frame');
      const otherHandle = (await other.mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      await mainWorld.adoptHandle(otherHandle);

      sinon.assert.calledWithExactly(clientSend.firstCall, 'DOM.describeNode', {
        objectId: 'obj-1-99',
      });
      sinon.assert.calledWithExactly(clientSend.secondCall, 'DOM.resolveNode', {
        backendNodeId: 42,
        executionContextId: 1,
      });
    });

    it('rejects cross-session fallback adoption when disposed or target state changes', async () => {
      const other = createTestWorlds('oopif-frame');
      const disposedOther = (await other.mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      await disposedOther.dispose();
      sinon.resetHistory();

      await expect(mainWorld.adoptHandle(disposedOther)).rejects.toThrow(
        'Attempted to use disposed CdpElementHandle.',
      );
      sinon.assert.notCalled(clientSend);

      // Mutate target loaderId while fallback DOM.describeNode is in flight.
      const liveOther = (await other.mainWorld.adoptBackendNode(
        100,
      )) as CdpElementHandle<Element>;
      clientSend.withArgs('DOM.describeNode').callsFake(async () => {
        frame._loaderId = 'loader-2';
        return {node: {backendNodeId: 42}};
      });
      sinon.resetHistory();

      await expect(mainWorld.adoptHandle(liveOther)).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');

      // Replace target ExecutionContext without changing _loaderId (even when
      // _loaderId is '', e.g. an attached page before lifecycleEvent('init')).
      frame._loaderId = '';
      clientSend.withArgs('DOM.describeNode').callsFake(async () => {
        mainWorld.setContext(createContext(3));
        return {node: {backendNodeId: 42}};
      });
      sinon.resetHistory();

      await expect(mainWorld.adoptHandle(liveOther)).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    it('rejects adoptBackendNode if session or loader changes while waiting for context', async () => {
      const setup = createTestWorlds('frame-adopt-toctou', false);
      const adoptPromise = setup.mainWorld.adoptBackendNode(99);

      // Loaded frame navigates before the replacement context arrives.
      setup.frame._loaderId = 'loader-2';
      setup.mainWorld.setContext(createContext(3));

      await expect(adoptPromise).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(setup.clientSend, 'DOM.resolveNode');

      // In-place session swap while adoptBackendNode awaits context must reject.
      const swapSetup = createTestWorlds('frame-adopt-swap', false);
      const swapPromise = swapSetup.mainWorld.adoptBackendNode(99);
      const swappedSend = createClientSendStub();
      swapSetup.frame.client = {send: swappedSend} as unknown as CDPSession;
      swapSetup.mainWorld.setContext(createContext(4));

      await expect(swapPromise).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(swapSetup.clientSend, 'DOM.resolveNode');
      sinon.assert.neverCalledWith(swappedSend, 'DOM.resolveNode');

      // Initial startup transition from empty _loaderId '' must still succeed.
      const startup = createTestWorlds('frame-startup', false);
      startup.frame._loaderId = '';
      const startupPromise = startup.mainWorld.adoptBackendNode(99);
      startup.frame._loaderId = 'loader-initial';
      startup.mainWorld.setContext(createContext(1));

      using handle = await startupPromise;
      expect(handle.id).toBe('obj-1-99');
    });

    it('throws disposed-handle error when handle is disposed while adoptHandle awaits target context', async () => {
      const setup = createTestWorlds('frame-dispose-race', false);
      setup.mainWorld.setContext(setup.mainContext);
      const handle = (await setup.mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      const adoptPromise = setup.isolatedWorld.adoptHandle(handle);
      await handle.dispose();
      setup.isolatedWorld.setContext(setup.isolatedContext);

      await expect(adoptPromise).rejects.toThrow(
        'Attempted to use disposed CdpElementHandle.',
      );
      sinon.assert.neverCalledWith(setup.clientSend, 'DOM.resolveNode');
    });

    it('rejects disposed handles without issuing CDP calls', async () => {
      const handle = (await mainWorld.adoptBackendNode(
        55,
      )) as CdpElementHandle<Element>;
      await handle.dispose();
      sinon.resetHistory();

      expect(() => {
        return handle.backendNodeId();
      }).toThrow('Attempted to use disposed CdpElementHandle.');
      await expect(isolatedWorld.adoptHandle(handle)).rejects.toThrow(
        'Attempted to use disposed CdpElementHandle.',
      );
      await expect(isolatedWorld.transferHandle(handle)).rejects.toThrow(
        'Attempted to use disposed CdpElementHandle.',
      );
      sinon.assert.notCalled(clientSend);
    });

    it('populates cached backendNodeId from contentFrame', async () => {
      const handle = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'obj-iframe',
      }) as CdpElementHandle<HTMLIFrameElement>;

      expect(await handle.contentFrame()).toBe(childFrame);
      sinon.assert.calledOnceWithExactly(clientSend, 'DOM.describeNode', {
        objectId: 'obj-iframe',
      });

      sinon.resetHistory();
      expect(await handle.backendNodeId()).toBe(42);
      sinon.assert.notCalled(clientSend);
    });

    it('invalidates cached backendNodeId when ExecutionContext is replaced without loaderId change', async () => {
      const handle = (await mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<HTMLInputElement>;
      sinon.resetHistory();

      // Replace contexts without mutating _loaderId to test context identity.
      mainWorld.setContext(createContext(3));
      isolatedWorld.setContext(createContext(4));
      clientSend
        .withArgs('DOM.describeNode')
        .rejects(new Error('Cannot find context with specified id'));

      await expect(handle.backendNodeId()).rejects.toThrow(
        'Cannot find context with specified id',
      );
      await expect(
        handle.autofill({
          address: {fields: [{name: 'ADDRESS_HOME_CITY', value: 'London'}]},
        }),
      ).rejects.toThrow('Cannot find context with specified id');
      await expect(handle.uploadFile('/tmp/secret.txt')).rejects.toThrow(
        'Cannot find context with specified id',
      );
      await expect(isolatedWorld.adoptHandle(handle)).rejects.toThrow(
        'Cannot find context with specified id',
      );
      await expect(isolatedWorld.transferHandle(handle)).rejects.toThrow(
        'Cannot find context with specified id',
      );

      sinon.assert.neverCalledWith(clientSend, 'Autofill.trigger');
      sinon.assert.neverCalledWith(clientSend, 'DOM.setFileInputFiles');
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    it('invalidates cached backendNodeId when ExecutionContext is disposed', async () => {
      const handle = (await mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      mainContext[disposeSymbol]();
      clientSend
        .withArgs('DOM.describeNode')
        .rejects(new Error('Cannot find context with specified id'));

      await expect(handle.backendNodeId()).rejects.toThrow(
        'Cannot find context with specified id',
      );
      sinon.resetHistory();
      await expect(isolatedWorld.adoptHandle(handle)).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.describeNode');
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    describe('in-place CDPSession swap (split-brain)', () => {
      it('invalidates cache and rejects handle operations when session swaps without disposing contexts', async () => {
        const setup = createTestWorlds('frame-swap-ops');
        const handle = (await setup.mainWorld.adoptBackendNode(
          99,
        )) as CdpElementHandle<HTMLInputElement>;
        const isolatedInput = (await setup.isolatedWorld.adoptBackendNode(
          99,
        )) as CdpElementHandle<HTMLInputElement>;
        sinon.resetHistory();

        const swappedSend = createClientSendStub();
        swappedSend
          .withArgs('DOM.describeNode')
          .rejects(new Error('Could not find object with given id'));
        swappedSend.withArgs('Accessibility.queryAXTree').resolves({
          nodes: [
            {
              nodeId: 'ax-1',
              ignored: false,
              role: {type: 'role', value: 'button'},
              backendDOMNodeId: 1,
            },
          ],
        });
        setup.frame.client = {send: swappedSend} as unknown as CDPSession;

        await expect(handle.backendNodeId()).rejects.toThrow(
          'Could not find object with given id',
        );
        await expect(
          handle.autofill({
            address: {fields: [{name: 'ADDRESS_HOME_CITY', value: 'Paris'}]},
          }),
        ).rejects.toThrow('Could not find object with given id');
        await expect(setup.mainWorld.adoptBackendNode(99)).rejects.toThrow(
          'Execution context was destroyed',
        );
        await expect(setup.isolatedWorld.adoptHandle(handle)).rejects.toThrow(
          'Execution context was destroyed',
        );
        await expect(
          isolatedInput.uploadFile('/tmp/secret.txt'),
        ).rejects.toThrow('Execution context was destroyed');
        await expect(
          AsyncIterableUtil.first(handle.queryAXTree(undefined, 'button')),
        ).rejects.toThrow('Execution context was destroyed');

        sinon.assert.neverCalledWith(swappedSend, 'Accessibility.queryAXTree');
        sinon.assert.neverCalledWith(swappedSend, 'Autofill.trigger');
        sinon.assert.neverCalledWith(swappedSend, 'DOM.setFileInputFiles');
        sinon.assert.neverCalledWith(swappedSend, 'DOM.resolveNode');
        sinon.assert.notCalled(setup.isolatedContext.evaluate);
        sinon.assert.notCalled(setup.clientSend);
      });

      it('rejects autofill on split-brain session swap even if DOM.describeNode resolves', async () => {
        const setup = createTestWorlds('frame-swap-autofill');
        const handle = (await setup.mainWorld.adoptBackendNode(
          99,
        )) as CdpElementHandle<HTMLInputElement>;
        sinon.resetHistory();

        const swappedSend = createClientSendStub();
        swappedSend
          .withArgs('DOM.describeNode')
          .resolves({node: {backendNodeId: 99}});
        setup.frame.client = {send: swappedSend} as unknown as CDPSession;

        await expect(
          handle.autofill({
            address: {fields: [{name: 'ADDRESS_HOME_CITY', value: 'Paris'}]},
          }),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(swappedSend, 'Autofill.trigger');
      });

      it('rejects non-main world adoptBackendNode when mainWorld context belongs to old session', async () => {
        // Case 1: isolatedWorld previously had a context that was disposed.
        const disposedIso = createTestWorlds('frame-swap-disposed-iso');
        disposedIso.isolatedContext[disposeSymbol]();
        const swappedSend1 = createClientSendStub();
        disposedIso.frame.client = {
          send: swappedSend1,
        } as unknown as CDPSession;

        await expect(
          disposedIso.isolatedWorld.adoptBackendNode(99),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(swappedSend1, 'DOM.resolveNode');

        // Case 2: isolatedWorld never received a context while mainWorld did.
        const uninitIso = createTestWorlds('frame-swap-uninit-iso', false);
        uninitIso.mainWorld.setContext(uninitIso.mainContext);
        const swappedSend2 = createClientSendStub();
        uninitIso.frame.client = {
          send: swappedSend2,
        } as unknown as CDPSession;

        await expect(
          uninitIso.isolatedWorld.adoptBackendNode(99),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(swappedSend2, 'DOM.resolveNode');
      });

      it('rejects cross-frame adoption when child frame swaps to parent session with stale context', async () => {
        const parent = createTestWorlds('parent-frame');
        const child = createTestWorlds('child-frame');
        const parentHandle = (await parent.mainWorld.adoptBackendNode(
          77,
        )) as CdpElementHandle<Element>;
        child.frame.client = parent.client;
        sinon.resetHistory();

        await expect(child.mainWorld.adoptHandle(parentHandle)).rejects.toThrow(
          'Execution context was destroyed',
        );
        sinon.assert.neverCalledWith(parent.clientSend, 'DOM.resolveNode');
      });
    });

    it('invalidates cached backendNodeId when frame _loaderId changes', async () => {
      const handle = (await mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      frame._loaderId = 'loader-2';
      clientSend
        .withArgs('DOM.describeNode')
        .rejects(new Error('Cannot find context with specified id'));

      await expect(handle.backendNodeId()).rejects.toThrow(
        'Cannot find context with specified id',
      );
      await expect(isolatedWorld.adoptHandle(handle)).rejects.toThrow(
        'Cannot find context with specified id',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    it('rejects adoptHandle when source context changes while waiting for target context', async () => {
      const setup = createTestWorlds('frame-toctou', false);
      setup.mainWorld.setContext(setup.mainContext);
      const handle = (await setup.mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      // isolatedWorld has no context yet, so adoptHandle waits for one.
      const adoptPromise = setup.isolatedWorld.adoptHandle(handle);

      // Navigation replaces mainWorld's context before isolatedWorld initializes.
      setup.frame._loaderId = 'loader-2';
      setup.mainWorld.setContext(createContext(3));
      setup.isolatedWorld.setContext(createContext(4));

      await expect(adoptPromise).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(setup.clientSend, 'DOM.resolveNode');
    });

    it('succeeds in adoptHandle when target context initializes without navigation', async () => {
      const setup = createTestWorlds('frame-init', false);
      setup.mainWorld.setContext(setup.mainContext);
      const handle = (await setup.mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      const adoptPromise = setup.isolatedWorld.adoptHandle(handle);
      setup.isolatedWorld.setContext(setup.isolatedContext);

      const adopted = await adoptPromise;
      expect(adopted.id).toBe('obj-2-99');
      sinon.assert.calledOnceWithExactly(setup.clientSend, 'DOM.resolveNode', {
        backendNodeId: 99,
        executionContextId: 2,
      });
    });

    describe('context wait eligibility and generation pinning', () => {
      it('rejects adoptBackendNode and adoptHandle immediately on disposed MAIN_WORLD', async () => {
        const setup = createTestWorlds('frame-disposed-main');
        setup.frame._loaderId = '';
        setup.mainContext[disposeSymbol]();
        sinon.resetHistory();

        await expect(setup.mainWorld.adoptBackendNode(99)).rejects.toThrow(
          'Execution context was destroyed',
        );

        const uncachedIsolated = setup.isolatedWorld.createCdpHandle({
          type: 'object',
          subtype: 'node',
          objectId: 'obj-2-uncached',
        }) as CdpElementHandle<Element>;
        await expect(
          setup.mainWorld.adoptHandle(uncachedIsolated),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.notCalled(setup.clientSend);
      });

      it('rejects non-main world adoptBackendNode when mainWorld has no live context', async () => {
        const disposedIso = createTestWorlds('frame-no-main-disposed');
        disposedIso.frame._loaderId = '';
        disposedIso.mainContext[disposeSymbol]();
        disposedIso.isolatedContext[disposeSymbol]();
        await expect(
          disposedIso.isolatedWorld.adoptBackendNode(99),
        ).rejects.toThrow('Execution context was destroyed');

        const uninitIso = createTestWorlds('frame-no-main-uninit', false);
        uninitIso.frame._loaderId = '';
        uninitIso.mainWorld.setContext(uninitIso.mainContext);
        uninitIso.mainContext[disposeSymbol]();
        await expect(
          uninitIso.isolatedWorld.adoptBackendNode(99),
        ).rejects.toThrow('Execution context was destroyed');
      });

      it('allows non-main world with prior context to wait on same document when _loaderId is empty', async () => {
        const setup = createTestWorlds('frame-attached-empty-loader');
        setup.frame._loaderId = '';
        setup.isolatedContext[disposeSymbol]();
        const mainHandle = (await setup.mainWorld.adoptBackendNode(
          99,
        )) as CdpElementHandle<Element>;
        sinon.resetHistory();

        const adoptPromise = setup.isolatedWorld.adoptHandle(mainHandle);
        setup.isolatedWorld.setContext(createContext(10));

        using resolved = await adoptPromise;
        expect(resolved.id).toBe('obj-10-99');
      });

      it('allows non-main world with prior context to wait on same loaded document', async () => {
        const setup = createTestWorlds('frame-loaded-same-doc');
        setup.frame._loaderId = 'loader-2';
        setup.isolatedContext[disposeSymbol]();
        sinon.resetHistory();

        const adoptPromise = setup.isolatedWorld.adoptBackendNode(99);
        setup.isolatedWorld.setContext(createContext(14));

        using handle = await adoptPromise;
        expect(handle.id).toBe('obj-14-99');
      });

      it('rejects non-main world waiting with empty _loaderId if _loaderId transitions while waiting', async () => {
        // Case 1: isolatedWorld previously had a context.
        const setup = createTestWorlds('frame-loader-change-prior');
        setup.frame._loaderId = '';
        setup.isolatedContext[disposeSymbol]();
        sinon.resetHistory();

        const priorAdopt = setup.isolatedWorld.adoptBackendNode(99);
        setup.frame._loaderId = 'loader-new';
        setup.isolatedWorld.setContext(createContext(11));

        await expect(priorAdopt).rejects.toThrow(
          'Execution context was destroyed',
        );
        sinon.assert.neverCalledWith(setup.clientSend, 'DOM.resolveNode');

        // Case 2: isolatedWorld never had a context while mainWorld did.
        const uninit = createTestWorlds('frame-loader-change-uninit', false);
        uninit.frame._loaderId = '';
        uninit.mainWorld.setContext(uninit.mainContext);
        const uninitAdopt = uninit.isolatedWorld.adoptBackendNode(99);
        uninit.frame._loaderId = 'loader-new';
        uninit.isolatedWorld.setContext(createContext(20));

        await expect(uninitAdopt).rejects.toThrow(
          'Execution context was destroyed',
        );
        sinon.assert.neverCalledWith(uninit.clientSend, 'DOM.resolveNode');
      });

      it('rejects non-main world waiting with empty _loaderId if mainWorld context changes (BFCache)', async () => {
        const setup = createTestWorlds('frame-bfcache-wait');
        setup.frame._loaderId = '';
        setup.isolatedContext[disposeSymbol]();
        sinon.resetHistory();

        const bfCacheAdopt = setup.isolatedWorld.adoptBackendNode(99);
        setup.mainWorld.setContext(createContext(12));
        setup.isolatedWorld.setContext(createContext(13));

        await expect(bfCacheAdopt).rejects.toThrow(
          'Execution context was destroyed',
        );
        sinon.assert.neverCalledWith(setup.clientSend, 'DOM.resolveNode');
      });

      it('rejects adoptBackendNode when awaited context is replaced synchronously before resume', async () => {
        const setup = createTestWorlds('frame-sync-replace', false);
        const adoptPromise = setup.mainWorld.adoptBackendNode(99);
        setup.mainWorld.setContext(createContext(1));
        setup.mainWorld.setContext(createContext(2));

        await expect(adoptPromise).rejects.toThrow(
          'Execution context was destroyed',
        );
        sinon.assert.neverCalledWith(setup.clientSend, 'DOM.resolveNode');
      });

      it('rejects uninitialized non-main adoptBackendNode if mainWorld navigates or loses context while waiting', async () => {
        // mainWorld transitions undefined -> mainCtx1 -> mainCtx2.
        const navSetup = createTestWorlds('frame-cold-main-nav', false);
        navSetup.frame._loaderId = '';
        const navAdopt = navSetup.isolatedWorld.adoptBackendNode(99);
        navSetup.mainWorld.setContext(createContext(1));
        navSetup.mainWorld.setContext(createContext(2));
        navSetup.isolatedWorld.setContext(createContext(3));

        await expect(navAdopt).rejects.toThrow(
          'Execution context was destroyed',
        );
        sinon.assert.neverCalledWith(navSetup.clientSend, 'DOM.resolveNode');

        // mainWorld transitions undefined -> mainCtx1 -> disposed.
        const lostSetup = createTestWorlds('frame-cold-main-lost', false);
        lostSetup.frame._loaderId = '';
        const lostAdopt = lostSetup.isolatedWorld.adoptBackendNode(99);
        const firstMain = createContext(1);
        lostSetup.mainWorld.setContext(firstMain);
        firstMain[disposeSymbol]();
        lostSetup.isolatedWorld.setContext(createContext(2));

        await expect(lostAdopt).rejects.toThrow(
          'Execution context was destroyed',
        );
        sinon.assert.neverCalledWith(lostSetup.clientSend, 'DOM.resolveNode');
      });

      it('rejects cross-session adoptHandle when target state invalidates during DOM.describeNode', async () => {
        const other = createTestWorlds('other-session');
        const otherHandle = (await other.mainWorld.adoptBackendNode(
          55,
        )) as CdpElementHandle<Element>;

        // MAIN_WORLD receives a transient context and loses it during describe.
        const mainLost = createTestWorlds('main-lost-during-describe', false);
        mainLost.frame._loaderId = '';
        mainLost.clientSend.withArgs('DOM.describeNode').callsFake(async () => {
          const transient = createContext(1);
          mainLost.mainWorld.setContext(transient);
          transient[disposeSymbol]();
          return {node: {backendNodeId: 55}};
        });
        await expect(
          mainLost.mainWorld.adoptHandle(otherHandle),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(mainLost.clientSend, 'DOM.resolveNode');

        // Target loaderId changes during describe (before waiting).
        const loaderMoved = createTestWorlds(
          'loader-moved-during-describe',
          false,
        );
        loaderMoved.frame._loaderId = 'loader-1';
        loaderMoved.clientSend
          .withArgs('DOM.describeNode')
          .callsFake(async () => {
            loaderMoved.frame._loaderId = 'loader-2';
            return {node: {backendNodeId: 55}};
          });
        await expect(
          loaderMoved.mainWorld.adoptHandle(otherHandle),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(loaderMoved.clientSend, 'DOM.resolveNode');
      });

      it('rejects cross-session adoptHandle when target replaces context during DOM.describeNode', async () => {
        const other = createTestWorlds('other-session-replace');
        const otherHandle = (await other.mainWorld.adoptBackendNode(
          55,
        )) as CdpElementHandle<Element>;

        // MAIN_WORLD: ctx1 -> disposed -> ctx2 arrives before describe settles.
        const mainReplaced = createTestWorlds('main-replaced-describe', false);
        mainReplaced.frame._loaderId = '';
        mainReplaced.clientSend
          .withArgs('DOM.describeNode')
          .callsFake(async () => {
            const ctx1 = createContext(1);
            mainReplaced.mainWorld.setContext(ctx1);
            ctx1[disposeSymbol]();
            mainReplaced.mainWorld.setContext(createContext(2));
            return {node: {backendNodeId: 55}};
          });
        await expect(
          mainReplaced.mainWorld.adoptHandle(otherHandle),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(
          mainReplaced.clientSend,
          'DOM.resolveNode',
        );

        // PUPPETEER_WORLD: iso1 -> disposed -> iso2 arrives during describe.
        const isoReplaced = createTestWorlds('iso-replaced-describe', false);
        isoReplaced.frame._loaderId = '';
        isoReplaced.clientSend
          .withArgs('DOM.describeNode')
          .callsFake(async () => {
            const iso1 = createContext(1);
            isoReplaced.isolatedWorld.setContext(iso1);
            iso1[disposeSymbol]();
            isoReplaced.isolatedWorld.setContext(createContext(2));
            return {node: {backendNodeId: 55}};
          });
        await expect(
          isoReplaced.isolatedWorld.adoptHandle(otherHandle),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(isoReplaced.clientSend, 'DOM.resolveNode');

        // PUPPETEER_WORLD: mainWorld navigates main1 -> main2 while iso still
        // has no context during describe (must not re-pin to Document 2).
        const mainNavWhileIsoWaits = createTestWorlds(
          'main-nav-iso-describe',
          false,
        );
        mainNavWhileIsoWaits.frame._loaderId = '';
        mainNavWhileIsoWaits.clientSend
          .withArgs('DOM.describeNode')
          .callsFake(async () => {
            mainNavWhileIsoWaits.mainWorld.setContext(createContext(1));
            mainNavWhileIsoWaits.mainWorld.setContext(createContext(2));
            return {node: {backendNodeId: 55}};
          });
        await expect(
          mainNavWhileIsoWaits.isolatedWorld.adoptHandle(otherHandle),
        ).rejects.toThrow('Execution context was destroyed');
        sinon.assert.neverCalledWith(
          mainNavWhileIsoWaits.clientSend,
          'DOM.resolveNode',
        );
      });
    });

    it('rejects and releases object when context changes while DOM.resolveNode is in flight', async () => {
      // Simulate cross-process ID reuse (new ExecutionContext with same id 1)
      // while DOM.resolveNode is in flight in adoptBackendNode.
      clientSend.withArgs('DOM.resolveNode').callsFake(async () => {
        mainWorld.setContext(createContext(1));
        return {
          object: {
            type: 'object',
            subtype: 'node',
            objectId: 'obj-1-99',
          },
        };
      });

      await expect(mainWorld.adoptBackendNode(99)).rejects.toThrow(
        'Execution context was destroyed',
      );
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      sinon.assert.calledWithExactly(clientSend, 'Runtime.releaseObject', {
        objectId: 'obj-1-99',
      });

      // Same for adoptHandle: target isolatedWorld context replaced mid-flight.
      const setup = createTestWorlds('frame-resolve-adopt');
      const source = (await setup.mainWorld.adoptBackendNode(
        50,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();
      setup.clientSend.withArgs('DOM.resolveNode').callsFake(async () => {
        setup.isolatedWorld.setContext(createContext(2));
        return {
          object: {
            type: 'object',
            subtype: 'node',
            objectId: 'obj-2-50',
          },
        };
      });

      await expect(setup.isolatedWorld.adoptHandle(source)).rejects.toThrow(
        'Execution context was destroyed',
      );
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      sinon.assert.calledWithExactly(
        setup.clientSend,
        'Runtime.releaseObject',
        {objectId: 'obj-2-50'},
      );
    });

    it('rejects and releases resolved handle if source is disposed or navigates during DOM.resolveNode', async () => {
      const source = (await mainWorld.adoptBackendNode(
        60,
      )) as CdpElementHandle<Element>;
      sinon.resetHistory();

      clientSend.withArgs('DOM.resolveNode').callsFake(async () => {
        await source.dispose();
        return {
          object: {
            type: 'object',
            subtype: 'node',
            objectId: 'obj-2-60',
          },
        };
      });

      await expect(isolatedWorld.adoptHandle(source)).rejects.toThrow(
        'Attempted to use disposed CdpElementHandle.',
      );
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      sinon.assert.calledWithExactly(clientSend, 'Runtime.releaseObject', {
        objectId: 'obj-2-60',
      });

      // Cross-frame same-session adoption: source frame navigates during
      // DOM.resolveNode while target frame stays unchanged.
      const sharedClient = frame.client;
      const logger = sinon.stub();
      const timeoutSettings = new TimeoutSettings();
      const otherFrame = {
        _id: 'sibling-frame',
        _loaderId: 'sibling-loader-1',
        client: sharedClient,
        url: sinon.stub().returns('https://example.com/sibling'),
        clearDocumentHandle: sinon.stub(),
        mainRealm: () => {
          return otherMainWorld;
        },
      } as unknown as CdpFrame & {_loaderId: string};
      const otherMainWorld = new IsolatedWorld(
        otherFrame,
        timeoutSettings,
        MAIN_WORLD,
        logger,
      );
      otherMainWorld.setContext(createContext(20));

      const siblingHandle = otherMainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'obj-20-70',
      }) as CdpElementHandle<Element>;

      // Case 1: target frame context changes during handle.backendNodeId().
      clientSend.withArgs('DOM.describeNode').callsFake(async () => {
        mainWorld.setContext(createContext(30));
        return {node: {backendNodeId: 70}};
      });
      sinon.resetHistory();

      await expect(mainWorld.adoptHandle(siblingHandle)).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');

      // Case 2: source frame context changes during DOM.resolveNode.
      clientSend.withArgs('DOM.resolveNode').callsFake(async () => {
        otherMainWorld.setContext(createContext(21));
        return {
          object: {
            type: 'object',
            subtype: 'node',
            objectId: 'obj-30-70',
          },
        };
      });
      sinon.resetHistory();

      await expect(mainWorld.adoptHandle(siblingHandle)).rejects.toThrow(
        'Execution context was destroyed',
      );
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      sinon.assert.calledWithExactly(clientSend, 'Runtime.releaseObject', {
        objectId: 'obj-30-70',
      });
    });

    it('rejects adoptHandle without sending DOM.describeNode when source realm context is already destroyed', async () => {
      const handle = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'obj-main-1',
      }) as CdpElementHandle<Element>;

      mainContext[disposeSymbol]();
      clientSend
        .withArgs('DOM.describeNode')
        .rejects(new Error('Protocol error (DOM.describeNode): stale object'));
      sinon.resetHistory();

      await expect(isolatedWorld.adoptHandle(handle)).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.describeNode');
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    it('rejects cross-session adoptHandle when source realm navigates mid-flight', async () => {
      const other = createTestWorlds('oopif-frame');
      const otherHandle = (await other.mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;
      clientSend.withArgs('DOM.describeNode').callsFake(async () => {
        other.frame._loaderId = 'loader-2';
        other.mainWorld.setContext(createContext(11));
        return {node: {backendNodeId: 42}};
      });
      sinon.resetHistory();

      await expect(mainWorld.adoptHandle(otherHandle)).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    it('rejects same-client CdpJSHandle adoption when source realm context changes mid-flight', async () => {
      const jsHandle = new CdpJSHandle<Node>(
        mainWorld,
        {
          type: 'object',
          objectId: 'js-node-1',
        },
        sinon.stub(),
      );
      clientSend.withArgs('DOM.describeNode').callsFake(async () => {
        mainWorld.setContext(createContext(3));
        return {node: {backendNodeId: 42}};
      });
      sinon.resetHistory();

      await expect(isolatedWorld.adoptHandle(jsHandle)).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    it('pins loaderId while waiting when uninitialized target transitions loaderId before first context', async () => {
      const target = createTestWorlds('target-frame', false);
      target.frame._loaderId = '';
      const source = createTestWorlds('source-frame');
      const sourceHandle = (await source.mainWorld.adoptBackendNode(
        99,
      )) as CdpElementHandle<Element>;

      const describeDone = Deferred.create<void>();
      target.clientSend.withArgs('DOM.describeNode').callsFake(async () => {
        target.frame._loaderId = 'loader-1';
        queueMicrotask(() => {
          describeDone.resolve();
        });
        return {node: {backendNodeId: 42}};
      });

      const adoptPromise = target.mainWorld.adoptHandle(sourceHandle);
      await describeDone.valueOrThrow();
      await Promise.resolve();

      target.frame._loaderId = 'loader-2';
      target.mainWorld.setContext(createContext(1));

      await expect(adoptPromise).rejects.toThrow(
        'Execution context was destroyed',
      );
      sinon.assert.neverCalledWith(target.clientSend, 'DOM.resolveNode');
    });
  });

  describe('queryAXTree', () => {
    const makeAxNodes = (ids: number[]) => {
      return ids.map(id => {
        return {
          nodeId: `ax-${id}`,
          ignored: false,
          role: {type: 'role', value: 'button'},
          backendDOMNodeId: id,
        };
      });
    };

    it('returns empty results without calling DOM.resolveNode', async () => {
      clientSend.withArgs('Accessibility.queryAXTree').resolves({
        nodes: [
          {
            nodeId: 'ax-ignored',
            ignored: true,
            role: {type: 'role', value: 'button'},
            backendDOMNodeId: 1,
          },
          {
            nodeId: 'ax-text',
            ignored: false,
            role: {type: 'role', value: 'StaticText'},
            backendDOMNodeId: 2,
          },
        ],
      });
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      const handles = await AsyncIterableUtil.collect(
        root.queryAXTree(undefined, 'button'),
      );

      expect(handles).toEqual([]);
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');
    });

    it('resolves only the first match for single-element queries', async () => {
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes([10, 11, 12, 13])});
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      const first = (await AsyncIterableUtil.first(
        root.queryAXTree(undefined, 'button'),
      )) as CdpElementHandle<Element>;

      expect(first.id).toBe('obj-1-10');
      sinon.assert.callCount(clientSend, 2);
      sinon.assert.calledWithExactly(
        clientSend.firstCall,
        'Accessibility.queryAXTree',
        {objectId: 'doc-1', accessibleName: undefined, role: 'button'},
      );
      sinon.assert.calledWithExactly(clientSend.secondCall, 'DOM.resolveNode', {
        backendNodeId: 10,
        executionContextId: 1,
      });

      sinon.resetHistory();
      expect(await first.backendNodeId()).toBe(10);
      sinon.assert.notCalled(clientSend);
    });

    it('pipelines remaining DOM.resolveNode calls in bounded batches of 64', async () => {
      const total = 67;
      const allIds = Array.from({length: total}, (_, index) => {
        return index + 1;
      });
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes(allIds)});

      const batch1Gates = new Map<number, Deferred<void>>();
      for (let id = 2; id <= 65; id++) {
        batch1Gates.set(id, Deferred.create<void>());
      }
      const started: number[] = [];

      clientSend
        .withArgs('DOM.resolveNode')
        .callsFake(
          async (_method: string, params: Protocol.DOM.ResolveNodeRequest) => {
            const id = params.backendNodeId!;
            started.push(id);
            const gate = batch1Gates.get(id);
            if (gate) {
              await gate.valueOrThrow();
            }
            return {
              object: {
                type: 'object',
                subtype: 'node',
                objectId: `obj-1-${id}`,
              },
            };
          },
        );

      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      const collectPromise = AsyncIterableUtil.collect(
        root.queryAXTree(undefined, 'button'),
      );

      // Node 1 resolves first, then only batch 1 (ids 2..65) starts concurrently;
      // batch 2 (ids 66..67) must wait until batch 1 is consumed.
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      expect(started).toEqual(allIds.slice(0, 65));

      for (const gate of batch1Gates.values()) {
        gate.resolve();
      }
      const handles = await collectPromise;
      expect(started).toEqual(allIds);
      expect(
        handles.map(handle => {
          return handle.id;
        }),
      ).toEqual(
        allIds.map(id => {
          return `obj-1-${id}`;
        }),
      );
    });

    it('rejects queryAXTree without resolving nodes in a new context after navigation', async () => {
      clientSend.withArgs('Accessibility.queryAXTree').callsFake(async () => {
        // Simulate navigation occurring right as queryAXTree completes.
        frame._loaderId = 'loader-2';
        mainWorld.setContext(createContext(3));
        return {nodes: makeAxNodes([1, 2, 3])};
      });
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      await expect(
        AsyncIterableUtil.collect(root.queryAXTree(undefined, 'button')),
      ).rejects.toThrow('Execution context was destroyed');
      sinon.assert.neverCalledWith(clientSend, 'DOM.resolveNode');

      // Mid-flight navigation returning empty nodes must also fail closed.
      const root2 = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-2',
      }) as CdpElementHandle<Element>;
      clientSend.withArgs('Accessibility.queryAXTree').callsFake(async () => {
        mainWorld.setContext(createContext(4));
        return {nodes: []};
      });
      await expect(
        AsyncIterableUtil.collect(root2.queryAXTree(undefined, 'button')),
      ).rejects.toThrow('Execution context was destroyed');
    });

    it('rejects queryAXTree between yields if navigation occurs mid-iteration', async () => {
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes([1, 2, 3])});
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      const seen: string[] = [];
      await expect(
        (async () => {
          // eslint-disable-next-line @puppeteer/use-using
          for await (const handle of root.queryAXTree(undefined, 'button')) {
            seen.push(handle.id!);
            // Navigate after receiving the first handle, before batch 1 runs.
            frame._loaderId = 'loader-2';
            mainWorld.setContext(createContext(3));
          }
        })(),
      ).rejects.toThrow('Execution context was destroyed');

      expect(seen).toEqual(['obj-1-1']);
      sinon.assert.calledWithExactly(clientSend.secondCall, 'DOM.resolveNode', {
        backendNodeId: 1,
        executionContextId: 1,
      });
      expect(
        clientSend.getCalls().filter(call => {
          return call.args[0] === 'DOM.resolveNode';
        }),
      ).toHaveLength(1);
    });

    it('rejects mid-batch in queryAXTree on navigation and disposes remaining handles', async () => {
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes([1, 2, 3, 4])});
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      const seen: string[] = [];
      await expect(
        (async () => {
          // eslint-disable-next-line @puppeteer/use-using
          for await (const handle of root.queryAXTree(undefined, 'button')) {
            seen.push(handle.id!);
            if (seen.length === 2) {
              // Navigate after receiving the 2nd handle (first handle of batch 1).
              frame._loaderId = 'loader-2';
              mainWorld.setContext(createContext(3));
            }
          }
        })(),
      ).rejects.toThrow('Execution context was destroyed');

      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });

      expect(seen).toEqual(['obj-1-1', 'obj-1-2']);
      const released = clientSend
        .getCalls()
        .filter(call => {
          return call.args[0] === 'Runtime.releaseObject';
        })
        .map(call => {
          return (call.args[1] as Protocol.Runtime.ReleaseObjectRequest)
            .objectId;
        });
      expect(released).toEqual(['obj-1-3', 'obj-1-4']);
    });

    it('disposes unconsumed handles when breaking out of a batch early', async () => {
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes([1, 2, 3, 4])});
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      const taken: string[] = [];
      // Keep consumed handles undisposed to verify only unconsumed ones release.
      // eslint-disable-next-line @puppeteer/use-using
      for await (const handle of root.queryAXTree(undefined, 'button')) {
        taken.push(handle.id!);
        if (taken.length === 2) {
          break;
        }
      }

      // Let fire-and-forget dispose calls settle.
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });

      expect(taken).toEqual(['obj-1-1', 'obj-1-2']);
      const released = clientSend
        .getCalls()
        .filter(call => {
          return call.args[0] === 'Runtime.releaseObject';
        })
        .map(call => {
          return (call.args[1] as Protocol.Runtime.ReleaseObjectRequest)
            .objectId;
        });
      expect(released).toEqual(['obj-1-3', 'obj-1-4']);
    });

    it('disposes resolved handles in a batch when another node in the batch fails', async () => {
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes([1, 2, 3, 4])});
      clientSend
        .withArgs('DOM.resolveNode')
        .callsFake(
          async (_method: string, params: Protocol.DOM.ResolveNodeRequest) => {
            if (params.backendNodeId === 3) {
              throw new Error('No node with given id found');
            }
            return {
              object: {
                type: 'object',
                subtype: 'node',
                objectId: `obj-1-${params.backendNodeId}`,
              },
            };
          },
        );
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      await expect(
        AsyncIterableUtil.collect(root.queryAXTree(undefined, 'button')),
      ).rejects.toThrow('No node with given id found');

      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });

      // Node 2 was yielded to collect(), node 3 failed, and node 4 must be disposed.
      const released = clientSend
        .getCalls()
        .filter(call => {
          return call.args[0] === 'Runtime.releaseObject';
        })
        .map(call => {
          return (call.args[1] as Protocol.Runtime.ReleaseObjectRequest)
            .objectId;
        });
      expect(released).toEqual(['obj-1-4']);
    });

    it('rejects and releases first match in queryAXTree if context changes during DOM.resolveNode', async () => {
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes([10, 11])});
      clientSend.withArgs('DOM.resolveNode').callsFake(async () => {
        mainWorld.setContext(createContext(1));
        return {
          object: {
            type: 'object',
            subtype: 'node',
            objectId: 'obj-1-10',
          },
        };
      });
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      await expect(
        AsyncIterableUtil.first(root.queryAXTree(undefined, 'button')),
      ).rejects.toThrow('Execution context was destroyed');
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      sinon.assert.calledWithExactly(clientSend, 'Runtime.releaseObject', {
        objectId: 'obj-1-10',
      });
    });

    it('preserves first match when caller iterates queryAXTree with using and handle.move()', async () => {
      clientSend
        .withArgs('Accessibility.queryAXTree')
        .resolves({nodes: makeAxNodes([10, 11])});
      const root = mainWorld.createCdpHandle({
        type: 'object',
        subtype: 'node',
        objectId: 'doc-1',
      }) as CdpElementHandle<Element>;

      const pickFirst = async () => {
        for await (using handle of root.queryAXTree(undefined, 'button')) {
          return handle.move();
        }
        return null;
      };

      using picked = await pickFirst();
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });

      expect(picked?.id).toBe('obj-1-10');
      expect(picked?.disposed).toBe(false);
      sinon.assert.neverCalledWith(clientSend, 'Runtime.releaseObject');
    });

    it('rejects queryAXTree on a disposed handle without sending Accessibility.queryAXTree', async () => {
      const root = (await mainWorld.adoptBackendNode(
        77,
      )) as CdpElementHandle<Element>;
      await root.dispose();
      sinon.resetHistory();

      await expect(
        AsyncIterableUtil.collect(root.queryAXTree()),
      ).rejects.toThrow('Attempted to use disposed CdpElementHandle.');
      sinon.assert.neverCalledWith(clientSend, 'Accessibility.queryAXTree');
    });
  });
});
