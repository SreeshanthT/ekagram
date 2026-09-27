-- Every insert and update of a synced row takes the next value from the global sync_version_seq,
-- so GET /sync/pull can return "everything that changed after cursor N" in order (ADR 0004).
-- Doing this in the database means no write path can forget to bump it.
CREATE FUNCTION bump_server_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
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
