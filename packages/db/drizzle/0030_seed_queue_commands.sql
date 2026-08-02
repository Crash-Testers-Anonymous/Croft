-- Seeds the game queue (Tier 3 D4) starter commands. Same idempotent per-name-guard pattern as
-- every prior seed migration in this series (e.g. 0025/0028).
--
-- !join and !position are separate, everyone-permission commands with NO sub-command args (plain
-- aliases backed by queue.join / queue.position respectively).
--
-- !queue is a single everyone-permission trigger backed by queue.manage — its trigger has NO
-- userLevel clause (unlike command.manage's own 0019 seed, which gates the WHOLE trigger to
-- moderator-only) because bare `!queue` (shows the caller's own position) and `!queue list` must
-- both work for any viewer. The mod-only subcommands (`next`/`remove`/`clear`/`max`) are gated
-- INSIDE queue.manage's own execute() by reading event.data.userLevel, not at the trigger level —
-- see packages/core/src/plugins/builtin/queue.ts's own top comment for the full rationale.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!join') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!join', true)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'join')
          )
        )
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'queue.join', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!position') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!position', true)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'position')
          )
        )
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'queue.position', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!queue') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!queue', true)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'queue')
          )
        )
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'queue.manage', '{}'::jsonb);
  END IF;
END $$;
