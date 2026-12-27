/**
 * "Mark the moment": which of marker / chapter / replay / clip can be done right now, and the
 * commands that do them. What cannot be done is named, so the history never claims it happened.
 */
export const MOMENT_DESCRIPTION_MAX = 140;

export interface MomentSetup {
  twitch: boolean;
  obs: boolean;
  discord: boolean;
  /** Discord channel purposes that are mapped, e.g. "clips". */
  discordPurposes: string[];
}

export interface MomentCommand {
  part: string;
  target: 'twitch' | 'integrations';
  type: string;
  payload: Record<string, unknown>;
}

export function momentDescription(param: unknown, args: string[]): string {
  const text = String(param ?? '').trim() || args.join(' ').trim() || 'Marked moment';
  return text.slice(0, MOMENT_DESCRIPTION_MAX);
}

export function planMoment(
  params: Record<string, unknown>,
  description: string,
  setup: MomentSetup,
): { commands: MomentCommand[]; skipped: string[] } {
  const commands: MomentCommand[] = [];
  const skipped: string[] = [];
  const wanted = (part: string) => params[part] !== false;

  if (wanted('marker')) {
    if (setup.twitch) {
      commands.push({
        part: 'marker',
        target: 'twitch',
        type: 'twitch.marker',
        payload: { description },
      });
    } else skipped.push('marker (no Twitch account connected; only Twitch has markers)');
  }
  if (wanted('chapter')) {
    if (setup.obs) {
      commands.push({
        part: 'chapter',
        target: 'integrations',
        type: 'obs.command',
        payload: { action: 'CreateRecordChapter', chapterName: description },
      });
    } else skipped.push('chapter (OBS integration is off)');
  }
  if (wanted('replay')) {
    if (setup.obs) {
      commands.push({
        part: 'replay',
        target: 'integrations',
        type: 'obs.command',
        payload: { action: 'SaveReplayBuffer' },
      });
    } else skipped.push('replay (OBS integration is off)');
  }
  if (wanted('clip')) {
    if (setup.twitch) {
      const webhook = String(params.discordWebhook ?? '');
      const purpose =
        String(params.discordPurpose ?? '') ||
        (setup.discordPurposes.includes('clips') ? 'clips' : '');
      const post = setup.discord && (webhook || purpose);
      commands.push({
        part: 'clip',
        target: 'twitch',
        type: 'twitch.create_clip',
        payload: post
          ? { announce: { ...(webhook ? { webhook } : { purpose }), message: description } }
          : {},
      });
      if (!post) {
        skipped.push('Discord post (turn Discord on and map a "clips" channel or name a webhook)');
      }
    } else skipped.push('clip (no Twitch account connected; only Twitch clips are supported)');
  }
  return { commands, skipped };
}
