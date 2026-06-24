-- Follow-up to 0012/0013/0014, seeding !songrequest (packages/shared/src/starter-commands.ts).
-- Same guard, same condition_tree shape, same reasoning — see 0012's own comment for the full
-- explanation. song.skip (!skipsong) is deliberately not seeded here — see starter-commands.ts's
-- comment on why a skip command isn't part of the everyone-permission auto-seed set.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!songrequest') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!songrequest', true)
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
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'songrequest')
          )
        )
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'song.request', '{}'::jsonb);
  END IF;
END $$;
