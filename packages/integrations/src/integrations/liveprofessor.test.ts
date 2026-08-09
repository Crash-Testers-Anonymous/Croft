/**
 * liveprofessor.ts's command → OSC address/args mapping and connection lifecycle. Mocks the
 * `osc` package's UDPPort entirely — this never opens a real socket, it only exercises the
 * integration's own address-building and send logic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

type Handler = (...args: unknown[]) => void;

class FakeUDPPort {
  static instances: FakeUDPPort[] = [];
  listeners = new Map<string, Handler[]>();
  sendMock = vi.fn();
  closeMock = vi.fn();

  constructor(public opts: unknown) {
    FakeUDPPort.instances.push(this);
  }

  on(event: string, cb: Handler) {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  once(event: string, cb: Handler) {
    this.on(event, cb);
  }

  emit(event: string, ...args: unknown[]) {
    for (const cb of this.listeners.get(event) ?? []) cb(...args);
  }

  open() {
    queueMicrotask(() => this.emit('ready'));
  }

  close() {
    this.closeMock();
  }

  send(...args: unknown[]) {
    this.sendMock(...args);
  }
}

vi.mock('osc', () => ({ default: { UDPPort: FakeUDPPort } }));

const { liveProfessorModule } = await import('./liveprofessor.js');

function deps(config: Record<string, unknown>): IntegrationDeps {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn().mockResolvedValue(undefined),
    redis: {} as IntegrationDeps['redis'],
  };
}

function latestPort(): FakeUDPPort {
  const port = FakeUDPPort.instances.at(-1);
  if (!port) throw new Error('no FakeUDPPort instance was constructed');
  return port;
}

beforeEach(() => {
  FakeUDPPort.instances = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function enabled(config: Record<string, unknown>) {
  const instance = liveProfessorModule.create(deps(config));
  await instance.enable({});
  return instance;
}

describe('liveprofessor integration', () => {
  it('reports disconnected and never opens a socket when host/port are missing', async () => {
    const instance = liveProfessorModule.create(deps({}));
    await instance.enable({});
    expect(instance.isConnected()).toBe(false);
    expect(FakeUDPPort.instances).toHaveLength(0);
  });

  it('opens a send-only ephemeral-port socket once configured', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    expect(instance.isConnected()).toBe(true);
    expect(latestPort().opts).toMatchObject({ localAddress: '0.0.0.0', localPort: 0 });
  });

  it('rejects handleCommand when not connected', async () => {
    const instance = liveProfessorModule.create(deps({}));
    const result = await instance.handleCommand?.('liveprofessor.command', {
      action: 'RecallNextGlobalSnapshot',
    });
    expect(result).toEqual({ ok: false, error: expect.stringContaining('not connected') });
  });

  it('sends /GlobalSnapshots/Recall with an int index for RecallGlobalSnapshotByIndex', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    const result = await instance.handleCommand?.('liveprofessor.command', {
      action: 'RecallGlobalSnapshotByIndex',
      index: 3,
    });
    expect(result).toEqual({ ok: true });
    expect(latestPort().sendMock).toHaveBeenCalledWith(
      { address: '/GlobalSnapshots/Recall', args: [{ type: 'i', value: 3 }] },
      '10.0.0.5',
      50055,
    );
  });

  it('sends /GlobalSnapshots/Recall with a string arg for RecallGlobalSnapshotByName', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    await instance.handleCommand?.('liveprofessor.command', {
      action: 'RecallGlobalSnapshotByName',
      name: 'Intro Look',
    });
    expect(latestPort().sendMock).toHaveBeenCalledWith(
      { address: '/GlobalSnapshots/Recall', args: [{ type: 's', value: 'Intro Look' }] },
      '10.0.0.5',
      50055,
    );
  });

  it('maps RecallViewSet to the fixed per-index address, rejecting out-of-range indices', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    await instance.handleCommand?.('liveprofessor.command', { action: 'RecallViewSet', index: 7 });
    expect(latestPort().sendMock).toHaveBeenCalledWith(
      { address: '/Command/ViewSets/RecallViewSet7', args: [] },
      '10.0.0.5',
      50055,
    );

    const bad = await instance.handleCommand?.('liveprofessor.command', {
      action: 'RecallViewSet',
      index: 11,
    });
    expect(bad?.ok).toBe(false);
  });

  it('includes the list number for RecallCue only when provided', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    await instance.handleCommand?.('liveprofessor.command', {
      action: 'RecallCue',
      cueNumber: '5',
    });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/Cue/Recall', args: [{ type: 's', value: '5' }] },
      '10.0.0.5',
      50055,
    );

    await instance.handleCommand?.('liveprofessor.command', {
      action: 'RecallCue',
      listNumber: '2',
      cueNumber: '5',
    });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      {
        address: '/Cue/Recall',
        args: [
          { type: 's', value: '2' },
          { type: 's', value: '5' },
        ],
      },
      '10.0.0.5',
      50055,
    );
  });

  it('maps every zero-argument cue-list/plugin command to its documented address', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    const cases: Array<[string, string]> = [
      ['CueListFireNext', '/Command/CueLists/FireNextCue'],
      ['CueListFirePrevious', '/Command/CueLists/FirePreviousCue'],
      ['CueListStepUp', '/Command/CueLists/StepUp'],
      ['CueListStepDown', '/Command/CueLists/StepDown'],
      ['CueListGoToTop', '/Command/CueLists/GoToTop'],
      ['CueListStopAll', '/Command/CueLists/StopAllCues'],
      ['BypassSelectedPlugin', '/Command/SelectedPlugin/EnableBypassonselectedplugin'],
      ['EnableSelectedPlugin', '/Command/SelectedPlugin/EnableProcessingOnSelectedPlugin'],
    ];
    for (const [action, address] of cases) {
      await instance.handleCommand?.('liveprofessor.command', { action });
      expect(latestPort().sendMock).toHaveBeenLastCalledWith(
        { address, args: [] },
        '10.0.0.5',
        50055,
      );
    }
  });

  it('rejects an unrecognized action', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    const result = await instance.handleCommand?.('liveprofessor.command', {
      action: 'NotARealAction',
    });
    expect(result?.ok).toBe(false);
  });

  it('closes the socket and reports disconnected on disable()', async () => {
    const instance = await enabled({ host: '10.0.0.5', port: 50055 });
    await instance.disable();
    expect(instance.isConnected()).toBe(false);
    expect(latestPort().closeMock).toHaveBeenCalled();
  });
});
