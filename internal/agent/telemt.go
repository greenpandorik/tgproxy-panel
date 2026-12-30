package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"tgwebproxy/internal/domain"
	"tgwebproxy/internal/nodedriver"
	"tgwebproxy/internal/sitekit"
	"tgwebproxy/internal/telemt"
	agentv1 "tgwebproxy/proto/agent/v1"
)

// telemtSecretMode is the only secret representation the panel issues for WEB profiles.
const telemtSecretMode = "plain"

type telemtDesired struct {
	name      string
	secret    string
	policy    telemtPolicy
	webLimits domain.WebProfileLimits
	// quotaReset is the start of the user's current quota period, zero when it never resets.
	quotaReset int64
}

// telemtPolicy is the per-user state the panel owns, in telemt's own units.
type telemtPolicy struct {
	DataQuotaBytes   uint64 `json:"data_quota_bytes"`
	RateLimitUpBps   uint64 `json:"rate_limit_up_bps"`
	RateLimitDownBps uint64 `json:"rate_limit_down_bps"`
	MaxUniqueIPs     uint64 `json:"max_unique_ips"`
	MaxTCPConns      uint64 `json:"max_tcp_conns"`
	Expiration       string `json:"expiration_rfc3339"`
	Enabled          bool   `json:"enabled"`
	AdTag            string `json:"ad_tag"`
}

func telemtPolicyFrom(p *agentv1.Profile) telemtPolicy {
	out := telemtPolicy{
		DataQuotaBytes: p.GetDataQuotaBytes(), RateLimitUpBps: p.GetRateLimitUpBps(),
		RateLimitDownBps: p.GetRateLimitDownBps(), MaxUniqueIPs: uint64(p.GetMaxUniqueIps()),
		MaxTCPConns: uint64(p.GetMaxTcpConns()), Enabled: p.GetEnabled(),
	}
	if v := p.GetExpiresAtUnix(); v != 0 {
		out.Expiration = time.Unix(v, 0).UTC().Format(time.RFC3339)
	}
	return out
}

func (p telemtPolicy) fingerprint() string {
	raw, err := json.Marshal(p)
	if err != nil { // a struct of scalars cannot fail to marshal
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (p telemtPolicy) createRequest(name, secret string) telemt.CreateUserRequest {
	req := telemt.CreateUserRequest{Username: name, Secret: secret, Enabled: &p.Enabled}
	if p.AdTag != "" {
		tag := p.AdTag
		req.UserAdTag = &tag
	}
	if p.DataQuotaBytes > 0 {
		req.DataQuotaBytes = &p.DataQuotaBytes
	}
	if p.RateLimitUpBps > 0 {
		req.RateLimitUpBps = &p.RateLimitUpBps
	}
	if p.RateLimitDownBps > 0 {
		req.RateLimitDownBps = &p.RateLimitDownBps
	}
	if p.MaxUniqueIPs > 0 {
		req.MaxUniqueIPs = &p.MaxUniqueIPs
	}
	if p.MaxTCPConns > 0 {
		req.MaxTCPConns = &p.MaxTCPConns
	}
	if p.Expiration != "" {
		req.ExpirationRFC3339 = &p.Expiration
	}
	return req
}

func (p telemtPolicy) patchRequest(secret *string) telemt.PatchUserRequest {
	req := telemt.PatchUserRequest{Secret: secret, Enabled: &p.Enabled}
	set := func(dst **uint64, v *uint64, field string) {
		if *v > 0 {
			*dst = v
			return
		}
		req.Clear = append(req.Clear, field)
	}
	set(&req.DataQuotaBytes, &p.DataQuotaBytes, "data_quota_bytes")
	set(&req.RateLimitUpBps, &p.RateLimitUpBps, "rate_limit_up_bps")
	set(&req.RateLimitDownBps, &p.RateLimitDownBps, "rate_limit_down_bps")
	set(&req.MaxUniqueIPs, &p.MaxUniqueIPs, "max_unique_ips")
	set(&req.MaxTCPConns, &p.MaxTCPConns, "max_tcp_conns")
	if p.Expiration != "" {
		req.ExpirationRFC3339 = &p.Expiration
	} else {
		req.Clear = append(req.Clear, "expiration_rfc3339")
	}
	if p.AdTag != "" {
		tag := p.AdTag
		req.UserAdTag = &tag
	} else {
		req.Clear = append(req.Clear, "user_ad_tag")
	}
	return req
}

// matches reports whether telemt already holds exactly this policy.
func (p telemtPolicy) matches(u telemt.User) bool {
	if u.DataQuotaBytes != p.DataQuotaBytes || u.RateLimitUpBps != p.RateLimitUpBps ||
		u.RateLimitDownBps != p.RateLimitDownBps || u.MaxUniqueIPs != p.MaxUniqueIPs ||
		u.MaxTCPConns != p.MaxTCPConns || u.Enabled != p.Enabled || u.UserAdTag != p.AdTag {
		return false
	}
	if (u.ExpirationRFC3339 == "") != (p.Expiration == "") {
		return false
	}
	if p.Expiration == "" {
		return true
	}
	have, err1 := time.Parse(time.RFC3339, u.ExpirationRFC3339)
	want, err2 := time.Parse(time.RFC3339, p.Expiration)
	return err1 == nil && err2 == nil && have.Equal(want)
}

// telemtDesiredFrom validates the desired state before a single API call is made.
func telemtDesiredFrom(req *agentv1.ApplyRequest) ([]telemtDesired, error) {
	if len(req.Profiles) == 0 {
		return nil, errors.New("at least one profile is required")
	}
	if req.AdTag != "" && !hexRe.MatchString(req.AdTag) {
		return nil, fmt.Errorf("ad tag must be 32 lowercase hex characters")
	}
	seen := map[string]bool{}
	out := make([]telemtDesired, 0, len(req.Profiles))
	for _, p := range req.Profiles {
		if !userRe.MatchString(p.Name) {
			return nil, fmt.Errorf("invalid profile name %q", p.Name)
		}
		if !hexRe.MatchString(p.Secret) {
			return nil, fmt.Errorf("profile %q: secret must be 32 lowercase hex characters", p.Name)
		}
		if seen[p.Name] {
			return nil, fmt.Errorf("duplicate profile %q", p.Name)
		}
		seen[p.Name] = true
		policy := telemtPolicyFrom(p)
		policy.AdTag = req.AdTag
		webLimits := domain.WebProfileLimits{}
		if limits := p.GetLimits(); limits != nil {
			webLimits = domain.WebProfileLimits{
				MaxSessions: int(limits.GetMaxSessions()), MaxStreams: int(limits.GetMaxStreams()),
				MaxStreamsPerSession: int(limits.GetMaxStreamsPerSession()),
			}
		}
		var quotaReset int64
		if policy.DataQuotaBytes > 0 {
			quotaReset = p.GetQuotaResetUnix()
		}
		out = append(out, telemtDesired{name: p.Name, secret: p.Secret, policy: policy, webLimits: webLimits, quotaReset: quotaReset})
	}
	return out, nil
}

// telemtState remembers what each user was last given.
type telemtState struct {
	SecretHashes map[string]string `json:"secret_hashes"`
	LimitHashes  map[string]string `json:"limit_hashes"`
	// QuotaResets holds the quota period each user was last reset into. A period the agent has
	// not seen before for a user is recorded without a reset: only a period that moves forward
	// zeroes the counter, so a restart or a reapply never hands out a second quota.
	QuotaResets map[string]int64 `json:"quota_resets,omitempty"`
}

func secretFingerprint(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

func telemtStatePath(stateDir string) string {
	return filepath.Join(stateDir, "telemt-users.json")
}

// readTelemtState returns the last recorded fingerprints, with every map always non-nil.
func readTelemtState(stateDir string) telemtState {
	out := telemtState{SecretHashes: map[string]string{}, LimitHashes: map[string]string{}, QuotaResets: map[string]int64{}}
	raw, err := os.ReadFile(telemtStatePath(stateDir))
	if err != nil {
		return out
	}
	var s telemtState
	if err := json.Unmarshal(raw, &s); err != nil {
		return out
	}
	if s.SecretHashes != nil {
		out.SecretHashes = s.SecretHashes
	}
	if s.LimitHashes != nil {
		out.LimitHashes = s.LimitHashes
	}
	if s.QuotaResets != nil {
		out.QuotaResets = s.QuotaResets
	}
	return out
}

func writeTelemtState(stateDir string, st telemtState) error {
	raw, err := json.Marshal(st)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return err
	}
	return writeAtomic(telemtStatePath(stateDir), append(raw, '\n'), 0o600)
}

// telemtVhosts extracts web.vhosts from a GET /v1/config body.
func telemtVhosts(cfg map[string]any) ([]any, error) {
	web, _ := cfg["web"].(map[string]any)
	if web == nil {
		return nil, errors.New("telemt config has no [web] section; run init-node --engine telemt")
	}
	vhosts, _ := web["vhosts"].([]any)
	if len(vhosts) == 0 {
		return nil, errors.New("telemt config has no [[web.vhosts]] entry")
	}
	if _, ok := vhosts[0].(map[string]any); !ok {
		return nil, errors.New("telemt config web.vhosts[0] is not a table")
	}
	return vhosts, nil
}

func copyVhosts(vhosts []any) ([]any, error) {
	raw, err := json.Marshal(vhosts)
	if err != nil {
		return nil, err
	}
	var out []any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, errors.New("telemt config web.vhosts is empty")
	}
	if _, ok := out[0].(map[string]any); !ok {
		return nil, errors.New("telemt config web.vhosts[0] is not a table")
	}
	return out, nil
}

// telemtRollback tracks what an apply changed so a failure can undo as much as possible.
type telemtRollback struct {
	created           []string // users this apply created
	prevVhosts        []any    // web.vhosts as they were before the profile patch (nil = not patched)
	siteBackup        string   // directory holding the previous decoy site ("" = site untouched)
	prevListeners     map[string]any
	publicAddrChanged bool
	prevMiddleProxy   *bool // nil = untouched
	prevWebPolicy     map[string]any
	irreversible      []string            // mutations telemt cannot undo from the information we hold
	config            *telemtConfigBackup // telemt.toml before the capacity step (nil = untouched)
}

// telemtFakeTLSListener returns the index of the Fake-TLS listener inside `server.listeners`.
func telemtFakeTLSListener(listeners []any) int {
	for i, l := range listeners {
		m, _ := l.(map[string]any)
		if m == nil {
			continue
		}
		if t, _ := m["transport"].(string); t == "" || t == "mtproxy" {
			return i
		}
	}
	return -1
}

// jsonNumber reads a number out of a decoded JSON object.
func jsonNumber(v any) (uint32, bool) {
	switch n := v.(type) {
	case float64:
		if n < 0 || n > 65535 {
			return 0, false
		}
		return uint32(n), true
	case json.Number:
		i, err := n.Int64()
		if err != nil || i < 0 || i > 65535 {
			return 0, false
		}
		return uint32(i), true
	}
	return 0, false
}

// cloneJSON copies a decoded JSON value so a patch we build cannot alias the snapshot kept for rollback.
func cloneJSON[T any](v T) (T, error) {
	var out T
	raw, err := json.Marshal(v)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, err
	}
	return out, nil
}

