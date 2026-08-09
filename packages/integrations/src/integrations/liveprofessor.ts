/**
 * Audioström LiveProfessor integration — outbound-only OSC control, modeled on the same OSC
 * command set Bitfocus's own Companion module targets (bitfocus/companion-module-audiostrom-
 * liveprofessor, "Companion controller-type", LiveProfessor >= 2023.0.8). Command addresses below
 * are taken directly from LiveProfessor's own published docs (intercom.help/audiostrom — "Global
 * OSC Commands" and "OSC Commands" articles), not guessed/reverse-engineered.
 *
 * LiveProfessor has no fixed/default OSC port — the streamer must add an OSC controller entry in
 * LiveProfessor itself (Options → Hardware Controllers → add new → OSC) and set its "Input Port"
 * to whatever `port` is configured below (LiveProfessor listens there; this module only sends, it
 * never binds a local port itself, so there's nothing to configure on the "Output Port" side
 * unless a future version adds feedback parsing). No default is set here — unlike a well-known
 * fixed-port device (e.g. the X32's 10023), guessing wrong for LiveProfessor would just silently
 * fail closed against a port nothing is listening on.
 *
 * Global Snapshots — recalling one is almost certainly what "change the effects on stream" means
 * in practice: a snapshot captures the full plugin/effect chain state across the mix, so recalling
 * a different one swaps the whole "look" in one command. Per-plugin bypass is also exposed
 * (`BypassSelectedPlugin`/`EnableSelectedPlugin`) for toggling a single effect, but LiveProfessor's
 * OSC protocol scopes that to whatever plugin is currently selected in the LiveProfessor UI, not
 * an address-by-name — there is no documented way to select a specific plugin via OSC, only to
 * act on "whichever one is selected right now." Keep that limitation in mind wiring this to chat
 * commands: BypassSelectedPlugin will toggle whatever the streamer happened to have selected.
 */
import { createLogger } from '@streamtool/shared';
import osc from 'osc';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

interface LiveProfessorConfig {
  host?: string;
  port?: number;
}

type LiveProfessorAction =
  | 'RecallGlobalSnapshotByIndex'
  | 'RecallGlobalSnapshotByName'
  | 'RecallNextGlobalSnapshot'
  | 'RecallPreviousGlobalSnapshot'
  | 'RecallViewSet'
  | 'RecallCue'
  | 'CueListFireNext'
  | 'CueListFirePrevious'
  | 'CueListStepUp'
  | 'CueListStepDown'
  | 'CueListGoToTop'
  | 'CueListStopAll'
  | 'BypassSelectedPlugin'
  | 'EnableSelectedPlugin';

const OPEN_TIMEOUT_MS = 5000;

/** Builds the {address, args} for each supported action — see this file's own header comment for
 * where each address comes from. Returns null for an unrecognized action or missing required
 * payload fields, letting the caller turn that into a clean ActionStepResult error. */
function buildMessage(
  action: LiveProfessorAction,
  payload: Record<string, unknown>,
): { address: string; args: Array<{ type: string; value: unknown }> } | null {
  switch (action) {
    case 'RecallGlobalSnapshotByIndex': {
      const index = Number(payload.index);
      if (!Number.isFinite(index)) return null;
      return { address: '/GlobalSnapshots/Recall', args: [{ type: 'i', value: index }] };
    }
    case 'RecallGlobalSnapshotByName': {
      const name = String(payload.name ?? '');
      if (!name) return null;
      return { address: '/GlobalSnapshots/Recall', args: [{ type: 's', value: name }] };
    }
    case 'RecallNextGlobalSnapshot':
      return { address: '/Command/GlobalSnapshots/RecallNextGlobalSnapshot', args: [] };
    case 'RecallPreviousGlobalSnapshot':
      return { address: '/Command/GlobalSnapshots/RecallPreviousGlobalSnapshot', args: [] };
    case 'RecallViewSet': {
      // Documented as /Command/ViewSets/RecallViewSet1 .. RecallViewSet10 (fixed per-index
      // addresses, not a single address + int argument like snapshots/cues use).
      const index = Number(payload.index);
      if (!Number.isInteger(index) || index < 1 || index > 10) return null;
      return { address: `/Command/ViewSets/RecallViewSet${index}`, args: [] };
    }
    case 'RecallCue': {
      const cueNumber = payload.cueNumber !== undefined ? String(payload.cueNumber) : undefined;
      if (!cueNumber) return null;
      const listNumber = payload.listNumber !== undefined ? String(payload.listNumber) : undefined;
      const args = listNumber
        ? [
            { type: 's', value: listNumber },
            { type: 's', value: cueNumber },
          ]
        : [{ type: 's', value: cueNumber }];
      return { address: '/Cue/Recall', args };
    }
    case 'CueListFireNext':
      return { address: '/Command/CueLists/FireNextCue', args: [] };
    case 'CueListFirePrevious':
      return { address: '/Command/CueLists/FirePreviousCue', args: [] };
    case 'CueListStepUp':
      return { address: '/Command/CueLists/StepUp', args: [] };
    case 'CueListStepDown':
      return { address: '/Command/CueLists/StepDown', args: [] };
    case 'CueListGoToTop':
      return { address: '/Command/CueLists/GoToTop', args: [] };
    case 'CueListStopAll':
      return { address: '/Command/CueLists/StopAllCues', args: [] };
    case 'BypassSelectedPlugin':
      return { address: '/Command/SelectedPlugin/EnableBypassonselectedplugin', args: [] };
    case 'EnableSelectedPlugin':
      return { address: '/Command/SelectedPlugin/EnableProcessingOnSelectedPlugin', args: [] };
    default:
      return null;
  }
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as LiveProfessorConfig;
  // Send-only: bound to an OS-assigned ephemeral local port (localPort: 0), never listens for
  // inbound OSC — LiveProfessor's own feedback message format isn't documented anywhere this
  // module's own research found, so there's nothing to parse back into StreamEvents yet.
  let port: InstanceType<typeof osc.UDPPort> | null = null;
  let ready = false;

  return {
    name: 'liveprofessor',
    async enable() {
      if (!config.host || !config.port) return;
      const candidate = new osc.UDPPort({ localAddress: '0.0.0.0', localPort: 0 });
      candidate.on('error', (err: Error) =>
        log.error('liveprofessor osc port error', { error: err.message }),
      );
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(new Error(`LiveProfessor OSC port did not open within ${OPEN_TIMEOUT_MS}ms`)),
          OPEN_TIMEOUT_MS,
        );
        candidate.once('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        candidate.once('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
        candidate.open();
      });
      port = candidate;
      ready = true;
    },
    async disable() {
      port?.close();
      port = null;
      ready = false;
    },
    isConnected() {
      return ready;
    },
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      if (!port || !ready || !config.host || !config.port) {
        return { ok: false, error: 'LiveProfessor not connected — check host/port config' };
      }
      const action = payload.action as LiveProfessorAction;
      const message = buildMessage(action, payload);
      if (!message) {
        return { ok: false, error: `unsupported or malformed liveprofessor action "${action}"` };
      }
      try {
        port.send(message, config.host, config.port);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const liveProfessorModule: IntegrationModule = {
  name: 'liveprofessor',
  configSchema: {
    type: 'object',
    properties: {
      host: { type: 'string' },
      port: { type: 'number' },
    },
    required: ['host', 'port'],
  },
  commandTypes: ['liveprofessor.command'],
  create,
};
