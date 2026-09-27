-- Every insert and update of a synced row takes the next value from the global sync_version_seq,
-- so GET /sync/pull can return "everything that changed after cursor N" in order (ADR 0004).
-- Doing this in the database means no write path can forget to bump it.
--
-- Versions are handed out at write time but become visible at commit time, so two transactions could
-- commit out of order: one holding version 100 still in flight while 101 is already visible. A client
-- pulling at that moment would move its cursor past 100 and never see that change. Pulls are per
-- user, so it is enough that each user's versions become visible in order: before taking a version,
-- the trigger takes a transaction-scoped advisory lock on the row's user. Concurrent write
-- transactions for the same user therefore commit in version order, while different users never
-- wait on each other. (A transaction writing rows for several users - admin tooling - should touch
-- users in a consistent order to avoid deadlocks.)
CREATE FUNCTION bump_server_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ekagram.sync:' || NEW.user_id, 0));
  NEW.server_version := nextval('sync_version_seq');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tasks_bump_server_version BEFORE INSERT OR UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION bump_server_version();
--> statement-breakpoint
CREATE TRIGGER projects_bump_server_version BEFORE INSERT OR UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION bump_server_version();
--> statement-breakpoint
CREATE TRIGGER focus_sessions_bump_server_version BEFORE INSERT OR UPDATE ON focus_sessions
  FOR EACH ROW EXECUTE FUNCTION bump_server_version();
--> statement-breakpoint
CREATE TRIGGER saved_filters_bump_server_version BEFORE INSERT OR UPDATE ON saved_filters
  FOR EACH ROW EXECUTE FUNCTION bump_server_version();
--> statement-breakpoint
CREATE TRIGGER user_settings_bump_server_version BEFORE INSERT OR UPDATE ON user_settings
  FOR EACH ROW EXECUTE FUNCTION bump_server_version();
