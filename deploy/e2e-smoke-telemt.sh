#!/usr/bin/env bash
# End-to-end smoke test for the panel + fakenode-telemt stack (spec §6 test bench).
#
# Same two-phase shape as e2e-smoke.sh, because the container needs an install token that
# only exists once a node has been created:
#
#   PANEL_URL=... ADMIN_USER=... ADMIN_PASS=... deploy/e2e-smoke-telemt.sh
#     -> creates a telemt node, prints FAKENODE_INSTALL_TOKEN=<token> and exits
#   FAKENODE_INSTALL_TOKEN=<token> docker compose --profile dev-telemt up -d --build fakenode-telemt
#   PANEL_URL=... ADMIN_USER=... ADMIN_PASS=... deploy/e2e-smoke-telemt.sh --continue
#     -> waits for the node, creates a limited key, and verifies the REAL telemt process on
#        the node received it through the control API without a restart
#
# Requires: curl, jq, docker. Ends with the line "SMOKE OK" on success.
set -euo pipefail

PANEL_URL="${PANEL_URL:?PANEL_URL is required}"
ADMIN_USER="${ADMIN_USER:?ADMIN_USER is required}"
ADMIN_PASS="${ADMIN_PASS:?ADMIN_PASS is required}"
NODE_HOSTNAME="${NODE_HOSTNAME:-fakenode-telemt.local}"
CLASSIC_PORT="${CLASSIC_PORT:-8443}"
NODE_SERVICE=fakenode-telemt

# The key's limits, asserted end to end: the panel stores them, the agent pushes them over
# telemt's control API, and telemt reports them back on /v1/users.
QUOTA_BYTES=1073741824
MAX_UNIQUE_IPS=2

CONTINUE=0
if [[ "${1:-}" == "--continue" ]]; then
	CONTINUE=1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_FILE="${E2E_STATE_FILE:-$SCRIPT_DIR/.e2e-smoke-telemt-state}"
COOKIE_JAR="$(mktemp -t tgwp-e2e-telemt-cookies.XXXXXX)"
trap 'rm -f "$COOKIE_JAR"' EXIT

log() { echo "[e2e-telemt] $*"; }
die() {
	echo "[e2e-telemt] FAIL: $*" >&2
	exit 1
}

for bin in curl jq docker; do
	command -v "$bin" >/dev/null 2>&1 || die "$bin is required on PATH"
done

compose() { (cd "$SCRIPT_DIR" && docker compose "$@"); }

# node_exec runs a command inside the fakenode-telemt container.
node_exec() { compose exec -T "$NODE_SERVICE" "$@"; }

# telemt_api GETs one control-API path on the node, authenticating with the token file
# init-node wrote. The token never leaves the container.
telemt_api() {
	# The token goes in on stdin rather than as an argument, so it is not visible in
	# /proc/*/cmdline while the call is in flight.
	node_exec sh -c "curl -s -H @- http://127.0.0.1:9091$1 <<EOF
Authorization: \$(cat /etc/telemt/api.token)
EOF"
}

telemt_pid() { node_exec cat /run/fake/telemt.pid; }

expect_no_restart() {
	local before="$1"
	[[ "$(telemt_pid)" == "$before" ]] || die "telemt PID changed during a restart-free apply"
	grep -q "no restart" <<<"$JOB_LOG" || die "apply did not report no restart: $JOB_LOG"
}

quota_reset_time() {
	telemt_api /v1/stats/users/quota | jq -er --arg n "$1" '.data.users[] | select(.username==$n) | .last_reset_epoch_secs'
}

cookie_value() {
	awk -F'\t' -v name="$1" '$6==name{v=$7} END{print v}' "$COOKIE_JAR" 2>/dev/null
}

