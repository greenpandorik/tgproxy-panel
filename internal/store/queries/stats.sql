-- InsertSnapshot's dc_latency is coalesced so a caller with no DC data (a tproxy node, or a
-- Go nil) lands the column's '{}' rather than a NULL the NOT NULL constraint would reject.
--
-- The web_* columns are the opposite case: they are the raw cumulative counters telemt
-- reports, and a metric family the node did not expose is written as NULL rather than 0. A
-- zero would read as a measurement ("no failures") where the truth is that nothing was
-- measured, so every one of them is passed as a nullable argument and never coalesced.
-- name: InsertSnapshot :exec
INSERT INTO node_stats_snapshots (node_id, sessions_live, streams_live, bytes_up, bytes_down, sessions_created, limit_hits, mtproxy_raw, relay_raw,
  cpu_percent, mem_used_percent, disk_used_percent, cpu_utilisation_percent, load_average_1, dc_latency,
  web_carrier_selections_https, web_carrier_selections_https_lanes,
  web_carrier_selections_websocket, web_carrier_selections_websocket_lanes,
  web_carrier_failures, web_rejected_attempts, web_evicted_sessions, web_bridge_recoveries,
  web_learning_entries, people_online)
VALUES (sqlc.arg('node_id'), sqlc.arg('sessions_live'), sqlc.arg('streams_live'),
  sqlc.narg('bytes_up')::bigint, sqlc.narg('bytes_down')::bigint,
  sqlc.arg('sessions_created'), sqlc.arg('limit_hits'), sqlc.arg('mtproxy_raw'), sqlc.arg('relay_raw'),
  sqlc.narg('cpu_percent')::real, sqlc.arg('mem_used_percent'), sqlc.arg('disk_used_percent'),
  sqlc.narg('cpu_utilisation_percent')::real, sqlc.narg('load_average_1')::real,
  coalesce(sqlc.narg('dc_latency')::jsonb, '{}'::jsonb),
  sqlc.narg('web_carrier_selections_https')::bigint,
  sqlc.narg('web_carrier_selections_https_lanes')::bigint,
  sqlc.narg('web_carrier_selections_websocket')::bigint,
  sqlc.narg('web_carrier_selections_websocket_lanes')::bigint,
  sqlc.narg('web_carrier_failures')::bigint,
  sqlc.narg('web_rejected_attempts')::bigint,
  sqlc.narg('web_evicted_sessions')::bigint,
  sqlc.narg('web_bridge_recoveries')::bigint,
  sqlc.narg('web_learning_entries')::int,
  sqlc.narg('people_online')::int);

-- name: ListSnapshots :many
SELECT * FROM node_stats_snapshots WHERE node_id = $1 AND taken_at >= $2 AND taken_at <= $3 ORDER BY taken_at;

-- name: ListSnapshotsAllNodes :many
SELECT node_id, taken_at, sessions_live, streams_live, bytes_up, bytes_down, cpu_percent,
       cpu_utilisation_percent, mem_used_percent, disk_used_percent, dc_latency, people_online
FROM node_stats_snapshots WHERE taken_at >= $1 AND taken_at <= $2 ORDER BY node_id, taken_at;

