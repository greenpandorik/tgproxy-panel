package agent

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"text/template"

	"tgwebproxy/internal/domain"
	"tgwebproxy/internal/telemt"
)

// Fixed loopback endpoints of a telemt node (spec §5).
const (
	telemtWebListenIP   = "127.0.0.1"
	telemtWebListenPort = 18080
	telemtAPIListen     = "127.0.0.1:9091"
	telemtMetricsListen = "127.0.0.1:9090"
	telemtLoopbackCIDR  = "127.0.0.1/32"
	// telemtSynlimitBackend is the per-listener SYN rate limiter telemt installs itself (spec §5, the MEKO fix).
	telemtSynlimitBackend = "nftables"
)

// Default node paths, overridable for tests.
const (
	DefaultTelemtConfigPath = "/etc/telemt/telemt.toml"
	DefaultTelemtTokenPath  = "/etc/telemt/api.token"
	DefaultTelemtUnitPath   = "/etc/systemd/system/telemt.service"
	DefaultTelemtSiteDir    = "/var/lib/telemt/public"
	DefaultTelemtBin        = "/usr/local/bin/telemt"
	DefaultTelemtAPI        = "http://127.0.0.1:9091"
	DefaultTelemtDataDir    = "/var/lib/telemt"
	DefaultStateDir         = "/var/lib/tgwp-agent"
)

// TelemtServiceAccount is the unprivileged account the telemt unit runs as.
const TelemtServiceAccount = "telemt"

// TelemtInitParams describes one telemt node as `agent init-node --engine telemt` sees it.
type TelemtInitParams struct {
	Hostname       string // public FQDN served by Caddy and used as the WEB vhost
	PublicIP       string // concrete public IP; telemt needs it for web.vhosts.public_addr
	TLSDomain      string // Fake-TLS SNI, normally the node's own hostname
	MaxProfiles    int    // node key cap, excluding the service profile
	ClassicPort    int    // Fake-TLS listener port
	WebUser        string // initial telemt user (the node's own service key)
	WebSecret      string // 32 hex chars
	SiteSrc        string // optional directory whose contents become the decoy site
	NoSynlimit     bool
	NoTLSEmulation bool
	// WebPolicy is the carrier policy the node starts with; the zero value means the
	// panel default, which is what a node with no operator override runs.
	WebPolicy domain.WebPolicy

	ConfigPath string
	TokenPath  string
	UnitPath   string
	SiteDir    string
	DataDir    string
	Binary     string
	StateDir   string
}

func (p *TelemtInitParams) withDefaults() {
	if p.ConfigPath == "" {
		p.ConfigPath = DefaultTelemtConfigPath
	}
	if p.TokenPath == "" {
		p.TokenPath = DefaultTelemtTokenPath
	}
	if p.UnitPath == "" {
		p.UnitPath = DefaultTelemtUnitPath
	}
	if p.SiteDir == "" {
		p.SiteDir = DefaultTelemtSiteDir
	}
	if p.DataDir == "" {
		p.DataDir = DefaultTelemtDataDir
	}
	if p.Binary == "" {
		p.Binary = DefaultTelemtBin
	}
	if p.StateDir == "" {
		p.StateDir = DefaultStateDir
	}
	if p.MaxProfiles == 0 {
		p.MaxProfiles = domain.DefaultNodeProfiles
	}
	if p.TLSDomain == "" {
		p.TLSDomain = p.Hostname
	}
	if reflect.DeepEqual(p.WebPolicy, domain.WebPolicy{}) {
		p.WebPolicy = domain.DefaultWebPolicy()
	}
}