# http METHOD PATH [JSON_BODY] -> body in $LAST_BODY, status code in $LAST_STATUS
http() {
	local method="$1" path="$2" body="${3:-}" tmp status
	tmp="$(mktemp)"
	local args=(-sS -o "$tmp" -w '%{http_code}' -b "$COOKIE_JAR" -c "$COOKIE_JAR" -X "$method" "$PANEL_URL$path")
	if [[ -n "$body" ]]; then
		args+=(-H "Content-Type: application/json" -d "$body")
	fi
	if [[ "$method" != "GET" ]]; then
		local csrf
		csrf="$(cookie_value tgwp_csrf)"
		[[ -n "$csrf" ]] && args+=(-H "X-CSRF-Token: $csrf")
	fi
	status="$(curl "${args[@]}")"
	LAST_STATUS="$status"
	LAST_BODY="$(cat "$tmp")"
	rm -f "$tmp"
}

expect_status() {
	local want="$1" got="$2" what="$3"
	[[ "$got" == "$want" ]] || die "$what: expected HTTP $want, got $got: $LAST_BODY"
}

login() {
	log "logging in as $ADMIN_USER"
	http POST /api/v1/auth/login "$(jq -n --arg u "$ADMIN_USER" --arg p "$ADMIN_PASS" '{username:$u,password:$p}')"
	expect_status 200 "$LAST_STATUS" "login"
}

phase_create_node() {
	login
	log "creating telemt node $NODE_HOSTNAME"
	http POST /api/v1/nodes "$(jq -n --arg h "$NODE_HOSTNAME" --arg e "admin@example.com" --argjson p "$CLASSIC_PORT" \
		'{name:"fakenode-telemt",hostname:$h,acme_email:$e,engine:"telemt",tls_domain:$h,classic_port:$p}')"
	expect_status 201 "$LAST_STATUS" "create node"
	local node_id engine install_cmd token
	node_id="$(jq -r '.node.id' <<<"$LAST_BODY")"
	engine="$(jq -r '.node.engine' <<<"$LAST_BODY")"
	install_cmd="$(jq -r '.install_command' <<<"$LAST_BODY")"
	token="$(sed -n 's#.*/install/\([^.]*\)\.sh.*#\1#p' <<<"$install_cmd")"
	[[ -n "$node_id" && "$node_id" != "null" ]] || die "create node: missing node id in response: $LAST_BODY"
	[[ "$engine" == "telemt" ]] || die "create node: engine is $engine, not telemt: $LAST_BODY"
	[[ -n "$token" ]] || die "create node: could not parse install token from: $install_cmd"

	{
		echo "NODE_ID=$node_id"
		echo "NODE_HOSTNAME=$NODE_HOSTNAME"
	} >"$STATE_FILE"
	log "node created: id=$node_id engine=telemt"
	echo "FAKENODE_INSTALL_TOKEN=$token"
	log "now run (keep the same -f flags you used to start panel):"
	log "  FAKENODE_INSTALL_TOKEN=$token docker compose -f docker-compose.yml -f docker-compose.override.example.yml --profile dev-telemt up -d --build $NODE_SERVICE"
	log "then re-run this script with --continue"
}

wait_node_online() {
	local id="$1" deadline=120 elapsed=0 status version
	log "waiting for the node to come online and report its telemt version (up to ${deadline}s)"
	while true; do
		http GET "/api/v1/nodes/$id"
		expect_status 200 "$LAST_STATUS" "get node"
		status="$(jq -r '.status' <<<"$LAST_BODY")"
		version="$(jq -r '.telemt_version' <<<"$LAST_BODY")"
		if [[ "$status" == "online" && -n "$version" && "$version" != "null" ]]; then
			local pinned
			pinned="$(sed -n 's/^TELEMT_VERSION=//p' "$SCRIPT_DIR/../.env.example")"
			[[ "$version" == "$pinned" ]] || die "node runs telemt $version, want pinned $pinned"
			log "node is online, telemt $version"
			return 0
		fi
		elapsed=$((elapsed + 3))
		[[ "$elapsed" -ge "$deadline" ]] && die "node did not come online with a telemt version within ${deadline}s (status=$status version=$version)"
		sleep 3
	done
}

