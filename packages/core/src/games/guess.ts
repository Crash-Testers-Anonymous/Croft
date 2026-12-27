/**
 * The four guessing games: the five-letter word, trivia, guess the emote and who's that Pokemon.
 * One runs at a time and they share !guess. The answer lives in the round's `secret` column and is
 * copied into the public state only when the round ends.
 */
import { gamePlayers, gameRounds, platformAccounts } from '@streamtool/db';
import { GAMES, type GameId, type GameSettings, type StreamEvent } from '@streamtool/shared';
import { and, desc, eq } from 'drizzle-orm';
import {
  clock,
  creditPoints,
  endRound,
  type GameDeps,
  getSettings,
  insertOpenRound,
  isScreenSafe,
  lockOpenRound,
  originOf,
  pushRound,
  type Round,
  recordPlay,
  roll,
  say,
  screenName,
  updateRound,
  type Viewer,
  viewerFrom,
  withinLimits,
} from './common.js';
import { TRIVIA, type TriviaRow } from './data/trivia.js';
import { ANSWER_WORDS, GUESS_WORDS } from './data/words.js';
import { loadEmotes, loadSpecies } from './sources.js';

export const GUESS_GAMES = ['word', 'trivia', 'emote', 'pokemon'] as const;
export type GuessGame = (typeof GUESS_GAMES)[number];

const pick = <T>(deps: GameDeps, items: readonly T[]): T =>
  items[Math.floor(roll(deps) * items.length)];

export const normalize = (text: string): string =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export type Mark = 'hit' | 'near' | 'miss';

/** Wordle marking: a repeated letter is only "near" as often as the answer still has it. */
export function markWord(guess: string, answer: string): Mark[] {
  const marks: Mark[] = Array(guess.length).fill('miss');
  const left: Record<string, number> = {};
  for (let i = 0; i < answer.length; i++) {
    if (guess[i] === answer[i]) marks[i] = 'hit';
    else left[answer[i]] = (left[answer[i]] ?? 0) + 1;
  }
  for (let i = 0; i < guess.length; i++) {
    if (marks[i] !== 'hit' && left[guess[i]] > 0) {
      marks[i] = 'near';
      left[guess[i]] -= 1;
    }
  }
  return marks;
}

// Slurs and crude words that are in the dictionary but must not be drawn on stream, whatever the
// streamer's own word rules say. Kept in rot13 so they are not sitting here in the clear.
const DENIED = new Set(
  'fcvpf xvxrf tbbxf pbbaf puvax qlxrf sntbg arteb avten qnexl phagf encrf juber fyhgf gvggl'
    .split(' ')
    .map((w) =>
      w.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97)),
    ),
);

interface Puzzle {
  state: Record<string, unknown>;
  secret: Record<string, unknown>;
  prompt: string;
}

async function recentTrivia(deps: GameDeps): Promise<Set<number>> {
  const rows = await deps.db
    .select({ secret: gameRounds.secret })
    .from(gameRounds)
    .where(eq(gameRounds.game, 'trivia'))
    .orderBy(desc(gameRounds.id))
    .limit(50);
  return new Set(rows.map((r) => Number(r.secret.question)));
}

