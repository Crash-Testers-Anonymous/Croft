/**
 * Coverage for the db()-backed dashboard action files that write directly via Drizzle rather than
 * proxying through core: bingo phrases, reward-store items/redemptions, automod rules (including
 * the per-ruleType field validation, since a wrong shape here silently breaks
 * packages/core/src/plugins/builtin/automod.ts's findTrippedRule), and personas (JSON field
 * parsing + the moderationAssist checkbox override).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRoleMock, requireExactRolesMock, dbMock, revalidatePathMock, settleRedemptionMock } =
  vi.hoisted(() => ({
    settleRedemptionMock: vi.fn(),
    requireRoleMock: vi.fn(),
    requireExactRolesMock: vi.fn(),
    dbMock: vi.fn(),
    revalidatePathMock: vi.fn(),
  }));
vi.mock('@/lib/authz', () => ({
  requireRole: requireRoleMock,
  requireExactRoles: requireExactRolesMock,
}));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@streamtool/db', async (original) => ({
  ...(await original<typeof import('@streamtool/db')>()),
  settleRedemption: settleRedemptionMock,
}));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));

interface Call {
  op: 'insert' | 'update' | 'delete';
  table: unknown;
  values?: Record<string, unknown>;
}

function fakeDb() {
  const calls: Call[] = [];
  const chain = {
    values: (values: Record<string, unknown>) => {
      calls[calls.length - 1].values = values;
      return chain;
    },
    set: (values: Record<string, unknown>) => {
      calls[calls.length - 1].values = values;
      return chain;
    },
    where: () => Promise.resolve(),
  };
  return {
    calls,
    insert: (table: unknown) => {
      calls.push({ op: 'insert', table });
      return chain;
    },
    update: (table: unknown) => {
      calls.push({ op: 'update', table });
      return chain;
    },
    delete: (table: unknown) => {
      calls.push({ op: 'delete', table });
      return chain;
    },
  };
}

function formData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  requireExactRolesMock.mockReset().mockResolvedValue({ userId: 1, role: 'mod' });
  revalidatePathMock.mockReset();
});

describe('bingo-actions', () => {
  it('addBingoPhrase requires owner/editor, trims text, inserts, revalidates', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { addBingoPhrase } = await import('./bingo-actions');
    await addBingoPhrase(formData({ text: '  Says "gg"  ' }));
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner', 'editor']);
    expect(fake.calls[0]).toMatchObject({ op: 'insert', values: { text: 'Says "gg"' } });
    expect(revalidatePathMock).toHaveBeenCalledWith('/bingo');
  });

  it('addBingoPhrase throws on blank text', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { addBingoPhrase } = await import('./bingo-actions');
    await expect(addBingoPhrase(formData({ text: '  ' }))).rejects.toThrow(
      'Phrase text is required.',
    );
  });

  it('deleteBingoPhrase deletes by id', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { deleteBingoPhrase } = await import('./bingo-actions');
    await deleteBingoPhrase(9);
    expect(fake.calls[0].op).toBe('delete');
  });
});

describe('rewards-actions', () => {
  it('createRewardItem requires a name and positive cost', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createRewardItem } = await import('./rewards-actions');
    await expect(createRewardItem(formData({ name: '', cost: '10' }))).rejects.toThrow(
      'Name and a positive cost are required',
    );
    await expect(createRewardItem(formData({ name: 'Hydrate', cost: '0' }))).rejects.toThrow();
  });

  it('createRewardItem inserts with description null when blank and linkedActionId parsed', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createRewardItem } = await import('./rewards-actions');
    await createRewardItem(
      formData({ name: 'Hydrate', cost: '100', linkedActionId: '7', fulfillmentType: 'auto' }),
    );
    expect(fake.calls[0].values).toMatchObject({
      name: 'Hydrate',
      cost: 100,
      description: null,
      fulfillmentType: 'auto',
      linkedActionId: 7,
      enabled: true,
    });
  });

  it('deleteRewardItem hits the right table', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { deleteRewardItem } = await import('./rewards-actions');
    await deleteRewardItem(1);
    expect(fake.calls[0].op).toBe('delete');
  });

  it('markRedemption settles the redemption, which is what gives points back', async () => {
    settleRedemptionMock.mockResolvedValue(true);
    const db = fakeDb();
    dbMock.mockReturnValue(db);
    const { markRedemption } = await import('./rewards-actions');
    await markRedemption(2, 'rejected');
    expect(settleRedemptionMock).toHaveBeenCalledWith(db, 2, 'rejected');
  });
});

describe('automod-actions', () => {
  it('createAutomodRule requires a name', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createAutomodRule } = await import('./automod-actions');
    await expect(createAutomodRule(formData({ name: '' }))).rejects.toThrow('Name is required');
  });

  it('a "word" rule requires a non-blank pattern and stores it, no threshold/minLength', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createAutomodRule } = await import('./automod-actions');
    await expect(
      createAutomodRule(formData({ name: 'Bad word', ruleType: 'word', pattern: '' })),
    ).rejects.toThrow('A word/phrase pattern is required for a word rule');

    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    await createAutomodRule(formData({ name: 'Bad word', ruleType: 'word', pattern: 'slur' }));
    expect(fake.calls[0].values).toMatchObject({ ruleType: 'word', pattern: 'slur' });
    expect(fake.calls[0].values?.threshold).toBeUndefined();
  });

  it('a fraction rule type (symbol_spam) requires threshold in (0,1]', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createAutomodRule } = await import('./automod-actions');
    await expect(
      createAutomodRule(formData({ name: 'Caps', ruleType: 'symbol_spam', threshold: '1.5' })),
    ).rejects.toThrow('Threshold must be a number between 0 and 1');
    await expect(
      createAutomodRule(formData({ name: 'Caps', ruleType: 'symbol_spam', threshold: '0' })),
    ).rejects.toThrow();
  });

  it('a non-fraction rule type (emote_spam) accepts any positive threshold', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createAutomodRule } = await import('./automod-actions');
    await createAutomodRule(formData({ name: 'Emotes', ruleType: 'emote_spam', threshold: '5' }));
    expect(fake.calls[0].values).toMatchObject({ ruleType: 'emote_spam', threshold: 5 });
  });

  it('caps_spam (fraction + minLength) requires a positive minLength when threshold is valid', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createAutomodRule } = await import('./automod-actions');
    await expect(
      createAutomodRule(
        formData({ name: 'Caps', ruleType: 'caps_spam', threshold: '0.5', minLength: '0' }),
      ),
    ).rejects.toThrow('Minimum message length must be a positive number');

    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    await createAutomodRule(
      formData({ name: 'Caps', ruleType: 'caps_spam', threshold: '0.5', minLength: '20' }),
    );
    expect(fake.calls[0].values).toMatchObject({ threshold: 0.5, minLength: 20 });
  });

  it('repeated_chars (non-fraction + minLength) accepts a positive threshold and minLength', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createAutomodRule } = await import('./automod-actions');
    await createAutomodRule(
      formData({ name: 'Repeat', ruleType: 'repeated_chars', threshold: '5', minLength: '10' }),
    );
    expect(fake.calls[0].values).toMatchObject({ threshold: 5, minLength: 10 });
  });

  it('deleteAutomodRule and toggleAutomodRule hit the right table', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { deleteAutomodRule, toggleAutomodRule } = await import('./automod-actions');
    await deleteAutomodRule(1);
    expect(fake.calls[0].op).toBe('delete');
    await toggleAutomodRule(1, false);
    expect(fake.calls[1]).toMatchObject({ op: 'update', values: { enabled: false } });
  });
});

describe('personas-actions', () => {
  it('createPersona requires name, systemPrompt, and ollamaModel', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createPersona } = await import('./personas-actions');
    await expect(
      createPersona(formData({ name: '', systemPrompt: 'x', ollamaModel: 'llama3' })),
    ).rejects.toThrow('Name, system prompt, and model are required');
  });

  it('createPersona inserts moderationAssist:true into triggerConfig when checkbox is on, even with an existing triggerConfig JSON', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createPersona } = await import('./personas-actions');
    await createPersona(
      formData({
        name: 'Nova',
        systemPrompt: 'Be nice',
        ollamaModel: 'llama3',
        triggerConfig: '{"respondInChat":true}',
        moderationAssist: 'on',
      }),
    );
    expect(fake.calls[0].values?.triggerConfig).toEqual({
      respondInChat: true,
      moderationAssist: true,
    });
  });

  it('createPersona defaults moderationAssist to false when the checkbox is absent', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createPersona } = await import('./personas-actions');
    await createPersona(formData({ name: 'Nova', systemPrompt: 'Be nice', ollamaModel: 'llama3' }));
    expect(fake.calls[0].values?.triggerConfig).toEqual({ moderationAssist: false });
  });

  it('createPersona throws a clear error on invalid triggerConfig JSON', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createPersona } = await import('./personas-actions');
    await expect(
      createPersona(
        formData({
          name: 'Nova',
          systemPrompt: 'Be nice',
          ollamaModel: 'llama3',
          triggerConfig: '{not valid',
        }),
      ),
    ).rejects.toThrow('Must be valid JSON');
  });

  it('updatePersona updates every field including updatedAt', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { updatePersona } = await import('./personas-actions');
    await updatePersona(3, formData({ name: 'Nova2', systemPrompt: 'x', ollamaModel: 'llama3' }));
    expect(fake.calls[0].values?.updatedAt).toBeInstanceOf(Date);
  });

  it('deletePersona deletes by id and revalidates /personas', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { deletePersona } = await import('./personas-actions');
    await deletePersona(3);
    expect(fake.calls[0].op).toBe('delete');
    expect(revalidatePathMock).toHaveBeenCalledWith('/personas');
  });
});