# wait_dc_data waits for the node's health to carry telemt's view of Telegram's datacenters:
# the agent reads GET /v1/stats/upstreams from the real telemt in every heartbeat, so once the
# node is online the next heartbeat must say dc_data_available=true with a non-empty dcs list
# (a DC telemt has not measured yet is still listed, with known=false).
wait_dc_data() {
	local id="$1" deadline=90 elapsed=0 available dcs
	log "waiting for the node's health to report Telegram DC connectivity (up to ${deadline}s)"
	while true; do
		http GET "/api/v1/nodes/$id"
		expect_status 200 "$LAST_STATUS" "get node"
		available="$(jq -r '.health.dc_data_available // false' <<<"$LAST_BODY")"
		dcs="$(jq -r '.health.dcs | length' <<<"$LAST_BODY")"
		if [[ "$available" == "true" && "$dcs" -gt 0 ]]; then
			log "health carries DC data: $(jq -c '.health | {dc_data_available, upstream_healthy, effective_latency_ms, connect_success_total, dcs}' <<<"$LAST_BODY")"
			return 0
		fi
		elapsed=$((elapsed + 3))
		[[ "$elapsed" -ge "$deadline" ]] && die "node health never reported DC data within ${deadline}s (dc_data_available=$available dcs=$dcs): $(jq -c '.health' <<<"$LAST_BODY")"
		sleep 3
	done
}

# apply_and_wait triggers an apply and returns once the newest job is terminal. The job log is
# left in $JOB_LOG so the caller can assert on what the agent actually did.
apply_and_wait() {
	local id="$1" deadline=120 elapsed=0 status previous job_id
	http GET "/api/v1/nodes/$id/jobs?limit=1"
	expect_status 200 "$LAST_STATUS" "list jobs before apply"
	previous="$(jq -r '.items[0].id // empty' <<<"$LAST_BODY")"
	http POST "/api/v1/nodes/$id/apply" ""
	expect_status 202 "$LAST_STATUS" "trigger apply"
	while true; do
		http GET "/api/v1/nodes/$id/jobs?limit=1"
		expect_status 200 "$LAST_STATUS" "list jobs"
		status="$(jq -r '.items[0].status // empty' <<<"$LAST_BODY")"
		job_id="$(jq -r '.items[0].id // empty' <<<"$LAST_BODY")"
		JOB_LOG="$(jq -r '.items[0].log // empty' <<<"$LAST_BODY")"
		# An old terminal job is not proof that this apply ran.
		if [[ -n "$job_id" && "$job_id" != "$previous" ]]; then
			case "$status" in
			ok)
				return 0
				;;
			failed | rolled_back)
				die "apply job $status:
$JOB_LOG"
				;;
			esac
		fi
		elapsed=$((elapsed + 3))
		[[ "$elapsed" -ge "$deadline" ]] && die "apply job did not finish within ${deadline}s (last status: $status)"
		sleep 3
	done
}

# Only used on the disposable bench. Keep the current config and quota database
# while booting the previous release, then return to the image's pinned binary.
check_engine_rollback() {
	local previous=3.5.14 sha=71c1454f79cf755edea0985500629daba553002f9863be754e8e38a418822773
	local pinned target version
	pinned="$(sed -n 's/^TELEMT_VERSION=//p' "$SCRIPT_DIR/../.env.example")"
	node_exec bash -eu -s -- "$previous" "$sha" <<-'SH'
			cd /usr/local/bin
			cp telemt telemt.pinned
			curl -fsSL --retry 3 "https://github.com/telemt/telemt/releases/download/$1/telemt-x86_64-linux-musl.tar.gz" -o /tmp/old.tgz
			echo "$2  /tmp/old.tgz" | sha256sum -c -
			tar -xOzf /tmp/old.tgz telemt >telemt.previous
			chmod 755 telemt.previous
	SH
	for target in previous pinned; do
		version="$previous"
		if [[ "$target" == pinned ]]; then version="$pinned"; fi
		node_exec mv "/usr/local/bin/telemt.$target" /usr/local/bin/telemt
		node_exec systemctl restart telemt
		for _ in $(seq 1 90); do
			if telemt_api /v1/health/ready | jq -e '.data.ready==true' >/dev/null 2>&1; then break; fi
			sleep 1
		done
		telemt_api /v1/health/ready | jq -e '.data.ready==true' >/dev/null || die "telemt $version failed to restart"
		telemt_api /v1/system/info | jq -e --arg v "$version" '.data.version | contains($v)' >/dev/null || die "expected telemt $version"
		[[ "$(quota_reset_time "$1")" == "$2" ]] || die "quota reset changed on telemt $version"
		log "telemt $version ready with the same quota period"
	done
}

