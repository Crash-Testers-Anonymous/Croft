-- Follow-up to 0012_seed_starter_commands.sql, seeding the two starter commands added to
-- packages/shared/src/starter-commands.ts after that migration: !followage and !accountage.
-- Same guard (per-command by action name), same condition_tree shape, same reasoning — see
-- 0012's own comment for the full explanation of why this is guarded rather than gated on
-- "the actions table is empty".
DO $$
DECLARE
  cmd RECORD;
  new_action_id INTEGER;
BEGIN
  FOR cmd IN
    SELECT * FROM (VALUES
      ('followage', 'stream.followage'),
      ('accountage', 'stream.accountage')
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
END $$;
