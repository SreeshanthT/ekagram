-- Real-time sync (#245): every write to a synced row also tells the API's listeners which account
-- changed, so its other devices sync right away. NOTIFY is delivered only when the transaction
-- commits (nothing for a rollback), and Postgres merges identical notices within one transaction:
-- a push of 50 records is one notice. The payload is only the user id; devices fetch the change
-- itself through the usual pull.
CREATE OR REPLACE FUNCTION bump_server_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ekagram.sync:' || NEW.user_id, 0));
  NEW.server_version := nextval('sync_version_seq');
  PERFORM pg_notify('ekagram_sync', NEW.user_id);
  RETURN NEW;
END;
$$;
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
