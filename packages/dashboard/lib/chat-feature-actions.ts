'use server';

import { DEFAULT_THEME } from '@streamtool/shared/theme';
import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { core } from '@/lib/core';
import { overlaysApi } from '@/lib/overlays';

// Running the stream day to day is a mod's job, so the same roles as the game queue.
const allow = () => requireExactRoles(['owner', 'editor', 'mod']);

async function run(path: string, call: () => Promise<unknown>) {
  await allow();
  // Also after a refusal: it can change what the page shows (a question marked as blocked).
  try {
    await call();
  } finally {
    revalidatePath(path);
  }
}

export async function highlightMessageAction(id: number) {
  await run('/highlight', () => core.post('/highlight', { id: Number(id) }));
}

export async function hideHighlightAction() {
  await run('/highlight', () => core.del('/highlight'));
}

// The seeded commands start switched off; turning their feature on switches them on. Closing
// leaves them: they stay silent, and mods can still `!pixel clear`.
const switchCommand = (command: 'highlight' | 'ask' | 'pixel', enabled: boolean) =>
  core.post(`/chat-features/commands/${command}`, { enabled });

export async function setHighlightCommandAction(enabled: boolean) {
  await run('/highlight', () => switchCommand('highlight', enabled === true));
}

export async function setQuestionsOpenAction(open: boolean) {
  await run('/highlight', async () => {
    await overlaysApi.post('/overlays/settings/highlight', { questionsOpen: open === true });
    if (open === true) await switchCommand('ask', true);
  });
}

export async function nextQuestionAction() {
  await run('/highlight', () => core.post('/questions/next'));
}

export async function showQuestionAction(id: number) {
  await run('/highlight', () => core.post(`/questions/${Number(id)}/show`));
}

export async function removeQuestionAction(id: number) {
  await run('/highlight', () => core.del(`/questions/${Number(id)}`));
}

export async function clearQuestionsAction() {
  await run('/highlight', () => core.del('/questions'));
}

export async function createBadgeAction(formData: FormData) {
  await run('/badges', () =>
    core.post('/chat-badges', {
      name: String(formData.get('name') ?? ''),
      symbol: String(formData.get('symbol') ?? 'star'),
      colour: String(formData.get('colour') ?? DEFAULT_THEME.primary),
      image: String(formData.get('image') ?? '') || null,
    }),
  );
}

export async function deleteBadgeAction(id: number) {
  await run('/badges', () => core.del(`/chat-badges/${Number(id)}`));
}

export async function grantBadgeAction(formData: FormData) {
  await run('/badges', () =>
    core.post('/chat-badges/grants', {
      badge: String(formData.get('badge') ?? ''),
      platform: String(formData.get('platform') ?? ''),
      username: String(formData.get('username') ?? '').replace(/^@/, ''),
    }),
  );
}

export async function revokeBadgeAction(badge: string, platform: string, username: string) {
  await run('/badges', () => core.del('/chat-badges/grants', { badge, platform, username }));
}

export async function playToyAction(toy: string) {
  await run('/toys', () => core.post('/toys/play', { toy }));
}

export async function setCanvasOpenAction(open: boolean) {
  await run('/toys', async () => {
    await overlaysApi.post('/overlays/settings/pixel-canvas', { open: open === true });
    if (open === true) await switchCommand('pixel', true);
  });
}

export async function clearCanvasAction() {
  await run('/toys', () => core.del('/pixels'));
}