var (
	hostnameRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$`)
	userRe     = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
	hexRe      = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

func validHostname(h string) bool {
	return len(h) <= 253 && hostnameRe.MatchString(strings.ToLower(h)) && h == strings.ToLower(h)
}

func (p TelemtInitParams) validate() error {
	if p.MaxProfiles < 1 || p.MaxProfiles > domain.MaxNodeProfiles {
		return fmt.Errorf("max profiles %d out of range", p.MaxProfiles)
	}
	if !validHostname(p.Hostname) {
		return fmt.Errorf("invalid hostname %q", p.Hostname)
	}
	if !validHostname(p.TLSDomain) {
		return fmt.Errorf("invalid tls domain %q", p.TLSDomain)
	}
	if p.ClassicPort < 1 || p.ClassicPort > 65535 {
		return fmt.Errorf("classic port %d out of range", p.ClassicPort)
	}
	if p.ClassicPort == telemtWebListenPort {
		return fmt.Errorf("classic port %d collides with the WEB listener", p.ClassicPort)
	}
	if net.ParseIP(p.PublicIP) == nil {
		return fmt.Errorf("invalid public ip %q", p.PublicIP)
	}
	if !userRe.MatchString(p.WebUser) {
		return fmt.Errorf("invalid web user %q", p.WebUser)
	}
	if !hexRe.MatchString(p.WebSecret) {
		return errors.New("web secret must be 32 lowercase hex characters")
	}
	return p.WebPolicy.Validate()
}

// publicAddr is the vhost's public socket address; IPv6 needs brackets.
func (p TelemtInitParams) publicAddr() string {
	ip := net.ParseIP(p.PublicIP)
	if ip.To4() == nil {
		return "[" + p.PublicIP + "]:443"
	}
	return p.PublicIP + ":443"
}

const telemtConfigTemplate = `[general]
use_middle_proxy = false
log_level = "normal"
[general.modes]
classic = false
secure = false
tls = true
[general.links]
show = []
public_host = {{q .Hostname}}
public_port = {{.ClassicPort}}
[server]
port = {{.ClassicPort}}
metrics_listen = {{q .MetricsListen}}
metrics_whitelist = [{{q .LoopbackCIDR}}]
[server.api]
enabled = true
listen = {{q .APIListen}}
whitelist = [{{q .LoopbackCIDR}}]
auth_header = {{q .APIToken}}
runtime_edge_enabled = true
[[server.listeners]]
ip = "0.0.0.0"
port = {{.ClassicPort}}
{{if .Synlimit}}synlimit = {{q .Synlimit}}
{{end}}[[server.listeners]]
ip = {{q .WebListenIP}}
port = {{.WebListenPort}}
transport = "web"
proxy_protocol = false
web_client_ip_source = "x_forwarded_for"
web_trusted_proxy_cidrs = [{{q .LoopbackCIDR}}]
[censorship]
tls_domain = {{q .TLSDomain}}
mask = true
unknown_sni_action = "mask"
{{if .NoTLSEmulation}}tls_emulation = false
{{end}}[access.users]
{{q .WebUser}} = {{q .WebSecret}}
[web]
enabled = true
{{if .CarrierMethod}}carrier_method = {{q .CarrierMethod}}
{{end}}{{if .ConveyorSet}}conveyor = {{.Conveyor}}
{{end}}carrier = {{q .Carrier}}
carriers = {{if .CarriersDisabled}}false{{else}}[{{range $i, $c := .Carriers}}{{if $i}}, {{end}}{{q $c}}{{end}}]{{end}}
carrier_learning = {{.CarrierLearning}}
carrier_negotiation_aggressiveness = {{q .Aggressiveness}}
[web.limits]
max_profiles = {{.MaxProfiles}}
[web.timeouts]
carrier_negotiation_deadlines_secs = [{{range $i, $d := .NegotiationDeadlines}}{{if $i}}, {{end}}{{$d}}{{end}}]
carrier_health_secs = {{.CarrierHealthSecs}}
carrier_learning_secs = {{.CarrierLearningSecs}}
bridge_request_secs = {{.BridgeRequestSecs}}
bridge_retry_secs = {{.BridgeRetrySecs}}
carrier_probe_coalesce_ms = {{.ProbeCoalesceMs}}
[[web.vhosts]]
host = {{q .Hostname}}
{{if .BasePathSet}}base_path = {{q .BasePath}}
{{end}}public_addr = {{q .PublicAddr}}
[web.vhosts.decoy]
mode = "static_directory"
directory = {{q .SiteDir}}
index = "index.html"
[[web.vhosts.profiles]]
user = {{q .WebUser}}
secret_mode = "plain"
`

var telemtConfigTmpl = template.Must(template.New("telemt.toml").
	Funcs(template.FuncMap{"q": strconv.Quote}).Parse(telemtConfigTemplate))

// telemtUnitTemplate runs telemt unprivileged.
const telemtUnitTemplate = `[Unit]
Description=telemt proxy
Wants=network-online.target
After=network.target network-online.target

[Service]
Type=simple
User={{.Account}}
Group={{.Account}}
WorkingDirectory={{.DataDir}}
ExecStart={{.Binary}} {{.ConfigPath}}
Restart=on-failure
RestartSec=5
LimitNOFILE=1048576
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths={{.DataDir}} {{.ConfigDir}}
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`

var telemtUnitTmpl = template.Must(template.New("telemt.service").Parse(telemtUnitTemplate))

const telemtPlaceholderIndex = "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>It works</title></head>\n<body><h1>It works</h1></body></html>\n"

// RenderTelemtConfig renders telemt.toml for the given node and API token.
func RenderTelemtConfig(p TelemtInitParams, apiToken string) ([]byte, error) {
	p.withDefaults()
	if err := p.validate(); err != nil {
		return nil, err
	}
	synlimit := telemtSynlimitBackend
	if p.NoSynlimit {
		synlimit = ""
	}
	data := map[string]any{
		"MaxProfiles": max(domain.TelemtDefaultMaxProfiles, domain.WebMaxProfiles(p.MaxProfiles)),
		"Synlimit":    synlimit, "NoTLSEmulation": p.NoTLSEmulation,
		"Hostname": p.Hostname, "ClassicPort": p.ClassicPort, "TLSDomain": p.TLSDomain,
		"WebUser": p.WebUser, "WebSecret": p.WebSecret, "PublicAddr": p.publicAddr(),
		"SiteDir": p.SiteDir, "APIToken": apiToken,
		"MetricsListen": telemtMetricsListen, "APIListen": telemtAPIListen,
		"LoopbackCIDR": telemtLoopbackCIDR,
		"WebListenIP":  telemtWebListenIP, "WebListenPort": telemtWebListenPort,
	}
	for k, v := range telemtWebPolicyTemplateData(p.WebPolicy) {
		data[k] = v
	}
	var b strings.Builder
	if err := telemtConfigTmpl.Execute(&b, data); err != nil {
		return nil, err
	}
	return []byte(b.String()), nil
}

func InitTelemtNode(ctx context.Context, ex Exec, p TelemtInitParams) (string, error) {
	p.withDefaults()
	if err := p.validate(); err != nil {
		return "", err
	}
	if p.WebPolicy.HasAdvancedOptions() {
		raw, err := ex.Run(ctx, p.Binary, "--version")
		if err != nil {
			return "", fmt.Errorf("verify advanced WEB support: %w", err)
		}
		if !telemt.VersionAtLeast(string(raw), [3]int{3, 5, 14}) {
			return "", errors.New("advanced WEB options require Telemt 3.5.14 or newer")
		}
	}
	token, err := ensureAPIToken(p.TokenPath)
	if err != nil {
		return "", err
	}
	cfg, err := RenderTelemtConfig(p, token)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(p.ConfigPath), 0o750); err != nil {
		return "", err
	}
	if err := writeAtomic(p.ConfigPath, cfg, 0o600); err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(p.UnitPath), 0o755); err != nil {
		return "", err
	}
	var unit strings.Builder
	if err := telemtUnitTmpl.Execute(&unit, map[string]any{
		"Account": TelemtServiceAccount, "Binary": p.Binary, "ConfigPath": p.ConfigPath,
		"DataDir": p.DataDir, "ConfigDir": filepath.Dir(p.ConfigPath),
	}); err != nil {
		return "", err
	}
	if err := writeAtomic(p.UnitPath, []byte(unit.String()), 0o644); err != nil {
		return "", err
	}
	if _, err := writeTelemtConntrackDropin(p.UnitPath); err != nil {
		return "", err
	}
	if err := installTelemtSite(p.SiteSrc, p.SiteDir); err != nil {
		return "", err
	}
	if err := chownTelemtPaths(ctx, ex, p); err != nil {
		return "", err
	}
	// Record the secret we just wrote into telemt.toml.
	state := readTelemtState(p.StateDir)
	state.SecretHashes[p.WebUser] = secretFingerprint(p.WebSecret)
	if err := writeTelemtState(p.StateDir, state); err != nil {
		return "", err
	}
	return p.TokenPath, nil
}

// chownTelemtPaths hands telemt's config and state to its service account.
func chownTelemtPaths(ctx context.Context, ex Exec, p TelemtInitParams) error {
	owner := TelemtServiceAccount + ":" + TelemtServiceAccount
	seen := map[string]bool{}
	for _, path := range []string{filepath.Dir(p.ConfigPath), p.DataDir, p.SiteDir} {
		if path == "" || seen[path] {
			continue
		}
		seen[path] = true
		out, err := ex.Run(ctx, "chown", "-R", owner, path)
		if err != nil {
			return fmt.Errorf("chown -R %s %s: %s: %w (create the account first: useradd --system --home %s --shell /usr/sbin/nologin %s)",
				owner, path, strings.TrimSpace(string(out)), err, DefaultTelemtDataDir, TelemtServiceAccount)
		}
	}
	return nil
}

// ensureAPIToken returns the existing token or generates a fresh 32-byte one (0600).
func ensureAPIToken(path string) (string, error) {
	if raw, err := os.ReadFile(path); err == nil {
		if tok := strings.TrimSpace(string(raw)); tok != "" {
			return tok, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	token := hex.EncodeToString(b[:])
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return "", err
	}
	if err := writeAtomic(path, []byte(token+"\n"), 0o600); err != nil {
		return "", err
	}
	return token, nil
}

// installTelemtSite copies the bundle into the decoy directory.
func installTelemtSite(src, dst string) error {
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	if src != "" {
		if err := copyDir(src, dst); err != nil {
			return err
		}
	}
	index := filepath.Join(dst, "index.html")
	if _, err := os.Stat(index); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.WriteFile(index, []byte(telemtPlaceholderIndex), 0o644)
}

// telemtWebPolicyTemplateData flattens a WEB policy into the values telemt.toml renders.
func telemtWebPolicyTemplateData(p domain.WebPolicy) map[string]any {
	carriers := make([]string, 0, len(p.Carriers))
	for _, c := range p.Carriers {
		carriers = append(carriers, string(c))
	}
	return map[string]any{
		"Carrier": string(p.Carrier), "Carriers": carriers, "CarriersDisabled": p.Carriers == nil,
		"CarrierMethod": optionalString(p.CarrierMethod), "ConveyorSet": p.Conveyor != nil, "Conveyor": optionalBool(p.Conveyor),
		"BasePathSet": p.BasePath != nil, "BasePath": optionalString(p.BasePath),
		"CarrierLearning": p.CarrierLearning, "Aggressiveness": string(p.Aggressiveness),
		"NegotiationDeadlines": p.Timeouts.NegotiationDeadlinesSecs,
		"CarrierHealthSecs":    p.Timeouts.CarrierHealthSecs,
		"CarrierLearningSecs":  p.Timeouts.CarrierLearningSecs,
		"BridgeRequestSecs":    p.Timeouts.BridgeRequestSecs,
		"BridgeRetrySecs":      p.Timeouts.BridgeRetrySecs,
		"ProbeCoalesceMs":      p.Timeouts.ProbeCoalesceMs,
	}
}

func optionalString[T ~string](v *T) string {
	if v == nil {
		return ""
	}
	return string(*v)
}
func optionalBool(v *bool) bool { return v != nil && *v }
