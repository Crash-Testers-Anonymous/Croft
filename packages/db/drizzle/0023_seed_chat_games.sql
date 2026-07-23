-- Follow-up to 0012_seed_starter_commands.sql / 0019_seed_command_manage.sql, seeding the #31
-- chat-game starter commands (duel/accept/decline/votekick, everyone-permission; bingo/bingonew,
-- mod-only) added to packages/shared/src/starter-commands.ts. Same guard pattern as every prior
-- seed migration — per-command existence check, not "table is empty", so this is safe to run
-- against an instance that already has some of these from manually clicking "Add" on the
-- Commands page before this migration existed.
DO $$
DECLARE
  cmd RECORD;
  new_action_id INTEGER;
BEGIN
  FOR cmd IN
    SELECT * FROM (VALUES
      ('duel', 'game.duel'),
      ('accept', 'game.duel_accept'),
      ('decline', 'game.duel_decline'),
      ('votekick', 'game.votekick')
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

  -- bingo/bingonew are mod-only — same userLevel-clause pattern as !alerts/!permit/!command
  -- (0016/0019), not the everyone-permission loop above.
  FOR cmd IN
    SELECT * FROM (VALUES
      ('bingo', 'game.bingo_mark'),
      ('bingonew', 'game.bingo_new')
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
END $$;
