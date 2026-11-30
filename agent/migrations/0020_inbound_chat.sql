-- Talking to Rox from Slack and Telegram.
--
-- A Slack mention or a Telegram message arrives with a workspace or chat id, not a Rox user. These
-- two functions answer "which Rox user connected this?" and nothing else: they return only user
-- ids, and run as the table owner because report_connections rows are private to each user.
CREATE FUNCTION rox_slack_owners(team text)
RETURNS TABLE (user_id uuid, channel_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT user_id, channel_id FROM report_connections
   WHERE provider = 'slack' AND workspace_id = team
$$;

CREATE FUNCTION rox_telegram_owner(chat text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT user_id FROM report_connections
   WHERE provider = 'telegram' AND channel_id = chat
   ORDER BY connected_at DESC LIMIT 1
$$;

REVOKE ALL ON FUNCTION rox_slack_owners(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION rox_telegram_owner(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rox_slack_owners(text) TO rox_app;
GRANT EXECUTE ON FUNCTION rox_telegram_owner(text) TO rox_app;

-- Which Rox chat a Slack thread or a Telegram chat continues, so follow-ups keep their context.
CREATE TABLE inbound_threads (
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- "slack:<team>:<channel>:<thread ts>" or "telegram:<chat id>"
  thread_key  text NOT NULL,
  session_id  uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, thread_key)
);

ALTER TABLE inbound_threads ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON inbound_threads TO rox_app;
CREATE POLICY inbound_threads_web ON inbound_threads
  FOR ALL TO rox_app
  USING (user_id = nullif(current_setting('rox.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('rox.user_id', true), '')::uuid);
