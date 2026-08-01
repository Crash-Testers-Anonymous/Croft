-- Seeds the two automod actions this codebase auto-creates on boot (both idempotent, same
-- per-name guard as every migration in this series): !automod (mod-only chat-command management,
-- automod.manage) and "Auto-moderation rule check" (fires on every chat.message, automod.check —
-- same "can't be a STARTER_COMMANDS one-click entry since it's not a !command" shape as
-- chat.link_guard's own migration, 0016_seed_alerts_permit_commands.sql).
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!automod') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!automod', true)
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
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'automod')
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'userLevel', 'min', 'moderator')
          )
        )
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'automod.manage', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = 'Auto-moderation rule check') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('Auto-moderation rule check', true)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'clause',
        'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.message'))
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'automod.check', '{}'::jsonb);
  END IF;
END $$;
