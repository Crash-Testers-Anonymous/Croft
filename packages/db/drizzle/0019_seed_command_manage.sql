-- Follow-up to 0016_seed_alerts_permit_commands.sql, seeding the mod-only !command starter
-- command added to packages/shared/src/starter-commands.ts after that migration. Same guard and
-- userLevel-clause pattern as !alerts/!permit — see 0016's own comment for the full explanation.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!command') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!command', true)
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
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'command')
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
    VALUES (new_action_id, 0, 'command.manage', '{}'::jsonb);
  END IF;
END $$;
