-- Seed the Tier 3 D1 raffle + poll starter commands. Same guard pattern as 0023 and earlier seed
-- migrations: per-command existence check, safe to re-run.
DO $$
DECLARE
  cmd RECORD;
  new_action_id INTEGER;
BEGIN
  -- mod-only create/close/cancel commands
  FOR cmd IN
    SELECT * FROM (VALUES
      ('rafflenew', 'raffle.create', 'moderator'),
      ('raffleend', 'raffle.close', 'moderator'),
      ('rafflecancel', 'raffle.cancel', 'moderator'),
      ('pollnew', 'poll.create', 'moderator'),
      ('pollend', 'poll.close', 'moderator'),
      ('pollcancel', 'poll.cancel', 'moderator')
    ) AS t(command_name, step_type, min_level)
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
              'clause', jsonb_build_object('kind', 'userLevel', 'min', cmd.min_level)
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

  -- everyone-permission entry/vote commands. Note: the actual configurable aliases (e.g. !join,
  -- !vote) are expected to be configured in dashboard-settings and then added via the dashboard
  -- or command.manage. We seed the canonical !enter and !vote here so the feature works out of
  -- the box.
  FOR cmd IN
    SELECT * FROM (VALUES
      ('enter', 'raffle.enter'),
      ('vote', 'poll.vote')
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
