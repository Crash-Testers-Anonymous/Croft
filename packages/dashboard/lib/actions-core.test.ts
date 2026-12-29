/**
 * Coverage for actions-core.ts: action CRUD, the raw-JSON trigger-save path, and the two
 * simplified command-authoring paths (saveChatCommandTrigger + its callers linkCommandToAction /
 * createSimpleReplyCommand / createStarterCommand) that build a condition tree by hand — getting
 * that shape wrong silently breaks command matching and the /commands page's derivation logic.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRoleMock, requireExactRolesMock, coreMock, revalidatePathMock, redirectMock } =
  vi.hoisted(() => ({
    requireRoleMock: vi.fn(),
    requireExactRolesMock: vi.fn(),
    coreMock: { post: vi.fn(), put: vi.fn(), del: vi.fn(), get: vi.fn() },
    revalidatePathMock: vi.fn(),
    redirectMock: vi.fn(),
  }));
vi.mock('@/lib/authz', () => ({
  requireRole: requireRoleMock,
  requireExactRoles: requireExactRolesMock,
}));
vi.mock('@/lib/core', () => ({ core: coreMock }));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));
vi.mock('next/navigation', () => ({ redirect: redirectMock }));

function formData(entries: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) {
    if (Array.isArray(v)) {
      for (const item of v) fd.append(k, item);
    } else {
      fd.set(k, v);
    }
  }
  return fd;
}

describe('actions-core', () => {
  beforeEach(() => {
    requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
    requireExactRolesMock.mockReset().mockResolvedValue({ userId: 1, role: 'mod' });
    coreMock.post.mockReset();
    coreMock.put.mockReset();
    coreMock.del.mockReset();
    revalidatePathMock.mockReset();
    redirectMock.mockReset();
  });

  describe('createAction', () => {
    it('creates an action and redirects to its detail page', async () => {
      coreMock.post.mockResolvedValue({ id: 42 });
      const { createAction } = await import('./actions-core');

      await createAction(formData({ name: 'My Action' }));

      expect(requireRoleMock).toHaveBeenCalledWith('editor');
      expect(coreMock.post).toHaveBeenCalledWith('/actions', { name: 'My Action', enabled: true });
      expect(revalidatePathMock).toHaveBeenCalledWith('/actions');
      expect(redirectMock).toHaveBeenCalledWith('/actions/42');
    });

    it('does nothing (no create, no redirect) when name is blank', async () => {
      const { createAction } = await import('./actions-core');

      await createAction(formData({ name: '   ' }));

      expect(coreMock.post).not.toHaveBeenCalled();
      expect(redirectMock).not.toHaveBeenCalled();
    });
  });

  describe('toggleAction / renameAction / updateActionDescription / deleteAction', () => {
    it('toggleAction posts enabled and revalidates both action list and detail', async () => {
      const { toggleAction } = await import('./actions-core');
      await toggleAction(3, false);
      expect(coreMock.post).toHaveBeenCalledWith('/actions/3', { enabled: false });
      expect(revalidatePathMock).toHaveBeenCalledWith('/actions');
      expect(revalidatePathMock).toHaveBeenCalledWith('/actions/3');
    });

    it('renameAction trims and posts the new name; blank name is a no-op', async () => {
      const { renameAction } = await import('./actions-core');
      await renameAction(3, formData({ name: '  New Name  ' }));
      expect(coreMock.post).toHaveBeenCalledWith('/actions/3', { name: 'New Name' });

      coreMock.post.mockClear();
      await renameAction(3, formData({ name: '  ' }));
      expect(coreMock.post).not.toHaveBeenCalled();
    });

    it('updateActionDescription posts null for a blank description and revalidates /commands too', async () => {
      const { updateActionDescription } = await import('./actions-core');
      await updateActionDescription(3, formData({ description: '  ' }));
      expect(coreMock.post).toHaveBeenCalledWith('/actions/3', { description: null });
      expect(revalidatePathMock).toHaveBeenCalledWith('/commands');
    });

    it('deleteAction deletes and redirects to the list', async () => {
      const { deleteAction } = await import('./actions-core');
      await deleteAction(3);
      expect(coreMock.del).toHaveBeenCalledWith('/actions/3');
      expect(redirectMock).toHaveBeenCalledWith('/actions');
    });
  });

  describe('saveTrigger', () => {
    it('parses a valid condition tree JSON and forwards all trigger fields', async () => {
      const { saveTrigger } = await import('./actions-core');
      await saveTrigger(
        3,
        formData({
          triggerType: 'event',
          conditionTree:
            '{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}}',
          cooldownMs: '5000',
          cooldownScope: 'perUser',
          intervalMs: '60000',
          cronExpr: '* * * * *',
        }),
      );
      expect(coreMock.put).toHaveBeenCalledWith('/actions/3/trigger', {
        triggerType: 'event',
        conditionTree: { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        cooldownMs: 5000,
        cooldownScope: 'perUser',
        intervalMs: 60000,
        cronExpr: '* * * * *',
      });
    });

    it('throws a clear error on invalid condition tree JSON', async () => {
      const { saveTrigger } = await import('./actions-core');
      await expect(saveTrigger(3, formData({ conditionTree: '{not valid json' }))).rejects.toThrow(
        'Condition tree must be valid JSON',
      );
      expect(coreMock.put).not.toHaveBeenCalled();
    });

    it('leaves conditionTree undefined when the field is blank', async () => {
      const { saveTrigger } = await import('./actions-core');
      await saveTrigger(3, formData({ triggerType: 'schedule' }));
      expect(coreMock.put).toHaveBeenCalledWith(
        '/actions/3/trigger',
        expect.objectContaining({ conditionTree: undefined }),
      );
    });
  });

  describe('saveChatCommandTrigger', () => {
    it('requires owner/editor/mod (not just editor)', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await saveChatCommandTrigger(1, formData({ command: 'hello' }));
      expect(requireExactRolesMock).toHaveBeenCalledWith(['owner', 'editor', 'mod']);
    });

    it('strips a leading "!" from the command name', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await saveChatCommandTrigger(1, formData({ command: '!hello' }));
      const [, body] = coreMock.put.mock.calls[0];
      const keywordClause = body.conditionTree.children.find(
        (c: { clause: { kind: string } }) => c.clause.kind === 'keyword',
      );
      expect(keywordClause.clause.pattern).toBe('hello');
    });

    it('throws when the command name is blank', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await expect(saveChatCommandTrigger(1, formData({ command: '  ' }))).rejects.toThrow(
        'Command name is required.',
      );
    });

    it('adds a userLevel clause only when minLevel is not "everyone"', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await saveChatCommandTrigger(1, formData({ command: 'mod-only', minLevel: 'moderator' }));
      const [, body] = coreMock.put.mock.calls[0];
      expect(
        body.conditionTree.children.some(
          (c: { clause: { kind: string } }) => c.clause.kind === 'userLevel',
        ),
      ).toBe(true);

      coreMock.put.mockClear();
      await saveChatCommandTrigger(1, formData({ command: 'everyone-cmd', minLevel: 'everyone' }));
      const [, body2] = coreMock.put.mock.calls[0];
      expect(
        body2.conditionTree.children.some(
          (c: { clause: { kind: string } }) => c.clause.kind === 'userLevel',
        ),
      ).toBe(false);
    });

    it('omits the platform clause when all platforms are checked (no restriction)', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await saveChatCommandTrigger(
        1,
        formData({ command: 'all-platforms', platforms: ['twitch', 'youtube', 'tiktok'] }),
      );
      const [, body] = coreMock.put.mock.calls[0];
      expect(
        body.conditionTree.children.some(
          (c: { clause: { kind: string } }) => c.clause.kind === 'platform',
        ),
      ).toBe(false);
    });

    it('omits the platform clause when zero platforms are checked (no restriction)', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await saveChatCommandTrigger(1, formData({ command: 'no-checkboxes' }));
      const [, body] = coreMock.put.mock.calls[0];
      expect(
        body.conditionTree.children.some(
          (c: { clause: { kind: string } }) => c.clause.kind === 'platform',
        ),
      ).toBe(false);
    });

    it('adds a platform clause restricting to just the checked platforms', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await saveChatCommandTrigger(1, formData({ command: 'twitch-only', platforms: ['twitch'] }));
      const [, body] = coreMock.put.mock.calls[0];
      const platformClause = body.conditionTree.children.find(
        (c: { clause: { kind: string } }) => c.clause.kind === 'platform',
      );
      expect(platformClause.clause.values).toEqual(['twitch']);
    });

    it('revalidates both /actions/:id and /commands', async () => {
      const { saveChatCommandTrigger } = await import('./actions-core');
      await saveChatCommandTrigger(7, formData({ command: 'x' }));
      expect(revalidatePathMock).toHaveBeenCalledWith('/actions/7');
      expect(revalidatePathMock).toHaveBeenCalledWith('/commands');
    });
  });

  describe('linkCommandToAction', () => {
    it('requires an actionId and delegates to saveChatCommandTrigger with that id', async () => {
      const { linkCommandToAction } = await import('./actions-core');
      await linkCommandToAction(formData({ actionId: '11', command: 'linked' }));
      const [, body] = coreMock.put.mock.calls[0];
      expect(coreMock.put).toHaveBeenCalledWith('/actions/11/trigger', expect.anything());
      expect(body.conditionTree).toBeDefined();
    });

    it('throws when no actionId is given', async () => {
      const { linkCommandToAction } = await import('./actions-core');
      await expect(linkCommandToAction(formData({ command: 'x' }))).rejects.toThrow(
        'Pick an action to link this command to.',
      );
    });
  });

  describe('createSimpleReplyCommand', () => {
    it('creates an action, sets its trigger, and adds a chat.send step with the reply text', async () => {
      coreMock.post.mockResolvedValue({ id: 55 });
      const { createSimpleReplyCommand } = await import('./actions-core');

      await createSimpleReplyCommand(formData({ command: 'greet', reply: 'Hello!' }));

      expect(coreMock.post).toHaveBeenCalledWith('/actions', { name: '!greet', enabled: true });
      expect(coreMock.put).toHaveBeenCalledWith('/actions/55/trigger', expect.anything());
      expect(coreMock.put).toHaveBeenCalledWith('/actions/55/steps', {
        steps: [{ stepType: 'chat.send', params: { message: 'Hello!' } }],
      });
      expect(revalidatePathMock).toHaveBeenCalledWith('/commands');
      expect(revalidatePathMock).toHaveBeenCalledWith('/actions');
    });

    it('throws when reply text is blank', async () => {
      const { createSimpleReplyCommand } = await import('./actions-core');
      await expect(
        createSimpleReplyCommand(formData({ command: 'greet', reply: '  ' })),
      ).rejects.toThrow('Reply text is required.');
    });
  });

  describe('createStarterCommand', () => {
    it('throws for an unknown starter command key', async () => {
      const { createStarterCommand } = await import('./actions-core');
      await expect(createStarterCommand('not-a-real-key')).rejects.toThrow(
        'Unknown starter command "not-a-real-key"',
      );
    });

    it('creates an action wired to the preset stepType for a known key', async () => {
      coreMock.post.mockResolvedValue({ id: 77 });
      const { createStarterCommand } = await import('./actions-core');
      const { ACTION_DESCRIPTIONS, STARTER_COMMANDS } = await import('@streamtool/shared');
      const [key, preset] = Object.entries(STARTER_COMMANDS)[0];

      await createStarterCommand(key);

      expect(coreMock.post).toHaveBeenCalledWith('/actions', {
        name: `!${preset.command}`,
        enabled: true,
        description: ACTION_DESCRIPTIONS[`!${preset.command}`],
      });
      expect(coreMock.put).toHaveBeenCalledWith('/actions/77/steps', {
        steps: [{ stepType: preset.stepType, params: {} }],
      });
    });
  });

  describe('saveSteps', () => {
    it('parses valid steps JSON and forwards it', async () => {
      const { saveSteps } = await import('./actions-core');
      await saveSteps(3, formData({ steps: '[{"stepType":"chat.send","params":{}}]' }));
      expect(coreMock.put).toHaveBeenCalledWith('/actions/3/steps', {
        steps: [{ stepType: 'chat.send', params: {} }],
      });
    });

    it('throws a clear error on invalid steps JSON', async () => {
      const { saveSteps } = await import('./actions-core');
      await expect(saveSteps(3, formData({ steps: 'not json' }))).rejects.toThrow(
        'Steps must be valid JSON',
      );
    });
  });

  describe('testFireAction', () => {
    it('posts to the test-fire endpoint and returns the result', async () => {
      coreMock.post.mockResolvedValue({ ok: true });
      const { testFireAction } = await import('./actions-core');
      await expect(testFireAction(3)).resolves.toEqual({ ok: true });
      expect(coreMock.post).toHaveBeenCalledWith('/actions/3/test-fire', {});
    });
  });
});