func (h *Handler) reconcileTelemtListeners(ctx context.Context, lg *applyLog, req *agentv1.ApplyRequest, rb *telemtRollback) (bool, error) {
	wantDomain, wantPort := req.GetTlsDomain(), req.GetClassicPort()
	if wantDomain == "" && wantPort == 0 {
		return false, nil
	}
	if wantDomain != "" && !validHostname(wantDomain) {
		return false, fmt.Errorf("invalid tls domain %q", wantDomain)
	}
	wantExtra, err := extraTLSDomains(wantDomain, req.GetTlsDomains())
	if err != nil {
		return false, err
	}
	if wantPort != 0 {
		if wantPort > 65535 {
			return false, fmt.Errorf("classic port %d out of range", wantPort)
		}
		if wantPort == telemtWebListenPort {
			return false, fmt.Errorf("classic port %d collides with the WEB listener", wantPort)
		}
	}

	cfg, _, err := h.tm.GetConfig(ctx)
	if err != nil {
		return false, err
	}
	censorship, _ := cfg["censorship"].(map[string]any)
	curDomain, _ := censorship["tls_domain"].(string)
	curExtra := stringList(censorship["tls_domains"])
	server, _ := cfg["server"].(map[string]any)
	listeners, _ := server["listeners"].([]any)
	idx := telemtFakeTLSListener(listeners)
	var curPort uint32
	if idx >= 0 {
		lm, _ := listeners[idx].(map[string]any)
		curPort, _ = jsonNumber(lm["port"])
	}

	domainChanged := wantDomain != "" && wantDomain != curDomain
	extraChanged := wantDomain != "" && !slices.Equal(wantExtra, curExtra)
	portChanged := wantPort != 0 && wantPort != curPort
	if !domainChanged && !extraChanged && !portChanged {
		return false, nil
	}
	if portChanged && idx < 0 {
		return false, errors.New("telemt config has no Fake-TLS listener to move")
	}

	undo := map[string]any{}
	undoCensorship, patchCensorship := map[string]any{}, map[string]any{}
	if domainChanged {
		undoCensorship["tls_domain"], patchCensorship["tls_domain"] = curDomain, wantDomain
	}
	if extraChanged {
		undoCensorship["tls_domains"], patchCensorship["tls_domains"] = curExtra, wantExtra
	}
	if len(undoCensorship) > 0 {
		undo["censorship"] = undoCensorship
	}
	general, _ := cfg["general"].(map[string]any)
	links, _ := general["links"].(map[string]any)
	_, haveLinkPort := links["public_port"]
	if portChanged {
		prev, err := cloneJSON(listeners)
		if err != nil {
			return false, err
		}
		undo["server"] = map[string]any{"listeners": prev}
		if haveLinkPort {
			undo["general"] = map[string]any{"links": map[string]any{"public_port": links["public_port"]}}
		}
	}
	rb.prevListeners = undo

	if len(patchCensorship) > 0 {
		if _, err := h.tm.PatchConfig(ctx, map[string]any{"censorship": patchCensorship}, false); err != nil {
			return true, fmt.Errorf("patch censorship: %w", err)
		}
		if domainChanged {
			lg.f("censorship.tls_domain %s -> %s", curDomain, wantDomain)
		}
		if extraChanged {
			lg.f("censorship.tls_domains [%s] -> [%s]", strings.Join(curExtra, ", "), strings.Join(wantExtra, ", "))
		}
	}
	if portChanged {
		next, err := cloneJSON(listeners)
		if err != nil {
			return true, err
		}
		lm, _ := next[idx].(map[string]any)
		lm["port"] = wantPort
		if _, err := h.tm.PatchConfig(ctx, map[string]any{"server": map[string]any{"listeners": next}}, false); err != nil {
			return true, fmt.Errorf("patch server.listeners: %w", err)
		}
		lg.f("fake-tls listener port %d -> %d", curPort, wantPort)
		if haveLinkPort {
			if _, err := h.tm.PatchConfig(ctx, map[string]any{"general": map[string]any{"links": map[string]any{"public_port": wantPort}}}, false); err != nil {
				return true, fmt.Errorf("patch general.links.public_port: %w", err)
			}
			lg.f("general.links.public_port -> %d", wantPort)
		}
	}
	return true, nil
}

