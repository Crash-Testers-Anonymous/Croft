-- !airport <name> (mods): the departures board overlay. On from the start: nothing shows until the
-- overlay is added in OBS.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!airport')
     AND NOT EXISTS (SELECT 1 FROM triggers WHERE condition_tree::text LIKE '%"pattern": "airport"%') THEN
    INSERT INTO actions (name, enabled) VALUES ('!airport', true) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"airport"}},{"kind":"clause","clause":{"kind":"userLevel","min":"moderator"}}]}'::jsonb, 0, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'departure.show', '{}'::jsonb);
  END IF;
END $$;
