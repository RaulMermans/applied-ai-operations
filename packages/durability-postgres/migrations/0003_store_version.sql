-- The store version (ADR-055). A process declares the version it was built for
-- in the setting `aao.store_version`. The database refuses the writes of every
-- other process, also of one that was already running before an upgrade.
--
-- A later migration that raises the version updates `aao.store_meta` first, so
-- its own changes to the data are allowed. A new table needs this trigger too.

CREATE TABLE aao.store_meta (
  only_row      boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  store_version integer NOT NULL CHECK (store_version >= 1)
);
INSERT INTO aao.store_meta (store_version) VALUES (1);

CREATE FUNCTION aao.require_store_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE stored integer;
BEGIN
  SELECT store_version INTO stored FROM aao.store_meta;
  IF stored IS NULL OR current_setting('aao.store_version', true) IS DISTINCT FROM stored::text THEN
    RAISE EXCEPTION 'This process was built for another version of the AAO store.'
      USING ERRCODE = 'AAOSV', HINT = 'Stop it. AAO processes set aao.store_version by themselves.';
  END IF;
  RETURN NULL;
END $$;

DO $$
DECLARE item text;
BEGIN
  FOR item IN SELECT tablename FROM pg_tables WHERE schemaname = 'aao' AND tablename NOT IN ('schema_migrations', 'store_meta') LOOP
    EXECUTE format('CREATE TRIGGER store_version BEFORE INSERT OR UPDATE OR DELETE ON aao.%I FOR EACH STATEMENT EXECUTE FUNCTION aao.require_store_version()', item);
  END LOOP;
END $$;