-- ListSnapshotsAllNodesBucketed collapses snapshots into fixed-width time buckets in the
-- database. The unbucketed query returns one row per node per minute, so a wide range is
-- bounded only by retention (30 days x 1440/day x N nodes) and the whole set has to be
-- materialised in Go before it can be thinned. Bucketing first makes the result size
-- O(range/step) per node instead.
--
-- A bucket whose rows all say "not measured" has no value to report, and an aggregate over
-- nothing is NULL. Rather than widen every column, each nullable series carries a count of the
-- readings that went into it: zero readings means the number beside it is filler, not a zero
-- anyone measured.
--
-- sessions_live/streams_live are gauges, so the bucket's average is the honest summary;
-- bytes_up/bytes_down are monotonic counters, so the bucket's max is its closing value and
-- consecutive maxima give the correct average rate over the interval between the buckets'
-- closing timestamps. The point's own timestamp is max(taken_at) rather than the bucket
-- boundary for exactly that reason: a partial trailing bucket would otherwise be divided by
-- the full step width and under-report the current rate. The load percentages are gauges
-- like the session counts and get the same average. node_stats_node_time_idx
-- (node_id, taken_at DESC) covers the scan.
--
-- dc_latency is a {"<dc>": <ms>} object per row, averaged per DC over the rows of the bucket
-- that carry that DC (a row without the key is "unknown", not 0, so it must not drag the
-- mean down). That is a second pass over the same rows: the keys are unnested with
-- jsonb_each, averaged per (node, bucket, dc) and folded back into one object per bucket,
-- then joined onto the scalar aggregates by bucket. A bucket none of whose rows measured any
-- DC gets '{}'.
-- name: ListSnapshotsAllNodesBucketed :many
WITH scalars AS (
  SELECT r.node_id,
         floor(extract(epoch FROM r.taken_at) / sqlc.arg('step')::bigint) AS bucket,
         max(r.taken_at)::timestamptz AS taken_at,
         round(avg(r.sessions_live))::int AS sessions_live,
         round(avg(r.streams_live))::int AS streams_live,
         coalesce(max(r.bytes_up), 0)::bigint AS bytes_up,
         count(r.bytes_up)::bigint AS bytes_readings,
         coalesce(max(r.bytes_down), 0)::bigint AS bytes_down,
         coalesce(avg(r.cpu_percent), 0)::real AS cpu_percent,
         coalesce(avg(r.cpu_utilisation_percent), 0)::real AS cpu_utilisation_percent,
         count(r.cpu_utilisation_percent)::bigint AS cpu_utilisation_readings,
         avg(r.mem_used_percent)::real AS mem_used_percent,
         avg(r.disk_used_percent)::real AS disk_used_percent,
         coalesce(round(avg(r.people_online)), 0)::int AS people_online,
         count(r.people_online)::bigint AS people_readings
  FROM node_stats_snapshots r
  WHERE r.taken_at >= sqlc.arg('from_at') AND r.taken_at <= sqlc.arg('to_at')
  GROUP BY r.node_id, 2
), per_dc AS (
  SELECT s.node_id,
         floor(extract(epoch FROM s.taken_at) / sqlc.arg('step')::bigint) AS bucket,
         d.key AS dc,
         avg((d.value #>> '{}')::float8) AS latency_ms
  FROM node_stats_snapshots s, jsonb_each(s.dc_latency) AS d(key, value)
  WHERE s.taken_at >= sqlc.arg('from_at') AND s.taken_at <= sqlc.arg('to_at')
  GROUP BY s.node_id, 2, d.key
), dc AS (
  SELECT node_id, bucket, jsonb_object_agg(dc, latency_ms) AS dc_latency
  FROM per_dc GROUP BY node_id, bucket
)
SELECT scalars.node_id,
       scalars.taken_at,
       scalars.sessions_live,
       scalars.streams_live,
       scalars.bytes_up,
       scalars.bytes_readings,
       scalars.bytes_down,
       scalars.cpu_percent,
       scalars.cpu_utilisation_percent,
       scalars.cpu_utilisation_readings,
       scalars.mem_used_percent,
       scalars.disk_used_percent,
       scalars.people_online,
       scalars.people_readings,
       coalesce(dc.dc_latency, '{}'::jsonb)::jsonb AS dc_latency
FROM scalars
LEFT JOIN dc ON dc.node_id = scalars.node_id AND dc.bucket = scalars.bucket
ORDER BY scalars.node_id, scalars.taken_at;

-- LatestSnapshots is each node's newest snapshot taken after since; a node with none counts for nothing.
-- name: LatestSnapshots :many
SELECT DISTINCT ON (node_id) * FROM node_stats_snapshots WHERE taken_at > sqlc.arg('since') ORDER BY node_id, taken_at DESC;

-- LiveSnapshots is LatestSnapshots for the live figures only, leaving out servers marked offline.
-- name: LiveSnapshots :many
SELECT DISTINCT ON (s.node_id) s.node_id, s.taken_at, s.sessions_live, s.streams_live, s.bytes_up, s.bytes_down, s.people_online
FROM node_stats_snapshots s JOIN nodes n ON n.id = s.node_id
WHERE s.taken_at > sqlc.arg('since') AND n.status <> 'offline'
ORDER BY s.node_id, s.taken_at DESC;

-- name: NodeLiveSnapshot :one
SELECT s.node_id, s.taken_at, s.sessions_live, s.streams_live, s.bytes_up, s.bytes_down, s.people_online
FROM node_stats_snapshots s JOIN nodes n ON n.id = s.node_id
WHERE s.node_id = sqlc.arg('node_id') AND s.taken_at > sqlc.arg('since') AND n.status <> 'offline'
ORDER BY s.taken_at DESC LIMIT 1;

-- name: DeleteOldSnapshots :exec
DELETE FROM node_stats_snapshots WHERE taken_at < $1;

-- name: InsertFleetSnapshot :exec
INSERT INTO fleet_stats_snapshots (people_online, people_15m, connections) VALUES ($1, $2, $3);

-- name: LatestFleetSnapshot :one
SELECT * FROM fleet_stats_snapshots WHERE taken_at > sqlc.arg('since') ORDER BY taken_at DESC LIMIT 1;

-- name: DeleteOldFleetSnapshots :exec
DELETE FROM fleet_stats_snapshots WHERE taken_at < $1;

-- FleetPeopleSeries is the fleet head count averaged over buckets of step seconds.
-- name: FleetPeopleSeries :many
SELECT max(taken_at)::timestamptz AS t, round(avg(people_online))::int AS people_online
FROM fleet_stats_snapshots
WHERE taken_at >= sqlc.arg('since')
GROUP BY floor(extract(epoch FROM taken_at) / sqlc.arg('step')::bigint)
ORDER BY 1;

-- FleetTraffic sums every node's counter steps in two windows, since..mid and mid onwards. A step
-- across a counter restart counts as nothing.
-- name: FleetTraffic :one
WITH steps AS (
  SELECT taken_at,
         bytes_up - lag(bytes_up) OVER w AS up,
         bytes_down - lag(bytes_down) OVER w AS down
  FROM node_stats_snapshots
  WHERE taken_at >= sqlc.arg('since')
  WINDOW w AS (PARTITION BY node_id ORDER BY taken_at)
)
SELECT
  coalesce(sum(GREATEST(up, 0) + GREATEST(down, 0)) FILTER (WHERE taken_at >= sqlc.arg('mid')), 0)::bigint AS current,
  count(*) FILTER (WHERE taken_at >= sqlc.arg('mid') AND (up IS NOT NULL OR down IS NOT NULL)) AS current_steps,
  coalesce(sum(GREATEST(up, 0) + GREATEST(down, 0)) FILTER (WHERE taken_at < sqlc.arg('mid')), 0)::bigint AS previous,
  count(*) FILTER (WHERE taken_at < sqlc.arg('mid') AND (up IS NOT NULL OR down IS NOT NULL)) AS previous_steps,
  coalesce(min(taken_at), now())::timestamptz AS earliest
FROM steps;

-- name: InsertAlert :one
INSERT INTO alerts (node_id, kind, message) VALUES ($1, $2, $3) RETURNING *;

-- ResolveNodeAlerts reports the number of rows it actually closed (:execrows)
-- so callers can tell "an alert was open and just got resolved" from "there was
-- nothing to resolve" without a separate SELECT.
-- name: ResolveNodeAlerts :execrows
UPDATE alerts SET resolved_at = now() WHERE node_id = $1 AND kind = $2 AND resolved_at IS NULL;

-- name: ListOpenAlerts :many
SELECT a.*, n.name AS node_name FROM alerts a LEFT JOIN nodes n ON n.id = a.node_id WHERE a.resolved_at IS NULL ORDER BY a.created_at DESC;

-- ListUnreadAlerts is ListOpenAlerts without the alerts an operator has marked read.
-- name: ListUnreadAlerts :many
SELECT a.*, n.name AS node_name FROM alerts a LEFT JOIN nodes n ON n.id = a.node_id
WHERE a.resolved_at IS NULL AND a.read_at IS NULL ORDER BY a.created_at DESC;

-- MarkAlertsRead hides open alerts from the inbox. They stay open until their problem clears.
-- name: MarkAlertsRead :execrows
UPDATE alerts SET read_at = now()
WHERE id = ANY(sqlc.arg('ids')::bigint[]) AND resolved_at IS NULL AND read_at IS NULL;

-- InsertAlertOnce raises an alert unless the node already has an open one of that kind.
-- name: InsertAlertOnce :execrows
INSERT INTO alerts (node_id, kind, message)
SELECT sqlc.arg('node_id')::uuid, sqlc.arg('kind')::text, sqlc.arg('message')::text
WHERE NOT EXISTS (
  SELECT 1 FROM alerts WHERE node_id = sqlc.arg('node_id')::uuid AND kind = sqlc.arg('kind')::text AND resolved_at IS NULL
);

-- key_stats_snapshots hold per-key traffic/connection counters read from telemt
-- nodes. They are written by the stats worker and read by the key drawer.
-- total_octets and quota_used_bytes are nullable: a user the node listed but did not count is a
-- reading that was not taken. Storing zero there is charged as a full session's consumption by the
-- next reading, while the connection count beside it is known and worth keeping.
-- name: InsertKeyStatsSnapshot :exec
INSERT INTO key_stats_snapshots (access_key_id, node_id, connections, total_octets, quota_used_bytes, active_ips)
VALUES (sqlc.arg('access_key_id'), sqlc.arg('node_id'), sqlc.arg('connections'),
  sqlc.narg('total_octets')::bigint, sqlc.narg('quota_used_bytes')::bigint, sqlc.arg('active_ips'));

-- name: ListKeyStatsSnapshots :many
SELECT s.*, n.name AS node_name FROM key_stats_snapshots s JOIN nodes n ON n.id = s.node_id
WHERE s.access_key_id = $1 AND s.taken_at >= $2 AND s.taken_at <= $3
ORDER BY s.node_id, s.taken_at;

-- ListKeyStatsSnapshotsBucketed is ListKeyStatsSnapshots with the thinning done in the
-- database, mirroring ListSnapshotsAllNodesBucketed. The unbucketed query returns one row per
-- key per node per minute, so a 31-day window is ~45k rows per node that Go loads in full only
-- to throw all but 1000 of them away. Bucketing first makes the result O(range/step) per node.
--
-- connections is a gauge, so the bucket's average is the honest summary; total_octets is a
-- monotonic counter, so the bucket's max is its closing value and consecutive maxima give the
-- correct traffic between two buckets. The point's timestamp is max(taken_at), not the bucket
-- boundary, so a partial trailing bucket is placed where its data actually ends.
--
-- total_octets is NULL in rows where the node reported connections but not the counter, so a
-- bucket can have no counter reading at all: octet_readings is 0 there and total_octets is a
-- placeholder the caller must not treat as a value.
-- name: ListKeyStatsSnapshotsBucketed :many
SELECT s.node_id,
       n.name AS node_name,
       max(s.taken_at)::timestamptz AS taken_at,
       round(avg(s.connections))::int AS connections,
       coalesce(max(s.total_octets), 0)::bigint AS total_octets,
       count(s.total_octets)::bigint AS octet_readings
FROM key_stats_snapshots s JOIN nodes n ON n.id = s.node_id
WHERE s.access_key_id = sqlc.arg('access_key_id')
  AND s.taken_at >= sqlc.arg('from_at') AND s.taken_at <= sqlc.arg('to_at')
GROUP BY s.node_id, n.name, floor(extract(epoch FROM s.taken_at) / sqlc.arg('step')::bigint)
ORDER BY s.node_id, 3;

-- KeyTrafficLast30d reports, per key, how many octets the key moved inside the window: the sum
-- of the positive step-to-step deltas of total_octets on each node, summed over the nodes.
--
-- total_octets is a *process-scoped* cumulative counter, so it restarts at zero whenever telemt
-- does. Taking the endpoints (last - first) therefore reads a restarted node as negative and
-- clamps the whole window to zero, discarding the traffic before the restart as well as after
-- it. Summing consecutive deltas and clamping each one instead keeps every complete interval
-- and loses only the single step that spans the restart. lag() over (key, node) ordered by time
-- gives the previous reading; the first row of each run has no predecessor and GREATEST ignores
-- the resulting NULL, so it contributes nothing.
-- The whole page of keys is answered by one query - the keys list must not fan out per row.
-- name: KeyTrafficLast30d :many
WITH deltas AS (
  SELECT access_key_id,
         GREATEST(total_octets - lag(total_octets) OVER (
           PARTITION BY access_key_id, node_id ORDER BY taken_at), 0) AS octets
  FROM key_stats_snapshots
  WHERE access_key_id = ANY(sqlc.arg('key_ids')::uuid[]) AND taken_at >= sqlc.arg('since')
)
SELECT access_key_id, coalesce(sum(octets), 0)::bigint AS traffic FROM deltas GROUP BY access_key_id;

-- name: UpsertKeyPresence :exec
INSERT INTO key_presence (access_key_id, connections, devices, devices_15m, updated_at)
SELECT u.access_key_id, u.connections, u.devices, u.devices_15m, now()
FROM (
  SELECT unnest(sqlc.arg('key_ids')::uuid[]) AS access_key_id,
         unnest(sqlc.arg('connections')::int[]) AS connections,
         unnest(sqlc.arg('devices')::int[]) AS devices,
         unnest(sqlc.arg('devices_15m')::int[]) AS devices_15m
) u
WHERE EXISTS (SELECT 1 FROM access_keys k WHERE k.id = u.access_key_id)
ON CONFLICT (access_key_id) DO UPDATE SET connections = EXCLUDED.connections, devices = EXCLUDED.devices,
  devices_15m = EXCLUDED.devices_15m, updated_at = EXCLUDED.updated_at;

-- name: ClearKeyPresence :exec
UPDATE key_presence SET connections = 0, devices = 0, devices_15m = 0, updated_at = now()
WHERE NOT (access_key_id = ANY(coalesce(sqlc.arg('keep')::uuid[], '{}'::uuid[])))
  AND (connections <> 0 OR devices <> 0 OR devices_15m <> 0);

-- name: KeyPresenceForKeys :many
SELECT access_key_id, connections, devices, devices_15m FROM key_presence
WHERE access_key_id = ANY(sqlc.arg('key_ids')::uuid[]) AND updated_at > sqlc.arg('since');

-- InsertKeyPresenceSamples records a sample for every shared key that was given a reading or is
-- live; personal keys get none. nodes holds {"<node id>": {"people", "connections"}} as text.
-- name: InsertKeyPresenceSamples :exec
INSERT INTO key_presence_samples (access_key_id, taken_at, people, connections, nodes)
SELECT k.id, sqlc.arg('taken_at')::timestamptz, coalesce(u.people, 0), coalesce(u.connections, 0),
       coalesce(u.nodes::jsonb, '{}'::jsonb)
FROM access_keys k
LEFT JOIN (
  SELECT unnest(sqlc.arg('key_ids')::uuid[]) AS access_key_id,
         unnest(sqlc.arg('people')::int[]) AS people,
         unnest(sqlc.arg('connections')::int[]) AS connections,
         unnest(sqlc.arg('nodes')::text[]) AS nodes
) u ON u.access_key_id = k.id
WHERE k.type = 'SHARED'
  AND (u.access_key_id IS NOT NULL OR (k.status <> 'revoked' AND k.disabled_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > sqlc.arg('taken_at')::timestamptz)));

-- KeyPresenceSeries averages a key's samples in (from_at, to_at] over buckets of step seconds,
-- numbered from 0 at from_at.
-- name: KeyPresenceSeries :many
SELECT (ceil(extract(epoch FROM taken_at - sqlc.arg('from_at')::timestamptz) / sqlc.arg('step')::bigint) - 1)::int AS bucket,
       round(avg(people))::int AS people,
       round(avg(connections))::int AS connections
FROM key_presence_samples
WHERE access_key_id = sqlc.arg('access_key_id')
  AND taken_at > sqlc.arg('from_at')::timestamptz AND taken_at <= sqlc.arg('to_at')::timestamptz
GROUP BY 1
ORDER BY 1;

-- KeyPresenceNodes splits a key's newest sample after since by server, over the servers it is
-- bound to or was seen on, in the shared server order.
-- name: KeyPresenceNodes :many
WITH latest AS (
  SELECT s.nodes FROM key_presence_samples s
  WHERE s.access_key_id = sqlc.arg('access_key_id') AND s.taken_at > sqlc.arg('since')
  ORDER BY s.taken_at DESC LIMIT 1
)
SELECT n.id AS node_id, n.name AS node_name,
       coalesce((l.nodes -> n.id::text ->> 'people')::int, 0)::int AS people,
       coalesce((l.nodes -> n.id::text ->> 'connections')::int, 0)::int AS connections
FROM nodes n LEFT JOIN latest l ON true
WHERE EXISTS (SELECT 1 FROM key_bindings b WHERE b.access_key_id = sqlc.arg('access_key_id') AND b.node_id = n.id)
   OR (l.nodes -> n.id::text) IS NOT NULL
ORDER BY n.sort_order, n.created_at;

-- name: DeleteOldKeyPresenceSamples :execrows
DELETE FROM key_presence_samples s
WHERE s.id IN (
  SELECT b.id FROM key_presence_samples b
  WHERE b.taken_at < sqlc.arg('before') ORDER BY b.taken_at LIMIT sqlc.arg('batch')
);

-- name: LatestKeyStatsSnapshots :many
SELECT DISTINCT ON (node_id) * FROM key_stats_snapshots WHERE access_key_id = $1 ORDER BY node_id, taken_at DESC;

-- DeleteOldKeyStatsSnapshots removes one bounded batch of expired rows and reports how many it
-- deleted, so the caller can loop until the sweep is done. An unbounded DELETE over the largest
-- table in the database takes a single long-running statement whose locks and WAL burst are
-- felt by every other query; a batch keeps each statement short. key_stats_taken_at_idx
-- (migration 00006) is what makes the inner SELECT an index scan rather than a seq scan.
-- name: DeleteOldKeyStatsSnapshots :execrows
DELETE FROM key_stats_snapshots s
WHERE s.id IN (
  SELECT b.id FROM key_stats_snapshots b
  WHERE b.taken_at < sqlc.arg('before') ORDER BY b.taken_at LIMIT sqlc.arg('batch')
);

-- Half-hour intervals with an actual reading, oldest first. Silence may
-- also mean monitoring was unavailable, so this is not an uptime estimate.
-- name: NodeReportingIntervals :many
SELECT node_id,
       floor(extract(epoch FROM (taken_at - sqlc.arg('since')::timestamptz)) / 1800)::int AS bucket
FROM node_stats_snapshots
WHERE taken_at >= sqlc.arg('since') AND taken_at < sqlc.arg('until_at')::timestamptz
GROUP BY node_id, 2
ORDER BY node_id, 2;
