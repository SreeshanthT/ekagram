-- Real-time sync (#245): every change to a synced row tells the API's listeners which account changed,
-- so its other devices sync right away. An AFTER trigger, so only rows really written count (an
-- upsert that kept the newer server copy changes nothing and says nothing). NOTIFY is delivered only
-- when the transaction commits, and Postgres merges identical notices within one transaction: a
-- push of 50 records is one notice. The payload is the user id and, when the write came from a
-- device's push, that session's id (set_config 'ekagram.origin_session'), so the device that made
-- the change isn't told about it. Devices fetch the change itself through the usual pull.
CREATE FUNCTION notify_sync_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'ekagram_sync',
    NEW.user_id || ' ' || coalesce(current_setting('ekagram.origin_session', true), '')
  );
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tasks_notify_sync AFTER INSERT OR UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION notify_sync_change();
--> statement-breakpoint
CREATE TRIGGER projects_notify_sync AFTER INSERT OR UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION notify_sync_change();
--> statement-breakpoint
CREATE TRIGGER focus_sessions_notify_sync AFTER INSERT OR UPDATE ON focus_sessions
  FOR EACH ROW EXECUTE FUNCTION notify_sync_change();
--> statement-breakpoint
CREATE TRIGGER saved_filters_notify_sync AFTER INSERT OR UPDATE ON saved_filters
  FOR EACH ROW EXECUTE FUNCTION notify_sync_change();
--> statement-breakpoint
CREATE TRIGGER user_settings_notify_sync AFTER INSERT OR UPDATE ON user_settings
  FOR EACH ROW EXECUTE FUNCTION notify_sync_change();
--> statement-breakpoint
CREATE TRIGGER notes_notify_sync AFTER INSERT OR UPDATE ON notes
  FOR EACH ROW EXECUTE FUNCTION notify_sync_change();
--> statement-breakpoint
CREATE TRIGGER events_notify_sync AFTER INSERT OR UPDATE ON events
  FOR EACH ROW EXECUTE FUNCTION notify_sync_change();
--> statement-breakpoint
-- A session that ends (sign-out, a device signed out from Settings, the account deleted) closes that
-- device's live stream on whichever API replica holds it.
CREATE FUNCTION notify_session_end() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('ekagram_session_end', OLD.id);
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sessions_notify_end AFTER DELETE ON sessions
  FOR EACH ROW EXECUTE FUNCTION notify_session_end();