phase_continue() {
	[[ -f "$STATE_FILE" ]] || die "no state file at $STATE_FILE; run this script once without --continue first"
	# shellcheck disable=SC1090
	. "$STATE_FILE"
	[[ -n "${NODE_ID:-}" ]] || die "state file $STATE_FILE has no NODE_ID"

	login
	wait_node_online "$NODE_ID"
	wait_dc_data "$NODE_ID"

	log "creating a personal key with telemt limits, bound to the node"
	http POST /api/v1/keys "$(jq -n --arg id "$NODE_ID" --argjson q "$QUOTA_BYTES" --argjson ips "$MAX_UNIQUE_IPS" \
		'{label:"e2e-telemt",type:"PERSONAL",carrier_mode:"https",node_ids:[$id],
		  telemt_limits:{data_quota_bytes:$q,data_quota_period:"week",max_unique_ips:$ips}}')"
	expect_status 201 "$LAST_STATUS" "create key"
	local key_id stored_quota
	key_id="$(jq -r '.id' <<<"$LAST_BODY")"
	stored_quota="$(jq -r '.telemt_limits.data_quota_bytes // 0' <<<"$LAST_BODY")"
	[[ -n "$key_id" && "$key_id" != "null" ]] || die "create key: missing id in response: $LAST_BODY"
	[[ "$stored_quota" == "$QUOTA_BYTES" ]] || die "create key: telemt_limits.data_quota_bytes is $stored_quota, want $QUOTA_BYTES: $LAST_BODY"
	log "key created: id=$key_id"

	log "applying the key to the node"
	local pid_before
	pid_before="$(telemt_pid)"
	apply_and_wait "$NODE_ID"
	# The whole point of the telemt engine: users and profiles are pushed over the control
	# API, so a key reaching the node must never have cost a relay restart.
	expect_no_restart "$pid_before"
	log "apply ok, restart-free"

	log "checking the key is active"
	http GET "/api/v1/keys/$key_id"
	expect_status 200 "$LAST_STATUS" "get key"
	local key_status
	key_status="$(jq -r '.status' <<<"$LAST_BODY")"
	[[ "$key_status" == "active" ]] || die "expected key status active, got $key_status: $LAST_BODY"

	log "checking the key offers both link kinds"
	http GET "/api/v1/keys/$key_id/links"
	expect_status 200 "$LAST_STATUS" "key links"
	local kinds web_tme tls_tme tls_secret
	kinds="$(jq -r '[.items[0].links[].kind] | sort | join(",")' <<<"$LAST_BODY")"
	[[ "$kinds" == "tls,web" ]] || die "expected both web and tls link kinds on a telemt node, got: $kinds (body: $LAST_BODY)"
	web_tme="$(jq -r '.items[0].links[] | select(.kind=="web") | .tme' <<<"$LAST_BODY")"
	tls_tme="$(jq -r '.items[0].links[] | select(.kind=="tls") | .tme' <<<"$LAST_BODY")"
	case "$web_tme" in
	"https://t.me/webproxy?server=$NODE_HOSTNAME&secret="*) ;;
	*) die "unexpected web t.me link: $web_tme (body: $LAST_BODY)" ;;
	esac
	case "$tls_tme" in
	"https://t.me/proxy?server=$NODE_HOSTNAME&port=$CLASSIC_PORT&secret="*) ;;
	*) die "unexpected tls t.me link: $tls_tme (body: $LAST_BODY)" ;;
	esac
	# Fake-TLS secrets are the "ee" flavour: ee + the 16-byte secret + hex(SNI).
	tls_secret="${tls_tme##*secret=}"
	case "$tls_secret" in
	ee*) ;;
	*) die "tls link secret is not an ee secret: $tls_secret" ;;
	esac
	log "links ok (web + tls, tls secret is ee-prefixed)"

	local profile_name
	profile_name="k$(tr -d '-' <<<"$key_id" | cut -c1-12)"

	log "checking telemt itself knows the user (control API on the node)"
	local users
	users="$(telemt_api /v1/users)"
	jq -e --arg n "$profile_name" '[.data[]?.username] | index($n)' >/dev/null 2>&1 <<<"$users" ||
		die "telemt /v1/users does not list $profile_name: $users"
	local node_quota node_ips
	node_quota="$(jq -r --arg n "$profile_name" '.data[] | select(.username==$n) | .data_quota_bytes // 0' <<<"$users")"
	node_ips="$(jq -r --arg n "$profile_name" '.data[] | select(.username==$n) | .max_unique_ips // 0' <<<"$users")"
	[[ "$node_quota" == "$QUOTA_BYTES" ]] || die "telemt reports data_quota_bytes=$node_quota for $profile_name, want $QUOTA_BYTES: $users"
	[[ "$node_ips" == "$MAX_UNIQUE_IPS" ]] || die "telemt reports max_unique_ips=$node_ips for $profile_name, want $MAX_UNIQUE_IPS: $users"
	log "telemt has $profile_name with data_quota_bytes=$node_quota max_unique_ips=$node_ips"

	log "updating the quota without restarting telemt"
	http PATCH "/api/v1/keys/$key_id" "$(jq -n --argjson q "$((QUOTA_BYTES * 2))" --argjson ips "$MAX_UNIQUE_IPS" \
		'{telemt_limits:{data_quota_bytes:$q,data_quota_period:"week",max_unique_ips:$ips}}')"
	expect_status 200 "$LAST_STATUS" "update quota"
	apply_and_wait "$NODE_ID"
	expect_no_restart "$pid_before"
	users="$(telemt_api /v1/users)"
	jq -e --arg n "$profile_name" --argjson q "$((QUOTA_BYTES * 2))" \
		'.data[] | select(.username==$n) | .data_quota_bytes==$q' >/dev/null <<<"$users" || die "quota update did not reach telemt"

	# Simulate a week boundary by backdating only the disposable agent's remembered
	# quota period. The next real apply must call telemt's reset API exactly once.
	log "simulating a new quota period and checking reset idempotency"
	local state reset_before reset_after
	reset_before="$(quota_reset_time "$profile_name")"
	state="$(node_exec cat /var/lib/tgwp-agent/telemt-users.json)"
	jq -e --arg n "$profile_name" '.quota_resets[$n] > 0' >/dev/null <<<"$state" || die "agent did not checkpoint the initial quota period"
	jq --arg n "$profile_name" '.quota_resets[$n] -= 604800' <<<"$state" | \
		node_exec sh -c 'umask 077; cat > /var/lib/tgwp-agent/telemt-users.json.tmp; mv /var/lib/tgwp-agent/telemt-users.json.tmp /var/lib/tgwp-agent/telemt-users.json'
	sleep 1
	apply_and_wait "$NODE_ID"
	expect_no_restart "$pid_before"
	reset_after="$(quota_reset_time "$profile_name")"
	[[ "$reset_after" -gt "$reset_before" ]] || die "new period did not reset telemt quota"

	log "restarting the panel and waiting for a fresh agent heartbeat"
	http GET "/api/v1/nodes/$NODE_ID"
	local last_seen reconnected=0
	last_seen="$(jq -r '.last_seen_at' <<<"$LAST_BODY")"
	compose restart panel
	for _ in $(seq 1 60); do
		if curl -fsS "$PANEL_URL/healthz" >/dev/null 2>&1; then
			break
		fi
		sleep 2
	done
	login
	for _ in $(seq 1 60); do
		http GET "/api/v1/nodes/$NODE_ID"
		expect_status 200 "$LAST_STATUS" "get reconnected node"
		if jq -e --arg seen "$last_seen" '.online==true and .last_seen_at!=null and .last_seen_at!=$seen' >/dev/null <<<"$LAST_BODY"; then
			reconnected=1
			break
		fi
		sleep 2
	done
	[[ "$reconnected" == "1" ]] || die "agent did not reconnect with a fresh heartbeat after panel restart"
	apply_and_wait "$NODE_ID"
	expect_no_restart "$pid_before"
	[[ "$(quota_reset_time "$profile_name")" == "$reset_after" ]] || die "reconnect/reapply reset the same quota period twice"
	log "agent reconnected; quota period preserved on reapply"

	log "restarting telemt and checking persisted user/quota recovery"
	node_exec systemctl restart telemt
	local ready=0
	for _ in $(seq 1 90); do
		if telemt_api /v1/health/ready | jq -e '.data.ready==true' >/dev/null 2>&1; then
			ready=1
			break
		fi
		sleep 1
	done
	[[ "$ready" == "1" ]] || die "telemt did not become ready after restart"
	[[ "$(quota_reset_time "$profile_name")" == "$reset_after" ]] || die "telemt restart lost persisted quota reset timestamp"
	pid_before="$(telemt_pid)"
	apply_and_wait "$NODE_ID"
	expect_no_restart "$pid_before"
	[[ "$(quota_reset_time "$profile_name")" == "$reset_after" ]] || die "apply after telemt restart reset quota twice"

	log "checking the key's WEB profile reached telemt's vhost config"
	local cfg
	cfg="$(telemt_api /v1/config)"
	jq -e --arg n "$profile_name" '[.data.web.vhosts[]?.profiles[]?.user] | index($n)' >/dev/null 2>&1 <<<"$cfg" ||
		die "telemt vhost profiles do not include $profile_name: $(head -c 2000 <<<"$cfg")"
	log "vhost profile present"

	log "checking the key stats endpoint"
	http GET "/api/v1/keys/$key_id/stats"
	expect_status 200 "$LAST_STATUS" "key stats"
	jq -e 'has("nodes")' >/dev/null <<<"$LAST_BODY" || die "key stats has no nodes field: $LAST_BODY"
	log "key stats ok"

	log "checking released WEB options and confirmed path publication"
	http GET "/api/v1/nodes/$NODE_ID/web-policy"
	expect_status 200 "$LAST_STATUS" "get WEB policy"
	jq -e '.advanced_supported==true and .applied_base_path==""' >/dev/null <<<"$LAST_BODY" || die "advanced WEB options unavailable or initial path is not root"
	local web_policy
	web_policy="$(jq -c '.policy + {carrier_method:"put",conveyor:true,base_path:"relay/telegram",decoy_resolve:"never"}' <<<"$LAST_BODY")"
	http PUT "/api/v1/nodes/$NODE_ID/web-policy" "$web_policy"
	expect_status 200 "$LAST_STATUS" "save advanced WEB policy"
	apply_and_wait "$NODE_ID"
	cfg="$(telemt_api /v1/config)"
	jq -e --arg host "$NODE_HOSTNAME" '.data.web | .carrier_method=="put" and .conveyor==true and ([.vhosts[] | select(.host==$host) | .base_path] == ["relay/telegram"])' >/dev/null <<<"$cfg" || die "released WEB options did not reach Telemt"
	http GET "/api/v1/nodes/$NODE_ID/web-policy"
	expect_status 200 "$LAST_STATUS" "confirmed WEB policy"
	jq -e '.applied_base_path=="relay/telegram"' >/dev/null <<<"$LAST_BODY" || die "agent did not confirm the applied prefix"
	http GET "/api/v1/keys/$key_id/links"
	expect_status 200 "$LAST_STATUS" "prefixed WEB links"
	jq -e --arg server "$NODE_HOSTNAME%2Frelay%2Ftelegram" '.items[0].links[] | select(.kind=="web") | .tme | contains("server="+$server+"&secret=")' >/dev/null <<<"$LAST_BODY" || die "confirmed prefix missing from issued link"
	log "resetting WEB path to root and conveyor to explicit false"
	web_policy="$(jq -c '.base_path="" | .conveyor=false | .carrier_method="post" | .decoy_resolve="startup"' <<<"$web_policy")"
	http PUT "/api/v1/nodes/$NODE_ID/web-policy" "$web_policy"
	expect_status 200 "$LAST_STATUS" "save root WEB policy"
	log "assigning a private hostname origin with startup DNS resolution"
	http POST "/api/v1/nodes/$NODE_ID/site/upstream" '{"origin":"http://panel:8080"}'
	expect_status 200 "$LAST_STATUS" "assign hostname origin"
	apply_and_wait "$NODE_ID"
	cfg="$(telemt_api /v1/config)"
	jq -e --arg host "$NODE_HOSTNAME" '.data.web | .carrier_method=="post" and .conveyor==false and ([.vhosts[] | select(.host==$host) | .base_path] == [""])' >/dev/null <<<"$cfg" || die "explicit root/false options were lost"
	jq -e --arg host "$NODE_HOSTNAME" '.data.web.vhosts[] | select(.host==$host) | .decoy.mode=="http_upstream" and .decoy.upstream=="http://panel:8080" and .decoy.resolve=="startup"' >/dev/null <<<"$cfg" || die "private hostname origin did not reach Telemt"
	http GET "/api/v1/keys/$key_id/links"
	expect_status 200 "$LAST_STATUS" "root WEB links"
	jq -e --arg server "$NODE_HOSTNAME" '.items[0].links[] | select(.kind=="web") | .tme | startswith("https://t.me/webproxy?server="+$server+"&secret=")' >/dev/null <<<"$LAST_BODY" || die "root link compatibility changed"
	log "checking authoritative ME pool telemetry in a fresh heartbeat"
	local pool_reported=0
	for _ in $(seq 1 30); do
		http GET "/api/v1/nodes/$NODE_ID"
		expect_status 200 "$LAST_STATUS" "ME pool health"
		if jq -e '.health.reliability.me_pool | .at!=null and ((.enabled==true and .state.active_generation!=null) or (.enabled==false and .reason=="source_unavailable" and .state==null))' >/dev/null <<<"$LAST_BODY"; then
			pool_reported=1
			break
		fi
		sleep 2
	done
	[[ "$pool_reported" == "1" ]] || die "real engine ME pool snapshot absent from agent health"

	log "adding a backup Fake-TLS domain to the node"
	http PATCH "/api/v1/nodes/$NODE_ID" '{"tls_domains":["backup.example.org"]}'
	expect_status 200 "$LAST_STATUS" "set backup domain"
	apply_and_wait "$NODE_ID"
	grep -q "censorship.tls_domains" <<<"$JOB_LOG" || die "apply job log does not mention the backup domain:
