'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { core } from '@/lib/core';

const PATH_RAFFLES = '/raffles';
const PATH_POLLS = '/polls';
const PATH_HISTORY = '/raffle-poll-history';

function parseDurationSeconds(raw: string): number | null {
  const n = Number(raw.trim());
  return raw.trim() && Number.isFinite(n) && n > 0 ? n : null;
}

export async function createRaffle(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim() || 'Raffle';
  const winnerCountRaw = String(formData.get('winnerCount') ?? '').trim();
  const winnerCount = winnerCountRaw ? Math.max(1, Math.floor(Number(winnerCountRaw))) : 1;
  const subMultiplierRaw = String(formData.get('subMultiplier') ?? '').trim();
  const subMultiplier = subMultiplierRaw ? Math.max(1, Number(subMultiplierRaw)) : 1;
  const entryCostRaw = String(formData.get('entryCost') ?? '').trim();
  const entryCost = entryCostRaw ? Number(entryCostRaw) : null;
  const durationSeconds = parseDurationSeconds(String(formData.get('durationSeconds') ?? ''));
  await core.post('/raffles', { name, winnerCount, subMultiplier, entryCost, durationSeconds });
  revalidatePath(PATH_RAFFLES);
  revalidatePath(PATH_HISTORY);
}

export async function closeRaffle() {
  await requireRole('editor');
  await core.post('/raffles/open/close');
  revalidatePath(PATH_RAFFLES);
  revalidatePath(PATH_HISTORY);
}

export async function cancelRaffle() {
  await requireRole('editor');
  await core.post('/raffles/open/cancel');
  revalidatePath(PATH_RAFFLES);
  revalidatePath(PATH_HISTORY);
}

function parsePollOptions(raw: string): string[] {
  return raw
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function createPoll(formData: FormData) {
  await requireRole('editor');
  const question = String(formData.get('question') ?? '').trim() || 'Poll';
  const options = parsePollOptions(String(formData.get('options') ?? ''));
  if (options.length < 2) throw new Error('At least two options are required');
  const subMultiplierRaw = String(formData.get('subMultiplier') ?? '').trim();
  const subMultiplier = subMultiplierRaw ? Math.max(1, Number(subMultiplierRaw)) : 1;
  const durationSeconds = parseDurationSeconds(String(formData.get('durationSeconds') ?? ''));
  await core.post('/polls', { question, options, subMultiplier, durationSeconds });
  revalidatePath(PATH_POLLS);
  revalidatePath(PATH_HISTORY);
}

export async function closePoll() {
  await requireRole('editor');
  await core.post('/polls/open/close');
  revalidatePath(PATH_POLLS);
  revalidatePath(PATH_HISTORY);
}

export async function cancelPoll() {
  await requireRole('editor');
  await core.post('/polls/open/cancel');
  revalidatePath(PATH_POLLS);
  revalidatePath(PATH_HISTORY);
}
