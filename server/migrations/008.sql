CREATE TABLE IF NOT EXISTS stored_files (
  id text PRIMARY KEY,
  owner_key text NOT NULL,
  kind text NOT NULL,
  mime text NOT NULL,
  bytes bigint NOT NULL,
  room_id text,
  name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stored_files_owner ON stored_files (owner_key, kind)