// extraTLSDomains normalises the panel's extra Fake-TLS domains: lower-case, valid, without the primary and without repeats.
func extraTLSDomains(primary string, domains []string) ([]string, error) {
	out := make([]string, 0, len(domains))
	for _, d := range domains {
		d = strings.ToLower(strings.TrimSpace(d))
		if d == "" || d == primary || slices.Contains(out, d) {
			continue
		}
		if !validHostname(d) {
			return nil, fmt.Errorf("invalid tls domain %q", d)
		}
		out = append(out, d)
	}
	return out, nil
}

// stringList reads a JSON array of strings from a decoded config value; anything else is an empty list.
func stringList(v any) []string {
	items, _ := v.([]any)
	out := make([]string, 0, len(items))
	for _, item := range items {
		if s, ok := item.(string); ok {
			out = append(out, strings.ToLower(s))
		}
	}
	return out
}

// telemtPublicAddr is the WEB vhost's public socket address for a panel-supplied IP; IPv6 needs brackets.
func telemtPublicAddr(ip string) (string, bool) {
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return "", false
	}
	if parsed.To4() == nil {
		return "[" + ip + "]:443", true
	}
	return ip + ":443", true
}

func (h *Handler) reconcileTelemtPublicAddr(ctx context.Context, lg *applyLog, req *agentv1.ApplyRequest, rb *telemtRollback) (bool, error) {
	wantIP := req.GetPublicIp()
	if wantIP == "" {
		return false, nil
	}
	want, ok := telemtPublicAddr(wantIP)
	if !ok {
		return false, fmt.Errorf("invalid public ip %q", wantIP)
	}
	cfg, _, err := h.tm.GetConfig(ctx)
	if err != nil {
		return false, err
	}
	web, _ := cfg["web"].(map[string]any)
	vhosts, _ := web["vhosts"].([]any)
	if len(vhosts) == 0 {
		return false, errors.New("telemt config has no web vhost")
	}
	idx, err := webVhostIndex(web, req.ManagedWebHost)
	if err != nil {
		return false, err
	}
	vhost, _ := vhosts[idx].(map[string]any)
	cur, _ := vhost["public_addr"].(string)
	if cur == want {
		return false, nil
	}
	prev, err := copyVhosts(vhosts)
	if err != nil {
		return false, err
	}
	next, err := copyVhosts(vhosts)
	if err != nil {
		return false, err
	}
	target, _ := next[idx].(map[string]any)
	target["public_addr"] = want
	if rb.prevVhosts == nil {
		rb.prevVhosts = prev
	}
	rb.publicAddrChanged = true
	if _, err := h.tm.PatchConfig(ctx, map[string]any{"web": map[string]any{"vhosts": next}}, false); err != nil {
		return true, fmt.Errorf("patch web.vhosts.public_addr: %w", err)
	}
	lg.f("web.vhosts.public_addr %s -> %s", cur, want)
	return true, nil
}

func (h *Handler) reconcileTelemtMiddleProxy(ctx context.Context, lg *applyLog, req *agentv1.ApplyRequest, rb *telemtRollback) (changed, restart bool, err error) {
	want := req.GetAdTag() != ""
	h.recoveryMu.Lock()
	routePolicy := h.recoveryPolicy
	h.recoveryMu.Unlock()
	if want && (routePolicy.Egress == "socks5" || routePolicy.AutomaticFailover) {
		return false, false, errors.New("sponsor tag conflicts with managed SOCKS/WARP egress")
	}
	cfg, _, err := h.tm.GetConfig(ctx)
	if err != nil {
		return false, false, err
	}
	general, _ := cfg["general"].(map[string]any)
	cur, _ := general["use_middle_proxy"].(bool)
	if cur == want {
		return false, false, nil
	}
	out, err := h.tm.PatchConfig(ctx, map[string]any{"general": map[string]any{"use_middle_proxy": want}}, true)
	if err != nil {
		return false, false, err
	}
	prev := cur
	rb.prevMiddleProxy = &prev
	lg.f("general.use_middle_proxy %v -> %v", cur, want)
	if len(out.DeferredProcessFields) > 0 {
		lg.f("telemt deferred %s until a process restart", strings.Join(out.DeferredProcessFields, ", "))
	}
	return true, out.RestartRequired || out.ProcessRestartRequired, nil
}

