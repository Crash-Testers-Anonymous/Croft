-- Seeds the built-in starter commands (packages/shared/src/starter-commands.ts) as real
-- actions/triggers/action_steps rows, so a brand-new instance — a fresh `docker compose up` on
-- an empty volume, or a new streamer's install — has these working out of the box instead of
-- requiring someone to click "Add" for each one on the Dashboard's Commands page.
--
-- Guarded per-command by name (`SELECT 1 FROM actions WHERE name = '!<command>'`) rather than
-- being conditioned on "the actions table is empty" — this is what makes it safe to run against
-- an instance (like this repo's own dev/test databases) that already has some of these commands
-- from manually clicking "Add" before this migration existed: whichever ones already exist are
-- left untouched, and only the missing ones get created. The condition_tree shape below must
-- stay in sync with packages/dashboard/lib/actions-core.ts's saveChatCommandTrigger — this is
-- what core/dashboard's `{kind:'keyword', field:'command', pattern:...}` clause matching expects.
DO $$
DECLARE
  cmd RECORD;
  new_action_id INTEGER;
BEGIN
  FOR cmd IN
    SELECT * FROM (VALUES
      ('commands', 'chat.help'),
      ('quote', 'quote.command'),
      ('8ball', 'game.8ball'),
      ('balance', 'points.balance'),
      ('give', 'points.give'),
      ('top', 'points.leaderboard'),
      ('roulette', 'game.roulette'),
      ('raid', 'game.raid'),
      ('uptime', 'stream.uptime')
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
