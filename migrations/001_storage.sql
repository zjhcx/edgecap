-- All mutations execute inside one PostgreSQL transaction. Advisory locks also
-- serialize operations on absent keys, which row locks alone cannot protect.
CREATE TABLE IF NOT EXISTS cap_storage (
  key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('string', 'hash', 'set')),
  value jsonb NOT NULL,
  expires_at timestamptz
);
CREATE INDEX IF NOT EXISTS cap_storage_expiry ON cap_storage(expires_at)
  WHERE expires_at IS NOT NULL;

CREATE OR REPLACE FUNCTION cap_command(cmd text, args text[])
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  k text := args[1];
  r cap_storage%ROWTYPE;
  v jsonb;
  result jsonb;
  n bigint := 0;
  i integer;
  field text;
  expiry timestamptz;
  only_absent boolean := false;
BEGIN
  cmd := upper(cmd);
  IF cmd = 'PING' THEN RETURN to_jsonb('PONG'::text); END IF;
  IF cmd = 'KEYS' THEN
    SELECT coalesce(jsonb_agg(key), '[]') INTO result FROM cap_storage
      WHERE (expires_at IS NULL OR expires_at > clock_timestamp())
      AND key LIKE replace(replace(k, '*', '%'), '?', '_');
    RETURN result;
  END IF;
  IF cmd IN ('DEL', 'UNLINK', 'EXISTS', 'MGET') THEN
    -- Always acquire multiple locks in the same order to avoid deadlocks.
    FOR field IN SELECT DISTINCT unnest(args) ORDER BY 1 LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended(field, 0));
    END LOOP;
    IF cmd IN ('DEL', 'UNLINK') THEN
      DELETE FROM cap_storage WHERE key = ANY(args)
        AND (expires_at IS NULL OR expires_at > clock_timestamp());
      GET DIAGNOSTICS n = ROW_COUNT;
      RETURN to_jsonb(n);
    ELSIF cmd = 'EXISTS' THEN
      SELECT count(*) INTO n FROM cap_storage WHERE key = ANY(args)
        AND (expires_at IS NULL OR expires_at > clock_timestamp());
      RETURN to_jsonb(n);
    ELSE
      SELECT coalesce(jsonb_agg(s.value ORDER BY a.ord), '[]') INTO result
      FROM unnest(args) WITH ORDINALITY a(key, ord)
      LEFT JOIN cap_storage s ON s.key = a.key
        AND (s.expires_at IS NULL OR s.expires_at > clock_timestamp());
      RETURN result;
    END IF;
  END IF;
  IF k IS NULL THEN RAISE EXCEPTION 'Missing key'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(k, 0));
  DELETE FROM cap_storage WHERE key = k AND expires_at <= clock_timestamp();
  SELECT * INTO r FROM cap_storage WHERE key = k;
  IF cmd IN ('GET', 'GETDEL', 'GETBUFFER') THEN
    IF r.key IS NOT NULL AND r.kind <> 'string' THEN RAISE EXCEPTION 'WRONGTYPE'; END IF;
    IF cmd = 'GETDEL' THEN DELETE FROM cap_storage WHERE key = k; END IF;
    RETURN r.value;
  ELSIF cmd = 'SET' THEN
    i := 3;
    WHILE i <= coalesce(array_length(args, 1), 0) LOOP
      IF upper(args[i]) = 'NX' THEN only_absent := true;
      ELSIF upper(args[i]) = 'EX' THEN
        i := i + 1; expiry := clock_timestamp() + args[i]::double precision * interval '1 second';
      ELSIF upper(args[i]) = 'PX' THEN
        i := i + 1; expiry := clock_timestamp() + args[i]::double precision * interval '1 millisecond';
      ELSE RAISE EXCEPTION 'Unsupported SET option: %', args[i]; END IF;
      i := i + 1;
    END LOOP;
    IF only_absent AND r.key IS NOT NULL THEN RETURN NULL; END IF;
    INSERT INTO cap_storage VALUES(k, 'string', to_jsonb(args[2]), expiry)
      ON CONFLICT(key) DO UPDATE SET kind = 'string', value = excluded.value, expires_at = excluded.expires_at;
    RETURN to_jsonb('OK'::text);
  ELSIF cmd = 'EXPIRE' THEN
    IF r.key IS NULL THEN RETURN '0'::jsonb; END IF;
    UPDATE cap_storage SET expires_at = clock_timestamp() + args[2]::double precision * interval '1 second' WHERE key = k;
    RETURN '1'::jsonb;
  ELSIF cmd = 'TTL' THEN
    IF r.key IS NULL THEN RETURN '-2'::jsonb; END IF;
    IF r.expires_at IS NULL THEN RETURN '-1'::jsonb; END IF;
    RETURN to_jsonb(greatest(0, floor(extract(epoch FROM r.expires_at - clock_timestamp())))::bigint);
  ELSIF cmd IN ('INCR', 'DECR') THEN
    IF r.key IS NOT NULL AND r.kind <> 'string' THEN RAISE EXCEPTION 'WRONGTYPE'; END IF;
    n := coalesce((r.value #>> '{}')::bigint, 0) + CASE WHEN cmd = 'INCR' THEN 1 ELSE -1 END;
    INSERT INTO cap_storage VALUES(k, 'string', to_jsonb(n::text), r.expires_at)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value;
    RETURN to_jsonb(n);
  ELSIF cmd IN ('HGET', 'HMGET', 'HGETALL', 'HSET', 'HMSET', 'HDEL', 'HINCRBY') THEN
    IF r.key IS NOT NULL AND r.kind <> 'hash' THEN RAISE EXCEPTION 'WRONGTYPE'; END IF;
    v := coalesce(r.value, '{}'::jsonb);
    IF cmd = 'HGET' THEN RETURN v -> args[2];
    ELSIF cmd = 'HGETALL' THEN RETURN v;
    ELSIF cmd = 'HMGET' THEN
      SELECT coalesce(jsonb_agg(v -> a.val ORDER BY a.ord), '[]') INTO result
      FROM unnest(args[2:]) WITH ORDINALITY a(val, ord);
      RETURN result;
    ELSIF cmd IN ('HSET', 'HMSET') THEN
      IF array_length(args, 1) % 2 <> 1 THEN RAISE EXCEPTION 'Invalid field/value pairs'; END IF;
      i := 2;
      WHILE i <= array_length(args, 1) LOOP
        IF NOT v ? args[i] THEN n := n + 1; END IF;
        v := jsonb_set(v, ARRAY[args[i]], to_jsonb(args[i + 1]));
        i := i + 2;
      END LOOP;
    ELSIF cmd = 'HDEL' THEN
      FOREACH field IN ARRAY args[2:] LOOP
        IF v ? field THEN n := n + 1; END IF;
        v := v - field;
      END LOOP;
    ELSE
      n := coalesce((v ->> args[2])::bigint, 0) + args[3]::bigint;
      v := jsonb_set(v, ARRAY[args[2]], to_jsonb(n::text));
    END IF;
    IF v = '{}'::jsonb THEN DELETE FROM cap_storage WHERE key = k;
    ELSE
      INSERT INTO cap_storage VALUES(k, 'hash', v, r.expires_at)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value;
    END IF;
    IF cmd = 'HMSET' THEN RETURN to_jsonb('OK'::text); END IF;
    RETURN to_jsonb(n);
  ELSIF cmd IN ('SADD', 'SREM', 'SMEMBERS', 'SCARD', 'SISMEMBER') THEN
    IF r.key IS NOT NULL AND r.kind <> 'set' THEN RAISE EXCEPTION 'WRONGTYPE'; END IF;
    v := coalesce(r.value, '{}'::jsonb);
    IF cmd = 'SMEMBERS' THEN
      SELECT coalesce(jsonb_agg(j.key), '[]') INTO result FROM jsonb_each(v) j;
      RETURN result;
    ELSIF cmd = 'SCARD' THEN SELECT count(*) INTO n FROM jsonb_each(v); RETURN to_jsonb(n);
    ELSIF cmd = 'SISMEMBER' THEN RETURN to_jsonb(CASE WHEN v ? args[2] THEN 1 ELSE 0 END);
    END IF;
    FOREACH field IN ARRAY args[2:] LOOP
      IF cmd = 'SADD' THEN
        IF NOT v ? field THEN n := n + 1; END IF;
        v := jsonb_set(v, ARRAY[field], 'true'::jsonb);
      ELSE
        IF v ? field THEN n := n + 1; END IF;
        v := v - field;
      END IF;
    END LOOP;
    IF v = '{}'::jsonb THEN DELETE FROM cap_storage WHERE key = k;
    ELSE
      INSERT INTO cap_storage VALUES(k, 'set', v, r.expires_at)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value;
    END IF;
    RETURN to_jsonb(n);
  END IF;
  RAISE EXCEPTION 'Unsupported storage command: %', cmd;
END;
$$;