// restartTelemt restarts the unit and waits for the control API to report ready again.
func (h *Handler) restartTelemt(ctx context.Context) error {
	if out, err := h.exec.Run(ctx, "systemctl", "restart", "telemt"); err != nil {
		return fmt.Errorf("restart telemt: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return h.waitTelemtReady(ctx)
}

func (h *Handler) applyTelemt(ctx context.Context, req *agentv1.ApplyRequest) *agentv1.ApplyResult {
	lg := &applyLog{}
	res := &agentv1.ApplyResult{}
	fail := func(err error) *agentv1.ApplyResult {
		lg.f("error: %v", err)
		res.Ok, res.Log = false, lg.b.String()
		return res
	}
	if h.tm == nil {
		return fail(errors.New("telemt engine is not configured"))
	}
	if p := webPolicyFromProto(req.GetWebPolicy()); p != nil {
		if err := p.Validate(); err != nil {
			return fail(err)
		}
		if err := h.checkWebAdvanced(ctx, *p); err != nil {
			return fail(err)
		}
	}

	if req.ManagedWebHost != "" {
		cfg, _, err := h.tm.GetConfig(ctx)
		if err != nil {
			return fail(err)
		}
		if _, err := managedVhost(cfg, req.ManagedWebHost); err != nil {
			return fail(err)
		}
	}
	var desired []telemtDesired
	if req.ApplyProfiles {
		var err error
		if desired, err = telemtDesiredFrom(req); err != nil {
			return fail(err)
		}
	}
	if len(req.MtproxySecrets) > 0 {
		lg.f("note: telemt serves Fake-TLS from the same users; mtproxy secrets ignored")
	}

	sitePlan, err := h.telemtSitePlan(ctx, req)
	if err != nil {
		return fail(err)
	}
	if sitePlan.upstream != "" {
		if err := h.probeLiteralHTTPOrigin(ctx, sitePlan.upstream); err != nil {
			return fail(fmt.Errorf("HTTP website origin %s is not ready: %w; nothing was changed", sitePlan.upstream, err))
		}
		if httpOriginHostname(sitePlan.upstream) {
			lg.f("hostname origin will be resolved and validated by Telemt")
		} else {
			lg.f("HTTP website origin reachable: %s", sitePlan.upstream)
		}
	}

	rb := &telemtRollback{}
	rollback := func(cause error) *agentv1.ApplyResult {
		// Detached from the caller: the apply's context is the gRPC stream's, and the stream
		// dropping is one of the reasons an apply fails. Undoing a half-applied node must not
		// depend on the panel still being there to watch.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), rollbackTimeout)
		defer cancel()
		lg.f("error: %v", cause)
		lg.f("rolling back")
		if err := h.forgetWebPrefix(req.ManagedWebHost); err != nil {
			lg.f("forget loaded WEB prefix: %v", err)
		}
		finish := func(restored bool) *agentv1.ApplyResult {
			res.Ok, res.RolledBack = false, restored
			res.DeferredFields, res.RestartRequired = nil, false
			if !restored {
				lg.f("rollback incomplete; the panel must re-apply the desired state")
			}
			res.Log = lg.b.String()
			return res
		}
		restored := true
		step := func(desc string, err error) {
			if err != nil {
				lg.f("rollback step failed: %s: %v", desc, err)
				restored = false
			}
		}
		if rb.config != nil {
			step("restore telemt config", writeAtomicKeepOwner(h.cfg.TelemtConfigPath, rb.config.data, rb.config.mode))
			if rb.siteBackup != "" {
				step("restore decoy site", h.swapSiteDir(rb.siteBackup))
			}
			if restored {
				step("restart telemt with the previous config", h.restartTelemt(ctx))
			}
			return finish(restored)
		}
		if len(rb.irreversible) > 0 {
			restored = false
			lg.f("cannot be undone: %s", strings.Join(rb.irreversible, "; "))
		}
		reloadAfterRestore := false
		if rb.prevVhosts != nil {
			patch := map[string]any{"web": map[string]any{"vhosts": rb.prevVhosts}}
			if _, err := h.tm.PatchConfig(ctx, patch, false); err != nil {
				step("restore web profiles", err)
			} else {
				reloadAfterRestore = true
			}
		}
		if rb.prevMiddleProxy != nil {
			patch := map[string]any{"general": map[string]any{"use_middle_proxy": *rb.prevMiddleProxy}}
			if _, err := h.tm.PatchConfig(ctx, patch, true); err != nil {
				step("restore general.use_middle_proxy", err)
			}
		}
		if rb.prevWebPolicy != nil {
			if _, err := h.tm.PatchConfig(ctx, map[string]any{"web": rb.prevWebPolicy}, false); err != nil {
				step("restore web policy", err)
			} else {
				reloadAfterRestore = true
			}
		}
		for _, name := range rb.created {
			// telemt answers 409 last_user_forbidden when a delete would empty [access.users].
			step("delete user "+name, h.tm.DeleteUser(ctx, name))
		}
		if rb.siteBackup != "" {
			step("restore decoy site", h.swapSiteDir(rb.siteBackup))
			if _, err := h.tm.Reload(ctx, telemt.ReloadRequest{}); err != nil {
				step("reload after site restore", err)
			} else {
				reloadAfterRestore = false
			}
		}
		restart := rb.publicAddrChanged
		if rb.prevListeners != nil {
			if _, err := h.tm.PatchConfig(ctx, rb.prevListeners, false); err != nil {
				step("restore listeners", err)
			} else {
				restart = true
			}
		}
		if restart {
			step("restart telemt after listener restore", h.restartTelemt(ctx))
		} else if reloadAfterRestore {
			_, err := h.tm.Reload(ctx, telemt.ReloadRequest{})
			step("reload restored WEB configuration", err)
		}
		return finish(restored)
	}

	capacityChanged, err := h.reconcileTelemtCapacity(ctx, lg, req, rb)
	if err != nil {
		return rollback(err)
	}
	changed := false
	reloadNeeded := false
	if req.ApplyProfiles {
		n, reload, err := h.reconcileTelemtUsers(ctx, lg, desired, req.ManagedWebHost, rb)
		if err != nil {
			return rollback(err)
		}
		changed = changed || n
		reloadNeeded = reloadNeeded || reload
	}

	staticSiteChanged := sitePlan.supplied && sitePlan.upstream == "" && !h.siteEquals(sitePlan.files)
	if staticSiteChanged {
		backup := filepath.Join(h.cfg.StateDir, "backup", time.Now().UTC().Format("20060102T150405Z")+"-"+randSuffix())
		if err := os.MkdirAll(backup, 0o700); err != nil {
			return rollback(err)
		}
		if err := copyDir(h.siteDir(), filepath.Join(backup, "site")); err != nil {
			return rollback(fmt.Errorf("backup: %w", err))
		}
		if err := h.writeSiteDir(sitePlan.files); err != nil {
			return rollback(err)
		}
		rb.siteBackup = filepath.Join(backup, "site")
		lg.f("decoy site deployed (%d files)", len(sitePlan.files))
		changed, reloadNeeded = true, true
	}
	decoyChanged, err := h.reconcileTelemtDecoy(ctx, lg, sitePlan, rb)
	if err != nil {
		return rollback(err)
	}
	changed = changed || decoyChanged
	reloadNeeded = reloadNeeded || decoyChanged

	listenersChanged, err := h.reconcileTelemtListeners(ctx, lg, req, rb)
	if err != nil {
		return rollback(err)
	}
	addrChanged, err := h.reconcileTelemtPublicAddr(ctx, lg, req, rb)
	if err != nil {
		return rollback(err)
	}
	mpChanged, mpRestart, err := h.reconcileTelemtMiddleProxy(ctx, lg, req, rb)
	if err != nil {
		return rollback(err)
	}
	webChanged, webReload, deferred, err := h.reconcileTelemtWebPolicy(ctx, lg, req, rb)
	if err != nil {
		return rollback(err)
	}
	res.DeferredFields, res.RestartRequired = deferred, len(deferred) > 0
	reloadNeeded = reloadNeeded || webReload
	restartNeeded := listenersChanged || addrChanged || mpRestart || capacityChanged
	changed = changed || restartNeeded || mpChanged || webChanged

	runtimeRevision := ""
	prefixReload := false
	if req.ManagedWebHost != "" || (req.WebPolicy != nil && req.WebPolicy.BasePath != nil) {
		loaded, err := h.webPrefixLoaded(ctx, req.ManagedWebHost)
		if err != nil {
			return rollback(err)
		}
		prefixReload = !loaded
	}
	if !changed {
		if prefixReload {
			runtimeRevision, err = h.telemtReload(ctx, lg)
			if err != nil {
				return rollback(err)
			}
			if err := h.waitTelemtReady(ctx); err != nil {
				return rollback(err)
			}
		}
		if sitePlan.supplied {
			if err := h.verifyDesiredDecoy(ctx, sitePlan); err != nil {
				return rollback(err)
			}
			lg.f("decoy verified through its origin and public HTTPS")
		}
		lg.f("nothing changed (no restart)")
		path, err := h.verifiedWebBasePath(ctx, req, runtimeRevision)
		if err != nil {
			return rollback(err)
		}
		res.AppliedWebBasePath = path
		res.Ok, res.Log = true, lg.b.String()
		return res
	}

	if restartNeeded {
		lg.f("restarting telemt: listeners, the vhost address and node limits are process-owned")
		if err := h.restartTelemt(ctx); err != nil {
			return rollback(err)
		}
		res.RestartedRelay = true
		lg.f("telemt restarted and ready")
		if prefixReload {
			runtimeRevision, err = h.telemtReload(ctx, lg)
			if err != nil {
				return rollback(err)
			}
		}
	} else {
		if reloadNeeded || prefixReload {
			runtimeRevision, err = h.telemtReload(ctx, lg)
			if err != nil {
				return rollback(err)
			}
		}
		if err := h.waitTelemtReady(ctx); err != nil {
			return rollback(err)
		}
		lg.f("telemt ready (no restart)")
	}
	if sitePlan.supplied {
		if err := h.verifyDesiredDecoy(ctx, sitePlan); err != nil {
			return rollback(err)
		}
		lg.f("decoy verified through its origin and public HTTPS")
	}
	if n, err := h.pruneBackups(keptBackups); err != nil {
		lg.f("backup prune failed: %v", err)
	} else if n > 0 {
		lg.f("pruned %d old backup(s), keeping the newest %d", n, keptBackups)
	}
	path, err := h.verifiedWebBasePath(ctx, req, runtimeRevision)
	if err != nil {
		return rollback(err)
	}
	res.AppliedWebBasePath = path
	res.Ok, res.Log = true, lg.b.String()
	return res
}

type telemtDecoyPlan struct {
	files    map[string][]byte
	upstream string
	resolve  *string
	host     string
	supplied bool
}

// telemtSitePlan validates the internal bundle used for either a static or HTTP-upstream decoy.
func (h *Handler) telemtSitePlan(ctx context.Context, req *agentv1.ApplyRequest) (telemtDecoyPlan, error) {
	if req.Site == nil {
		return telemtDecoyPlan{}, nil
	}
	site := map[string][]byte{}
	for _, f := range req.Site.Files {
		if f.Path == sitekit.UpstreamMarkerPath {
			site[f.Path] = f.Content
			continue
		}
		p, err := safeSitePath(f.Path)
		if err != nil {
			return telemtDecoyPlan{}, err
		}
		site[p] = f.Content
	}
	bundle := sitekit.Bundle{Files: site}
	resolve := "never"
	var setting *string
	if p := req.GetWebPolicy(); p != nil && p.DecoyResolve != nil {
		resolve = *p.DecoyResolve
		setting = p.DecoyResolve
	} else if cfg, _, e := h.tm.GetConfig(ctx); e == nil {
		web, _ := cfg["web"].(map[string]any)
		if i, e := webVhostIndex(web, req.ManagedWebHost); e == nil {
			v := web["vhosts"].([]any)[i].(map[string]any)
			d, _ := v["decoy"].(map[string]any)
			if d["resolve"] == "startup" {
				resolve = "startup"
			}
		}
	}
	if upstream, ok, err := sitekit.UpstreamFromBundle(bundle, resolve); ok {
		return telemtDecoyPlan{upstream: upstream, resolve: setting, host: req.ManagedWebHost, supplied: true}, err
	}
	if _, ok := site["index.html"]; !ok {
		return telemtDecoyPlan{}, errors.New("site bundle must contain index.html")
	}
	return telemtDecoyPlan{files: site, host: req.ManagedWebHost, supplied: true}, nil
}

func (h *Handler) reconcileTelemtDecoy(ctx context.Context, lg *applyLog, plan telemtDecoyPlan, rb *telemtRollback) (bool, error) {
	if !plan.supplied {
		return false, nil
	}
	cfg, _, err := h.tm.GetConfig(ctx)
	if err != nil {
		return false, err
	}
	web, _ := cfg["web"].(map[string]any)
	vhosts, _ := web["vhosts"].([]any)
	if len(vhosts) == 0 {
		return false, errors.New("telemt config has no web vhost")
	}
	idx, err := webVhostIndex(web, plan.host)
	if err != nil {
		return false, err
	}
	current, _ := vhosts[idx].(map[string]any)
	currentDecoy, _ := current["decoy"].(map[string]any)
	desired := map[string]any{"mode": "static_directory", "directory": h.siteDir(), "index": "index.html"}
	if plan.upstream != "" {
		desired = map[string]any{}
		if currentDecoy["mode"] == "http_upstream" {
			for k, v := range currentDecoy {
				desired[k] = v
			}
		}
		desired["mode"], desired["upstream"] = "http_upstream", plan.upstream
		if plan.resolve != nil {
			desired["resolve"] = *plan.resolve
		}
	}
	if reflect.DeepEqual(currentDecoy, desired) {
		return false, nil
	}
	prev, err := copyVhosts(vhosts)
	if err != nil {
		return false, err
	}
	next, err := copyVhosts(vhosts)
	if err != nil {
		return false, err
	}
	target, _ := next[idx].(map[string]any)
	target["decoy"] = desired
	if rb.prevVhosts == nil {
		rb.prevVhosts = prev
	}
	if _, err := h.tm.PatchConfig(ctx, map[string]any{"web": map[string]any{"vhosts": next}}, false); err != nil {
		return false, fmt.Errorf("patch web.vhosts.decoy: %w", err)
	}
	if plan.upstream != "" {
		lg.f("decoy mode -> HTTP upstream %s", plan.upstream)
	} else {
		lg.f("decoy mode -> static directory")
	}
	return true, nil
}

func (h *Handler) verifyDesiredDecoy(ctx context.Context, plan telemtDecoyPlan) error {
	if plan.upstream != "" {
		return h.verifyUpstreamDecoy(ctx, plan.upstream, plan.host)
	}
	return h.verifyDecoy(ctx, plan.files["index.html"], plan.host)
}

func (h *Handler) reconcileTelemtUsers(ctx context.Context, lg *applyLog, desired []telemtDesired, managedHost string, rb *telemtRollback) (changed, reload bool, err error) {
	users, err := h.tm.ListUsers(ctx)
	if err != nil {
		return false, false, err
	}
	cfg, _, err := h.tm.GetConfig(ctx)
	if err != nil {
		return false, false, err
	}
	vhosts, err := telemtVhosts(cfg)
	if err != nil {
		return false, false, err
	}
	web, _ := cfg["web"].(map[string]any)
	idx, err := webVhostIndex(web, managedHost)
	if err != nil {
		return false, false, err
	}
	globalLimits := telemtGlobalWebLimits(cfg)
	for _, d := range desired {
		if err := d.webLimits.Validate(globalLimits); err != nil {
			return false, false, fmt.Errorf("profile %q WEB limits: %w", d.name, err)
		}
	}

	existing := make(map[string]telemt.User, len(users))
	for _, u := range users {
		existing[u.Username] = u
	}
	state := readTelemtState(h.cfg.StateDir)
	next := telemtState{
		SecretHashes: make(map[string]string, len(desired)),
		LimitHashes:  make(map[string]string, len(desired)),
		QuotaResets:  map[string]int64{},
	}
	wanted := make(map[string]bool, len(desired))
	names := make([]string, 0, len(desired))
	stateMoved := false

	for _, d := range desired {
		wanted[d.name] = true
		names = append(names, d.name)
		secretHash, policyHash := secretFingerprint(d.secret), d.policy.fingerprint()
		next.SecretHashes[d.name], next.LimitHashes[d.name] = secretHash, policyHash
		lastReset, hadReset := state.QuotaResets[d.name]
		if d.quotaReset != 0 {
			next.QuotaResets[d.name] = d.quotaReset
		}
		if lastReset != d.quotaReset {
			stateMoved = true
		}
		u, exists := existing[d.name]
		if !exists {
			if _, err := h.tm.CreateUser(ctx, d.policy.createRequest(d.name, d.secret)); err != nil {
				return changed, reload, err
			}
			rb.created = append(rb.created, d.name)
			changed = true
			lg.f("user %s created", d.name)
			continue
		}
		if hadReset && d.quotaReset > lastReset {
			if err := h.tm.ResetQuota(ctx, d.name); err != nil {
				return changed, reload, fmt.Errorf("reset quota of user %s: %w", d.name, err)
			}
			rb.irreversible = append(rb.irreversible, "quota reset of user "+d.name)
			changed = true
			// Checkpoint only the completed reset, keeping the old secret/limit hashes.
			// A later mutation can fail: retry it without resetting this user's traffic
			// again, even if the agent restarts before the next apply.
			state.QuotaResets[d.name] = d.quotaReset
			if err := writeTelemtState(h.cfg.StateDir, state); err != nil {
				return changed, reload, fmt.Errorf("record quota reset of user %s: %w", d.name, err)
			}
			lg.f("user %s quota reset for the period starting %s", d.name, time.Unix(d.quotaReset, 0).UTC().Format(time.RFC3339))
		}
		secretChanged := state.SecretHashes[d.name] != secretHash
		prev, recorded := state.LimitHashes[d.name]
		policyChanged := prev != policyHash
		if !recorded {
			policyChanged = !d.policy.matches(u)
		}
		if !secretChanged && !policyChanged {
			continue
		}
		var secret *string
		if secretChanged {
			s := d.secret
			secret = &s
		}
		if _, err := h.tm.PatchUser(ctx, d.name, d.policy.patchRequest(secret)); err != nil {
			return changed, reload, err
		}
		changed = true
		switch {
		case secretChanged && policyChanged:
			rb.irreversible = append(rb.irreversible, "secret and limits of user "+d.name)
			lg.f("user %s secret and limits updated", d.name)
		case secretChanged:
			rb.irreversible = append(rb.irreversible, "secret of user "+d.name)
			lg.f("user %s secret updated", d.name)
		default:
			rb.irreversible = append(rb.irreversible, "limits of user "+d.name)
			lg.f("user %s limits updated", d.name)
		}
	}

	profiles := make([]any, 0, len(names))
	for _, d := range desired {
		profile := map[string]any{"user": d.name, "secret_mode": telemtSecretMode}
		if d.webLimits.MaxSessions > 0 {
			profile["max_sessions"] = d.webLimits.MaxSessions
		}
		if d.webLimits.MaxStreams > 0 {
			profile["max_streams"] = d.webLimits.MaxStreams
		}
		if d.webLimits.MaxStreamsPerSession > 0 {
			profile["max_streams_per_session"] = d.webLimits.MaxStreamsPerSession
		}
		profiles = append(profiles, profile)
	}
	normalizedProfiles, err := cloneJSON(profiles)
	if err != nil {
		return changed, reload, err
	}
	vhost, _ := vhosts[idx].(map[string]any)
	currentProfiles, _ := vhost["profiles"].([]any)
	if !reflect.DeepEqual(currentProfiles, normalizedProfiles) {
		prev, err := copyVhosts(vhosts)
		if err != nil {
			return changed, reload, err
		}
		list, err := copyVhosts(vhosts)
		if err != nil {
			return changed, reload, err
		}
		target, _ := list[idx].(map[string]any)
		target["profiles"] = normalizedProfiles
		patch := map[string]any{"web": map[string]any{"vhosts": list}}
		out, err := h.tm.PatchConfig(ctx, patch, false)
		// User creation can finish while Telemt is still updating the runtime.
		// Retry only the profile patch, once, against an unchanged WEB section.
		var conflict *telemt.APIError
		if errors.As(err, &conflict) && conflict.Status == http.StatusConflict && conflict.Code == "runtime_conflict" {
			select {
			case <-ctx.Done():
				return changed, reload, ctx.Err()
			case <-time.After(150 * time.Millisecond):
			}
			fresh, revision, readErr := h.tm.GetConfig(ctx)
			if readErr != nil {
				return changed, reload, fmt.Errorf("read telemt config after conflict: %w", readErr)
			}
			if reflect.DeepEqual(fresh["web"], web) {
				out, err = h.tm.PatchConfigAtRevision(ctx, patch, revision)
			}
		}
		if err != nil {
			return changed, reload, err
		}
		rb.prevVhosts = prev
		changed = true
		reload = reload || out.RuntimeReloadRequired
		lg.f("web profiles updated (%d)", len(names))
		if len(out.DeferredProcessFields) > 0 {
			lg.f("warning: telemt deferred %s until a process restart", strings.Join(out.DeferredProcessFields, ", "))
		}
	}

	if managedHost != "" {
		for i, raw := range vhosts {
			if i == idx {
				continue
			}
			v, _ := raw.(map[string]any)
			profiles, _ := v["profiles"].([]any)
			for _, profile := range profiles {
				p, _ := profile.(map[string]any)
				name, _ := p["user"].(string)
				wanted[name] = true
			}
		}
	}
	for _, u := range users {
		if wanted[u.Username] {
			continue
		}
		if err := h.tm.DeleteUser(ctx, u.Username); err != nil {
			return changed, reload, err
		}
		rb.irreversible = append(rb.irreversible, "deleted user "+u.Username)
		changed = true
		lg.f("user %s deleted", u.Username)
	}

	if changed || stateMoved {
		if err := writeTelemtState(h.cfg.StateDir, next); err != nil {
			lg.f("warning: telemt state not recorded: %v (the next apply will re-set every secret)", err)
		}
	}
	return changed, reload, nil
}

func telemtGlobalWebLimits(cfg map[string]any) domain.WebGlobalLimits {
	out := domain.DefaultWebGlobalLimits()
	web, _ := cfg["web"].(map[string]any)
	limits, _ := web["limits"].(map[string]any)
	read := func(key string, fallback int) int {
		switch value := limits[key].(type) {
		case float64:
			if value > 0 {
				return int(value)
			}
		case json.Number:
			if parsed, err := value.Int64(); err == nil && parsed > 0 {
				return int(parsed)
			}
		}
		return fallback
	}
	out.MaxSessions = read("max_sessions_global", out.MaxSessions)
	out.MaxStreams = read("max_streams_global", out.MaxStreams)
	out.MaxStreamsPerSession = read("max_streams_per_session", out.MaxStreamsPerSession)
	return out
}

// writeSiteDir stages the bundle next to the decoy directory and swaps it in atomically.
func (h *Handler) writeSiteDir(files map[string][]byte) error {
	staging := h.siteDir() + ".new"
	_ = os.RemoveAll(staging)
	for p, content := range files {
		full := filepath.Join(staging, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(full, content, 0o644); err != nil {
			return err
		}
	}
	return h.swapSiteDir(staging)
}

// reloadWait is the budget telemtReload polls for.
func (h *Handler) reloadWait() time.Duration {
	if h.cfg.ReloadWait > 0 {
		return h.cfg.ReloadWait
	}
	return DefaultReloadWait
}

func (h *Handler) telemtReload(ctx context.Context, lg *applyLog) (string, error) {
	acc, err := h.tm.Reload(ctx, telemt.ReloadRequest{})
	if err != nil {
		return "", fmt.Errorf("reload: %w", err)
	}
	budget := h.reloadWait()
	deadline := time.Now().Add(budget)
	for {
		st, err := h.tm.ReloadStatus(ctx, acc.ReloadID)
		if err != nil {
			return "", fmt.Errorf("reload status: %w", err)
		}
		if st.Terminal() {
			if st.State != "succeeded" {
				return "", fmt.Errorf("reload %d %s: %s", acc.ReloadID, st.State, st.Error)
			}
			lg.f("runtime reload %d succeeded (drain, no restart)", acc.ReloadID)
			if len(st.DeferredProcessFields) > 0 {
				lg.f("warning: telemt deferred %s until a process restart", strings.Join(st.DeferredProcessFields, ", "))
			}
			return acc.ConfigRevision, nil
		}
		if time.Now().After(deadline) {
			if st.State == "draining" {
				lg.f("reload %d still draining after %s, new generation active", acc.ReloadID, budget)
				return acc.ConfigRevision, nil
			}
			return "", fmt.Errorf("reload %d did not finish in time (state %s)", acc.ReloadID, st.State)
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func (h *Handler) waitTelemtReady(ctx context.Context) error {
	deadline := time.Now().Add(h.cfg.HealthWait)
	var last error
	for {
		rd, err := h.tm.Ready(ctx)
		if err == nil && rd.Ready {
			return nil
		}
		if err != nil {
			last = err
		} else {
			last = fmt.Errorf("not ready: %s", rd.Reason)
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("telemt did not become ready in time: %w", last)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
}

// healthTelemt reports a telemt node.
func (h *Handler) healthTelemt(ctx context.Context) *agentv1.HealthReport {
	rep := &agentv1.HealthReport{
		RelayActive: h.unitActive(ctx, "telemt"), MtproxyActive: true, CaddyActive: h.unitActive(ctx, "caddy"),
		AgentVersion:  Version,
		UptimeSeconds: readUptime(), CpuPercent: readLoadPercent(), MemUsedPercent: readMemPercent(),
		DiskUsedPercent: diskPercent(h.siteDir()),
	}
	h.withLoad(rep)
	if h.tm == nil {
		return rep
	}
	if _, err := h.tm.Health(ctx); err == nil {
		rep.Healthz = true
	}
	if rd, err := h.tm.Ready(ctx); err == nil {
		rep.Readyz = rd.Ready
	}
	if info, err := h.tm.SystemInfo(ctx); err == nil && info.Version != "" {
		rep.TproxyVersion = "telemt " + info.Version
	}
	if users, err := h.tm.ListUsers(ctx); err == nil {
		rep.ProfileCount = int32(len(users))
	}
	h.telemtCapacityReport(ctx, rep)
	var upstreams *telemt.UpstreamsStats
	if st, err := h.tm.UpstreamsStats(ctx); err == nil && st.Enabled {
		fillDcConnectivity(rep, st)
		upstreams = &st
	}
	h.reliabilityHealth(ctx, rep, upstreams)
	rep.Web = h.webTelemetry(ctx)
	rep.Capabilities = h.telemtCapabilities(ctx)
	return rep
}

// fillDcConnectivity copies telemt's upstream health view into the report.
func fillDcConnectivity(rep *agentv1.HealthReport, st telemt.UpstreamsStats) {
	rep.DcDataAvailable = true
	rep.ConnectSuccessTotal, rep.ConnectFailTotal = st.Zero.ConnectSuccessTotal, st.Zero.ConnectFailTotal
	if len(st.Upstreams) == 0 {
		return
	}
	rep.UpstreamHealthy = true
	seen := map[int]bool{}
	for _, u := range st.Upstreams {
		rep.UpstreamHealthy = rep.UpstreamHealthy && u.Healthy && u.LastCheckAgeSecs <= 120
		rep.UpstreamFails += int32(u.Fails)
		rep.EffectiveLatencyMs = max(rep.EffectiveLatencyMs, u.EffectiveLatencyMs)
		rep.UpstreamLastCheckAgeSecs = max(rep.UpstreamLastCheckAgeSecs, u.LastCheckAgeSecs)
		for _, d := range u.DC {
			if seen[d.DC] {
				continue
			}
			seen[d.DC] = true
			dc := &agentv1.DcLatency{Dc: int32(d.DC), IpPreference: d.IPPreference}
			if d.LatencyEmaMs != nil && u.LastCheckAgeSecs <= 120 {
				dc.Known = true
				dc.LatencyMs = *d.LatencyEmaMs
			}
			rep.Dcs = append(rep.Dcs, dc)
		}
	}
}

// telemtProfiles reports the users telemt has, so the panel's GetProfiles works on both engines.
func (h *Handler) telemtProfiles(ctx context.Context) ([]*agentv1.Profile, error) {
	if h.tm == nil {
		return nil, errors.New("telemt engine is not configured")
	}
	users, err := h.tm.ListUsers(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]*agentv1.Profile, 0, len(users))
	for _, u := range users {
		out = append(out, &agentv1.Profile{Name: u.Username})
	}
	return out, nil
}

func (h *Handler) telemtStats(ctx context.Context) (map[string]string, error) {
	if h.tm == nil {
		return nil, errors.New("telemt engine is not configured")
	}
	users, err := h.tm.ListUsers(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]string{"users": strconv.Itoa(len(users))}
	for _, u := range users {
		out["user."+u.Username+".connections"] = strconv.FormatUint(u.CurrentConnections, 10)
		out["user."+u.Username+".octets"] = strconv.FormatUint(u.TotalOctets, 10)
		out["user."+u.Username+".active_ips"] = strconv.FormatUint(u.ActiveUniqueIPs, 10)
		if u.ActiveUniqueIPsList != nil {
			out["user."+u.Username+".ip_list"] = ipList(u.ActiveUniqueIPsList)
		}
	}
	if sum, err := h.tm.ConnectionsSummary(ctx); err == nil && sum.Data != nil {
		out["connections_total"] = strconv.FormatUint(sum.Data.Totals.CurrentConnections, 10)
		out["active_users"] = strconv.Itoa(sum.Data.Totals.ActiveUsers)
		for _, row := range sum.Data.Top.ByConnections {
			out["user."+row.Username+".connections"] = strconv.FormatUint(row.CurrentConnections, 10)
			if row.TotalOctets > 0 {
				out["user."+row.Username+".octets"] = strconv.FormatUint(row.TotalOctets, 10)
			}
		}
		for _, row := range sum.Data.Top.ByThroughput {
			if row.TotalOctets > 0 {
				out["user."+row.Username+".octets"] = strconv.FormatUint(row.TotalOctets, 10)
			}
		}
	}
	return out, nil
}

// maxReportedIPs caps one user's address list in the stats sent to the panel.
const maxReportedIPs = 256

// ipList is a user's connected addresses in canonical form, without duplicates, sorted and capped.
func ipList(raw []string) string {
	seen := make(map[netip.Addr]bool, len(raw))
	addrs := make([]netip.Addr, 0, len(raw))
	for _, s := range raw {
		a, err := netip.ParseAddr(strings.TrimSpace(s))
		if err != nil {
			continue
		}
		a = a.Unmap().WithZone("")
		if !seen[a] {
			seen[a] = true
			addrs = append(addrs, a)
		}
	}
	slices.SortFunc(addrs, func(a, b netip.Addr) int { return a.Compare(b) })
	if len(addrs) > maxReportedIPs {
		addrs = addrs[:maxReportedIPs]
	}
	parts := make([]string, len(addrs))
	for i, a := range addrs {
		parts[i] = a.String()
	}
	return strings.Join(parts, ",")
}

// webPolicyFromProto reads the panel's carrier policy off the apply request; nil means the
// panel expressed no opinion and the node's WEB config is left alone.
func webPolicyFromProto(p *agentv1.WebPolicy) *domain.WebPolicy {
	if p == nil {
		return nil
	}
	return nodedriver.WebPolicyFromProto(p)
}

func carrierStrings(cs []domain.Carrier) []string {
	out := make([]string, 0, len(cs))
	for _, c := range cs {
		out = append(out, string(c))
	}
	return out
}

func anyStrings(v any) ([]string, bool) {
	list, ok := v.([]any)
	if !ok {
		return nil, false
	}
	out := make([]string, 0, len(list))
	for _, e := range list {
		s, ok := e.(string)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}

func anyInts(v any) ([]int, bool) {
	list, ok := v.([]any)
	if !ok {
		return nil, false
	}
	out := make([]int, 0, len(list))
	for _, e := range list {
		n, ok := jsonInt(e)
		if !ok {
			return nil, false
		}
		out = append(out, n)
	}
	return out, true
}

func jsonInt(v any) (int, bool) {
	switch n := v.(type) {
	case float64:
		return int(n), n == float64(int(n))
	case json.Number:
		i, err := n.Int64()
		return int(i), err == nil
	}
	return 0, false
}

func sameStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func sameInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// carriersSatisfied accepts the negotiation order telemt reports, which may already carry the
// fallback carrier appended to the end; re-patching that back out would never converge.
func carriersSatisfied(cur, want []string, fallback string) bool {
	if sameStrings(cur, want) {
		return true
	}
	for _, c := range want {
		if c == fallback {
			return false
		}
	}
	return sameStrings(cur, append(append([]string(nil), want...), fallback))
}

// telemtWebPolicyPatch is the sparse [web] patch that turns the node's current config into
// the policy, plus one log line per key it moves. It returns nil when nothing differs.
func telemtWebPolicyPatch(web map[string]any, p domain.WebPolicy) (map[string]any, []string) {
	patch := map[string]any{}
	var changes []string
	if p.CarrierMethod != nil && web["carrier_method"] != string(*p.CarrierMethod) {
		patch["carrier_method"] = string(*p.CarrierMethod)
		changes = append(changes, "web.carrier_method updated")
	}
	if p.Conveyor != nil && web["conveyor"] != *p.Conveyor {
		patch["conveyor"] = *p.Conveyor
		changes = append(changes, "web.conveyor updated")
	}
	if cur, _ := web["carrier"].(string); cur != string(p.Carrier) {
		patch["carrier"] = string(p.Carrier)
		changes = append(changes, fmt.Sprintf("web.carrier %q -> %q", cur, p.Carrier))
	}
	want := carrierStrings(p.Carriers)
	cur, ok := anyStrings(web["carriers"])
	if p.Carriers == nil {
		if disabled, ok := web["carriers"].(bool); !ok || disabled {
			patch["carriers"] = false
			changes = append(changes, "web.carriers disabled")
		}
	} else if !ok || !carriersSatisfied(cur, want, string(p.Carrier)) {
		patch["carriers"] = want
		changes = append(changes, fmt.Sprintf("web.carriers %v -> %v", cur, want))
	}
	learning, have := web["carrier_learning"].(bool)
	if !have || learning != p.CarrierLearning {
		patch["carrier_learning"] = p.CarrierLearning
		changes = append(changes, fmt.Sprintf("web.carrier_learning %v -> %v", learning, p.CarrierLearning))
	}
	if agg, _ := web["carrier_negotiation_aggressiveness"].(string); agg != string(p.Aggressiveness) {
		patch["carrier_negotiation_aggressiveness"] = string(p.Aggressiveness)
		changes = append(changes, fmt.Sprintf("web.carrier_negotiation_aggressiveness %q -> %q", agg, p.Aggressiveness))
	}
	if action, _ := web["http_connection_capacity_action"].(string); action != string(p.Overload.ConnectionCapacityAction) {
		patch["http_connection_capacity_action"] = string(p.Overload.ConnectionCapacityAction)
		changes = append(changes, fmt.Sprintf("web.http_connection_capacity_action %q -> %q", action, p.Overload.ConnectionCapacityAction))
	}
	timeouts, _ := web["timeouts"].(map[string]any)
	next := map[string]any{}
	deadlines, ok := anyInts(timeouts["carrier_negotiation_deadlines_secs"])
	if !ok || !sameInts(deadlines, p.Timeouts.NegotiationDeadlinesSecs) {
		next["carrier_negotiation_deadlines_secs"] = p.Timeouts.NegotiationDeadlinesSecs
		changes = append(changes, fmt.Sprintf("web.timeouts.carrier_negotiation_deadlines_secs %v -> %v", deadlines, p.Timeouts.NegotiationDeadlinesSecs))
	}
	for _, f := range []struct {
		name string
		want int
	}{
		{"carrier_health_secs", p.Timeouts.CarrierHealthSecs},
		{"carrier_learning_secs", p.Timeouts.CarrierLearningSecs},
		{"bridge_request_secs", p.Timeouts.BridgeRequestSecs},
		{"bridge_retry_secs", p.Timeouts.BridgeRetrySecs},
		{"carrier_probe_coalesce_ms", p.Timeouts.ProbeCoalesceMs},
	} {
		got, ok := jsonInt(timeouts[f.name])
		if ok && got == f.want {
			continue
		}
		next[f.name] = f.want
		changes = append(changes, fmt.Sprintf("web.timeouts.%s %d -> %d", f.name, got, f.want))
	}
	if len(next) > 0 {
		patch["timeouts"] = next
	}
	if len(patch) == 0 {
		return nil, nil
	}
	return patch, changes
}

// reconcileTelemtWebPolicy puts the panel's carrier negotiation and learning policy on the
// node. Every key it touches is hot-reloadable, so a change here never restarts telemt; if
// telemt says otherwise the deferral is reported instead of being acted on.
func (h *Handler) reconcileTelemtWebPolicy(ctx context.Context, lg *applyLog, req *agentv1.ApplyRequest, rb *telemtRollback) (changed, reload bool, deferred []string, err error) {
	policy := webPolicyFromProto(req.GetWebPolicy())
	if policy == nil {
		return false, false, nil, nil
	}
	if err := policy.Validate(); err != nil {
		return false, false, nil, fmt.Errorf("web policy: %w", err)
	}
	if err := h.checkWebAdvanced(ctx, *policy); err != nil {
		return false, false, nil, err
	}
	cfg, _, err := h.tm.GetConfig(ctx)
	if err != nil {
		return false, false, nil, err
	}
	web, _ := cfg["web"].(map[string]any)
	if web == nil {
		return false, false, nil, errors.New("telemt config has no [web] section; run init-node --engine telemt")
	}
	patch, changes := telemtWebPolicyPatch(web, *policy)
	vhosts, err := webVhostPolicyPatch(web, req.ManagedWebHost, *policy)
	if err != nil {
		return false, false, nil, err
	}
	if vhosts != nil {
		if patch == nil {
			patch = map[string]any{}
		}
		patch["vhosts"] = vhosts
		changes = append(changes, "managed WEB vhost options updated")
	}
	if patch == nil {
		return false, false, nil, nil
	}
	undo := map[string]any{}
	for key := range patch {
		if key == "vhosts" {
			if rb.prevVhosts == nil {
				previous, e := copyVhosts(web["vhosts"].([]any))
				if e != nil {
					return false, false, nil, e
				}
				rb.prevVhosts = previous
			}
			continue
		}
		if key == "timeouts" {
			prev, _ := web["timeouts"].(map[string]any)
			sub := map[string]any{}
			for name := range patch["timeouts"].(map[string]any) {
				sub[name] = prev[name]
			}
			undo["timeouts"] = sub
			continue
		}
		undo[key] = web[key]
	}
	prev, err := cloneJSON(undo)
	if err != nil {
		return false, false, nil, err
	}
	out, err := h.tm.PatchConfig(ctx, map[string]any{"web": patch}, false)
	if err != nil {
		return false, false, nil, fmt.Errorf("patch web policy: %w", err)
	}
	rb.prevWebPolicy = prev
	for _, c := range changes {
		lg.f("%s", c)
	}
	if (policy.BasePath != nil || policy.DecoyResolve != nil) && (len(out.DeferredProcessFields) > 0 || out.ProcessRestartRequired) {
		return true, false, nil, errors.New("WEB vhost changes were not activated")
	}
	if len(out.DeferredProcessFields) > 0 || out.ProcessRestartRequired {
		deferred = out.DeferredProcessFields
		if len(deferred) == 0 {
			deferred = []string{"web policy"}
		}
		lg.f("warning: telemt persisted but did not activate %s; a process restart is required", strings.Join(deferred, ", "))
	}
	return true, out.RuntimeReloadRequired || policy.BasePath != nil || policy.DecoyResolve != nil, deferred, nil
}