$JOB_LOG"
	cfg="$(telemt_api /v1/config)"
	jq -e '.data.censorship.tls_domains | index("backup.example.org")' >/dev/null 2>&1 <<<"$cfg" ||
		die "telemt config has no backup domain after the apply: $(head -c 2000 <<<"$cfg")"
	http GET "/api/v1/keys/$key_id/links"
	expect_status 200 "$LAST_STATUS" "key links after the backup domain"
	local tls_domains
	tls_domains="$(jq -r '[.items[0].links[] | select(.kind=="tls") | .domain] | join(",")' <<<"$LAST_BODY")"
	[[ "$tls_domains" == "$NODE_HOSTNAME,backup.example.org" ]] || die "expected a Fake-TLS link per domain, got: $tls_domains (body: $LAST_BODY)"
	log "backup domain live: telemt restarted with it, the key has a Fake-TLS link per domain"

	if [[ "${CHECK_ENGINE_ROLLBACK:-0}" == 1 ]]; then
		check_engine_rollback "$profile_name" "$reset_after"
	fi

	log "revoking the key"
	pid_before="$(telemt_pid)"
	http POST "/api/v1/keys/$key_id/revoke" ""
	[[ "$LAST_STATUS" == "200" || "$LAST_STATUS" == "204" ]] || die "revoke key: expected HTTP 200/204, got $LAST_STATUS: $LAST_BODY"
	apply_and_wait "$NODE_ID"
	expect_no_restart "$pid_before"
	users="$(telemt_api /v1/users)"
	if jq -e --arg n "$profile_name" '[.data[]?.username] | index($n)' >/dev/null 2>&1 <<<"$users"; then
		die "telemt still lists $profile_name one apply after the key was revoked: $users"
	fi
	log "telemt dropped $profile_name after the revoke"

	rm -f "$STATE_FILE"
	echo "SMOKE OK"
}

if [[ "$CONTINUE" -eq 1 ]]; then
	phase_continue
else
	phase_create_node
fi
