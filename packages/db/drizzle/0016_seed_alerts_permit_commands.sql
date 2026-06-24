-- Follow-up to 0012_seed_starter_commands.sql, seeding the two mod-only starter commands added to
-- packages/shared/src/starter-commands.ts after that migration (!alerts, !permit — both carry a
-- userLevel clause since they're moderator-only), plus a THIRD action that is NOT a starter
-- command: chat.link_guard, the enforcement half of !permit. It fires on every chat.message
-- rather than a !command, so it can't be expressed through STARTER_COMMANDS' one-click shape —
-- seeded here directly instead. Same per-name guard as every migration in this series.
DO $$
DECLARE
  cmd RECORD;
  new_action_id INTEGER;
BEGIN
  FOR cmd IN
    SELECT * FROM (VALUES
      ('alerts', 'alerts.toggle'),
      ('permit', 'permit.grant')
    ) AS t(command_name, step_type)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!' || cmd.command_name) THEN
      INSERT INTO actions (name, enabled)
      VALUES ('!' || cmd.command_name, true)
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
              'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', cmd.command_name)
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
      VALUES (new_action_id, 0, cmd.step_type, '{}'::jsonb);
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = 'Link filter (!permit enforcement)') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('Link filter (!permit enforcement)', true)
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
    VALUES (new_action_id, 0, 'chat.link_guard', '{}'::jsonb);
  END IF;
END $$;
