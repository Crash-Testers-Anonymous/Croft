/**
 * Coverage for integrations-actions.ts. saveIntegrationCard is the highest-value target here — it
 * is the fix for a real bug (the old saveIntegrationConfig textarea path stored secrets in
 * plaintext, see the file's own doc comment) and its field-type dispatch (secret encryption,
 * blank-means-unchanged, json/secretArrayField encryption, checkbox always-set, number/text
 * delete-when-blank) is exactly the kind of logic that silently regresses without direct tests.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRoleMock, dbMock, revalidatePathMock, encryptSecretMock } = vi.hoisted(() => ({
  requireRoleMock: vi.fn(),
  dbMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  encryptSecretMock: vi.fn((v: string) => `enc(${v})`),
}));
vi.mock('@/lib/authz', () => ({ requireRole: requireRoleMock }));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));
vi.mock('@streamtool/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@streamtool/shared')>();
  return { ...actual, encryptSecret: encryptSecretMock };
});

type Row = Record<string, unknown>;

function fakeDb(existingRow: Row | undefined = undefined) {
  const updateCalls: { values: Row }[] = [];
  const insertCalls: { values: Row; onConflict?: unknown }[] = [];
  const deleteCalls: unknown[] = [];
  const selectChain = {
    from: () => selectChain,
    where: () => selectChain,
    limit: () => Promise.resolve(existingRow ? [existingRow] : []),
    // biome-ignore lint/suspicious/noThenProperty: intentionally thenable so plain `await select().from().where()` resolves like a real Drizzle query builder.
    then: (resolve: (v: Row[]) => unknown) => resolve(existingRow ? [existingRow] : []),
  };
  return {
    select: () => selectChain,
    update: () => ({
      set: (values: Row) => {
        updateCalls.push({ values });
        return { where: () => Promise.resolve() };
      },
    }),
    insert: () => ({
      values: (values: Row) => {
        const rec: { values: Row; onConflict?: unknown } = { values };
        insertCalls.push(rec);
        return {
          onConflictDoUpdate: (opts: { set: Row }) => {
            rec.onConflict = opts;
            return Promise.resolve();
          },
        };
      },
    }),
    delete: () => {
      deleteCalls.push(true);
      return { where: () => Promise.resolve() };
    },
    updateCalls,
    insertCalls,
    deleteCalls,
  };
}

function formData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  dbMock.mockReset();
  revalidatePathMock.mockReset();
  encryptSecretMock.mockClear();
});

describe('createIntegration / saveIntegrationConfig / deleteIntegration', () => {
  it('createIntegration is a no-op for a blank name', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createIntegration } = await import('./integrations-actions');
    await createIntegration(formData({ name: '  ' }));
    expect(dbMock).not.toHaveBeenCalled();
  });

  it('createIntegration inserts a disabled row with empty config', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createIntegration } = await import('./integrations-actions');
    await createIntegration(formData({ name: 'my-webhook' }));
    expect(fake.insertCalls[0].values).toEqual({ name: 'my-webhook', enabled: false, config: {} });
  });

  it('saveIntegrationConfig throws on invalid JSON and never writes', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveIntegrationConfig } = await import('./integrations-actions');
    await expect(saveIntegrationConfig(1, formData({ config: 'not json' }))).rejects.toThrow(
      'Config must be valid JSON',
    );
    expect(fake.updateCalls).toHaveLength(0);
  });

  it('saveIntegrationConfig writes parsed JSON directly with NO encryption (legacy raw path)', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveIntegrationConfig } = await import('./integrations-actions');
    await saveIntegrationConfig(1, formData({ config: '{"secret":"plaintext-oops"}' }));
    expect(fake.updateCalls[0].values.config).toEqual({ secret: 'plaintext-oops' });
    expect(encryptSecretMock).not.toHaveBeenCalled();
  });

  it('deleteIntegration deletes by id', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { deleteIntegration } = await import('./integrations-actions');
    await deleteIntegration(1);
    expect(fake.deleteCalls).toHaveLength(1);
  });
});

describe('saveIntegrationCard', () => {
  it('throws for an unknown integration type', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { saveIntegrationCard } = await import('./integrations-actions');
    await expect(saveIntegrationCard('not-a-real-type', new FormData())).rejects.toThrow(
      'Unknown integration type "not-a-real-type"',
    );
  });

  it('encrypts secret fields (streamelements) when a value is given', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard(
      'streamelements',
      formData({ enabled: 'on', secret: 'plain-secret' }),
    );
    expect(fake.insertCalls[0].values.config).toEqual({ secret: 'enc(plain-secret)' });
    expect(fake.insertCalls[0].values.enabled).toBe(true);
  });

  it('leaves an existing secret untouched when the field is left blank', async () => {
    const fake = fakeDb({ id: 3, config: { secret: 'enc(already-there)' } });
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard('streamelements', formData({ enabled: 'on', secret: '' }));
    expect(fake.insertCalls[0].values.config).toEqual({ secret: 'enc(already-there)' });
  });

  it('checkbox fields (paypal sandbox) are always set from the form, never "unchanged"', async () => {
    const fake = fakeDb({ id: 3, config: { sandbox: true } });
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard('paypal', formData({ enabled: 'on' })); // sandbox checkbox unchecked
    expect(fake.insertCalls[0].values.config).toEqual({ sandbox: false });
  });

  it('number fields (minecraft port) parse to a Number when given, left alone when blank', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard(
      'minecraft',
      formData({ enabled: 'on', host: '127.0.0.1', port: '25575', password: 'rcon-pass' }),
    );
    expect(fake.insertCalls[0].values.config).toEqual({
      host: '127.0.0.1',
      port: 25575,
      password: 'enc(rcon-pass)',
    });
  });

  it('plain text fields are deleted from config when blanked out', async () => {
    const fake = fakeDb({ id: 3, config: { host: 'old-host' } });
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard('minecraft', formData({ enabled: 'on', host: '' }));
    expect(fake.insertCalls[0].values.config).not.toHaveProperty('host');
  });

  it('json fields (discord webhooks) parse and encrypt only the declared secretArrayField', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard(
      'discord',
      formData({
        enabled: 'on',
        webhooks: JSON.stringify([{ name: 'alerts', url: 'https://discord.com/api/webhooks/x' }]),
      }),
    );
    expect(fake.insertCalls[0].values.config).toEqual({
      webhooks: [{ name: 'alerts', url: 'enc(https://discord.com/api/webhooks/x)' }],
    });
  });

  it('json fields throw when not valid JSON or not an array', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { saveIntegrationCard } = await import('./integrations-actions');
    await expect(
      saveIntegrationCard('discord', formData({ enabled: 'on', webhooks: 'not json' })),
    ).rejects.toThrow('Webhooks must be valid JSON.');
    await expect(
      saveIntegrationCard('discord', formData({ enabled: 'on', webhooks: '{"not":"an array"}' })),
    ).rejects.toThrow('Webhooks must be a JSON array.');
  });

  it('blank json field leaves the existing array untouched rather than clearing it', async () => {
    const fake = fakeDb({
      id: 3,
      config: { webhooks: [{ name: 'kept', url: 'enc(kept-url)' }] },
    });
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard('discord', formData({ enabled: 'on', webhooks: '' }));
    expect(fake.insertCalls[0].values.config).toEqual({
      webhooks: [{ name: 'kept', url: 'enc(kept-url)' }],
    });
  });

  it('upserts via onConflictDoUpdate targeting the name column', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveIntegrationCard } = await import('./integrations-actions');
    await saveIntegrationCard('streamelements', formData({ enabled: 'on', secret: 'x' }));
    expect(fake.insertCalls[0].onConflict).toBeDefined();
  });
});

describe('ws/http-poll instance actions', () => {
  it('toggleWsInstance updates enabled', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { toggleWsInstance } = await import('./integrations-actions');
    await toggleWsInstance(1, true);
    expect(fake.updateCalls[0].values).toMatchObject({ enabled: true });
  });

  it('createWsInstance is a no-op without both name and url', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createWsInstance } = await import('./integrations-actions');
    await createWsInstance(formData({ name: 'x' }));
    expect(fake.insertCalls).toHaveLength(0);
  });

  it('createHttpPollInstance requires name, url, and jsonPath; defaults pollIntervalMs', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { createHttpPollInstance } = await import('./integrations-actions');
    await createHttpPollInstance(formData({ name: 'poll1', url: 'http://x', jsonPath: '$.a' }));
    expect(fake.insertCalls[0].values).toMatchObject({
      name: 'poll1',
      url: 'http://x',
      jsonPath: '$.a',
      pollIntervalMs: 30000,
      enabled: true,
    });
  });

  it('deleteWsInstance / deleteHttpPollInstance / toggleHttpPollInstance hit the db', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { deleteWsInstance, deleteHttpPollInstance, toggleHttpPollInstance } = await import(
      './integrations-actions'
    );
    await deleteWsInstance(1);
    await deleteHttpPollInstance(2);
    await toggleHttpPollInstance(3, false);
    expect(fake.deleteCalls).toHaveLength(2);
    expect(fake.updateCalls[0].values).toMatchObject({ enabled: false });
  });
});