export function shuffled<T>(deps: GameDeps, items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(roll(deps) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function buildPuzzle(
  deps: GameDeps,
  game: GuessGame,
  settings: GameSettings,
): Promise<Puzzle | { error: string }> {
  if (game === 'word') {
    return {
      state: { rows: [], maxRows: settings.values.maxRows },
      secret: { answer: pick(deps, ANSWER_WORDS) },
      prompt: 'Guess the five-letter word: !guess <word>',
    };
  }
  if (game === 'trivia') {
    const used = await recentTrivia(deps);
    const open = TRIVIA.map((_, i) => i).filter((i) => !used.has(i));
    const index = pick(deps, open);
    const [category, question, right, ...wrong] = TRIVIA[index] as TriviaRow;
    const options = shuffled(deps, [right, ...wrong]);
    return {
      state: { category, question, options, answered: 0 },
      secret: { question: index, answer: right, answerIndex: options.indexOf(right) },
      prompt: `${question} ${options.map((o, i) => `${'ABCD'[i]}) ${o}`).join('  ')} — !guess <letter>`,
    };
  }
  if (game === 'emote') {
    const [account] = await deps.db
      .select({ id: platformAccounts.externalUserId })
      .from(platformAccounts)
      .where(and(eq(platformAccounts.platform, 'twitch'), eq(platformAccounts.role, 'streamer')));
    const emotes = await loadEmotes(settings.emotes, account?.id ?? null);
    if (emotes.length === 0) return { error: 'No emotes could be loaded.' };
    const emote = pick(deps, emotes);
    return {
      state: {},
      secret: { answer: emote.name, imageUrl: emote.url, trusted: emote.trusted === true },
      prompt: 'Name the emote on screen: !guess <name>',
    };
  }
  const species = (await loadSpecies().catch(() => [])).filter(
    (s) => s.id <= settings.values.highestId,
  );
  if (species.length === 0) return { error: 'PokeAPI could not be reached.' };
  const pokemon = pick(deps, species);
  return {
    state: {},
    secret: { answer: pokemon.name, speciesId: pokemon.id },
    prompt: "Who's that Pokemon? !guess <name>",
  };
}

export async function startGuessGame(
  deps: GameDeps,
  event: StreamEvent,
  game: GuessGame,
): Promise<{ ok: boolean; error?: string }> {
  const settings = await getSettings(deps.db, game);
  if (!settings.enabled) return { ok: false, error: `${GAMES[game].title} is switched off.` };
  const puzzle = await buildPuzzle(deps, game, settings);
  if ('error' in puzzle) return { ok: false, error: puzzle.error };
  const now = clock(deps);
  const round = await deps.db.transaction(async (tx) => {
    const row = await insertOpenRound(tx, {
      game,
      lane: 'guess',
      state: { ...puzzle.state, phase: 'playing', reward: settings.values.reward },
      secret: { ...puzzle.secret, origin: originOf(event) },
      endsAt: new Date(now.getTime() + settings.values.roundSeconds * 1000),
    });
    if (!row) return null;
    if (game !== 'emote' && game !== 'pokemon') return row;
    // The image address carries only the round number, never the name.
    return updateRound(tx, row.id, {
      state: { ...row.state, image: `/overlays/games/image/${row.id}` },
    });
  });
  if (!round) return { ok: false, error: 'Another guessing game is still running.' };
  await pushRound(deps, round);
  await say(deps.publisher, event, puzzle.prompt);
  return { ok: true };
}

/** Which of the four options a trivia guess means, by letter or by text; -1 for neither. */
export function optionIndex(options: string[], guess: string): number {
  const letter = /^[a-d]$/i.test(guess.trim()) ? 'abcd'.indexOf(guess.trim().toLowerCase()) : -1;
  return letter >= 0 ? letter : options.findIndex((o) => normalize(o) === normalize(guess));
}

export function isRight(answer: string, guess: string): boolean {
  const want = normalize(answer);
  const got = normalize(guess);
  // "Nidoran F" and "Nidoran M" cannot be told apart from a shadow.
  return got !== '' && (got === want || (want.startsWith('nidoran') && got === 'nidoran'));
}

/** Ends the round showing the answer, paying the winner if there is one. */
async function reveal(
  deps: GameDeps,
  tx: Parameters<typeof endRound>[0],
  round: Round,
  state: Record<string, unknown>,
  winner: { viewer: Viewer; name: string } | null,
): Promise<Round> {
  if (winner)
    await creditPoints(tx, winner.viewer, Number(round.state.reward), `${round.game}-win`);
  return endRound(
    tx,
    round,
    {
      ...state,
      phase: winner ? 'won' : 'lost',
      winner: winner?.name ?? null,
      answer: round.secret.answer,
      answerIndex: round.secret.answerIndex,
    },
    clock(deps),
  );
}

export async function submitGuess(deps: GameDeps, event: StreamEvent, text: string): Promise<void> {
  const viewer = viewerFrom(event);
  const guess = text.trim().slice(0, 80);
  if (!viewer || !guess) return;
  const safe = await isScreenSafe(deps.db, guess, viewer.userLevel);
  const name = await screenName(deps.db, viewer);
  const now = clock(deps);

  const result = await deps.db.transaction(async (tx) => {
    const round = await lockOpenRound(tx, 'guess');
    if (!round?.endsAt || round.endsAt <= now) return null;
    const game = round.game as GuessGame;
    const settings = await getSettings(tx, game);
    if (!settings.enabled) return null;

    // Anything that is not a real attempt is ignored without using up a turn.
    const word = guess.toLowerCase();
    if (game === 'word' && (!safe || DENIED.has(word) || !GUESS_WORDS.has(word))) return null;
    const options = (round.state.options ?? []) as string[];
    const chosen = game === 'trivia' ? optionIndex(options, guess) : -1;
    if (game === 'trivia' && chosen < 0) return null;
    if (!(await withinLimits(tx, game as GameId, viewer, settings, now))) return null;

    const inserted = await tx
      .insert(gamePlayers)
      .values({
        roundId: round.id,
        platform: viewer.platform,
        userId: viewer.userId,
        username: viewer.username,
        screenName: name,
      })
      .onConflictDoNothing()
      .returning();
    // Trivia takes one answer per viewer, or four tries would always win.
    if (game === 'trivia' && inserted.length === 0) return null;
    await recordPlay(tx, game as GameId, viewer, now);

    if (game === 'word') {
      const answer = String(round.secret.answer);
      const rows = [
        ...(round.state.rows as unknown[]),
        { name, word, marks: markWord(word, answer) },
      ];
      if (word === answer) return reveal(deps, tx, round, { rows }, { viewer, name });
      if (rows.length >= Number(round.state.maxRows)) {
        return reveal(deps, tx, round, { rows }, null);
      }
      return updateRound(tx, round.id, { state: { ...round.state, rows } });
    }
    if (game === 'trivia') {
      const answered = Number(round.state.answered) + 1;
      if (chosen === Number(round.secret.answerIndex)) {
        return reveal(deps, tx, round, { answered }, { viewer, name });
      }
      return updateRound(tx, round.id, { state: { ...round.state, answered } });
    }
    return isRight(String(round.secret.answer), guess)
      ? reveal(deps, tx, round, {}, { viewer, name })
      : null;
  });

  if (!result) return;
  await pushRound(deps, result);
  if (result.status !== 'done') return;
  const origin = (result.secret as { origin: StreamEvent }).origin;
  const answer = String(result.state.answer);
  await say(
    deps.publisher,
    result.state.winner ? event : origin,
    result.state.winner
      ? `✅ ${viewer.username} got it: ${answer}! +${Number(result.state.reward)} points.`
      : `❌ Out of guesses. It was: ${answer}`,
  );
}

/** Time is up. */
export async function settleGuess(deps: GameDeps): Promise<void> {
  const now = clock(deps);
  const done = await deps.db.transaction(async (tx) => {
    const round = await lockOpenRound(tx, 'guess');
    if (!round?.endsAt || round.endsAt > now) return null;
    return reveal(deps, tx, round, {}, null);
  });
  if (!done) return;
  await pushRound(deps, done);
  const origin = (done.secret as { origin: StreamEvent }).origin;
  await say(deps.publisher, origin, `⏰ Time's up! It was: ${String(done.state.answer)}`);
}
