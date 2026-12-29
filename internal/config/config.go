// Package config loads panel configuration from environment variables.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"tgwebproxy/internal/backup"
)

type Config struct {
	ProbeToken         string
	ProbeLocations     []string
	BackupRecipient    string
	BackupUploadURL    string
	BackupUploadToken  string
	BackupVerify       bool
	AlertWebhookURL    string
	AlertWebhookSecret string
	HTTPAddr           string
	DatabaseURL        string
	MasterKey          []byte
	MasterKeyVersion   int
	OldMasterKeys      map[int][]byte // MASTER_KEY_V<n>=base64 for decrypting older versions
	SessionSecret      []byte
	PublicURL          string // e.g. https://panel.example.com, no trailing slash
	// SubpageDomain is the second domain install.sh --sub-domain points at this server; only subscription pages are served there.
	SubpageDomain string
	// TrustForwardedFor lets X-Forwarded-For name the client. Off when nothing in front rewrites it.
	TrustForwardedFor bool
	DataDir           string
	NodeDriver        string // gateway | mock
	MetricsToken      string
	TProxyCommit      string
	TelemtVersion     string
	TelemtSHA256      string
	FeatureTOTP       bool
	LogLevel          string
	ApplyInterval     int // seconds
	OfflineAfter      int // seconds
	GitHubRepo        string
	GitHubToken       string
	UpdateCheck       bool
}

const (
	DefaultTProxyCommit  = "52a5feb7fac38f68da5afef9cedd9b3bfc8473ca"
	DefaultTelemtVersion = "3.5.18"
	DefaultGitHubRepo    = "greenpandorik/tgproxy-panel"
)

func Load(getenv func(string) string) (Config, error) {
	get := func(k, def string) string {
		if v := strings.TrimSpace(getenv(k)); v != "" {
			return v
		}
		return def
	}
	cfg := Config{
		ProbeToken: get("PROBE_TOKEN", ""), ProbeLocations: strings.FieldsFunc(get("PROBE_LOCATIONS", ""), func(r rune) bool { return r == ',' || r == ' ' }),
		BackupRecipient: get("BACKUP_AGE_RECIPIENT", ""), BackupUploadURL: get("BACKUP_UPLOAD_URL", ""), BackupUploadToken: get("BACKUP_UPLOAD_TOKEN", ""), BackupVerify: get("BACKUP_VERIFY", "false") == "true",
		AlertWebhookURL: get("ALERT_WEBHOOK_URL", ""), AlertWebhookSecret: get("ALERT_WEBHOOK_SECRET", ""),
		HTTPAddr:          get("PANEL_HTTP_ADDR", ":8080"),
		DatabaseURL:       get("DATABASE_URL", ""),
		PublicURL:         strings.TrimRight(get("PANEL_PUBLIC_URL", "http://localhost:8080"), "/"),
		SubpageDomain:     strings.ToLower(strings.TrimSpace(get("SUBPAGE_DOMAIN", ""))),
		DataDir:           get("DATA_DIR", "./data"),
		NodeDriver:        get("NODE_DRIVER", "gateway"),
		MetricsToken:      get("METRICS_TOKEN", ""),
		TProxyCommit:      get("TPROXY_COMMIT", DefaultTProxyCommit),
		TelemtVersion:     get("TELEMT_VERSION", DefaultTelemtVersion),
		TelemtSHA256:      strings.ToLower(get("TELEMT_SHA256_X86_64", "")),
		FeatureTOTP:       get("FEATURE_TOTP", "true") == "true",
		TrustForwardedFor: get("TRUST_FORWARDED_FOR", "true") == "true",
		LogLevel:          get("LOG_LEVEL", "info"),
		OldMasterKeys:     map[int][]byte{},
		GitHubRepo:        get("GITHUB_REPO", DefaultGitHubRepo),
		GitHubToken:       get("GITHUB_TOKEN", ""),
		UpdateCheck:       get("UPDATE_CHECK", "true") != "false",
	}
	if cfg.DatabaseURL == "" {
		return cfg, errors.New("DATABASE_URL is required")
	}
	var err error
	if cfg.MasterKey, err = key32(get("MASTER_KEY", "")); err != nil {
		return cfg, fmt.Errorf("MASTER_KEY: %w", err)
	}
	if cfg.SessionSecret, err = key32(get("SESSION_SECRET", "")); err != nil {
		return cfg, fmt.Errorf("SESSION_SECRET: %w", err)
	}
	if cfg.MasterKeyVersion, err = strconv.Atoi(get("MASTER_KEY_VERSION", "1")); err != nil || cfg.MasterKeyVersion < 1 {
		return cfg, errors.New("MASTER_KEY_VERSION must be a positive integer")
	}
	for v := 1; v < cfg.MasterKeyVersion; v++ {
		if raw := getenv(fmt.Sprintf("MASTER_KEY_V%d", v)); raw != "" {
			k, err := key32(raw)
			if err != nil {
				return cfg, fmt.Errorf("MASTER_KEY_V%d: %w", v, err)
			}
			cfg.OldMasterKeys[v] = k
		}
	}
	if cfg.ApplyInterval, err = strconv.Atoi(get("APPLY_INTERVAL", "45")); err != nil {
		return cfg, errors.New("APPLY_INTERVAL must be integer seconds")
	}
	if cfg.OfflineAfter, err = strconv.Atoi(get("OFFLINE_AFTER", "90")); err != nil {
		return cfg, errors.New("OFFLINE_AFTER must be integer seconds")
	}
	if cfg.NodeDriver != "gateway" && cfg.NodeDriver != "mock" {
		return cfg, errors.New("NODE_DRIVER must be gateway or mock")
	}
	if cfg.NodeDriver == "gateway" && cfg.MetricsToken == "" {
		return cfg, errors.New("METRICS_TOKEN is required when NODE_DRIVER=gateway (set it to a random secret; /metrics is served on the public domain)")
	}
	if !reCommit.MatchString(cfg.TProxyCommit) {
		return cfg, errors.New("TPROXY_COMMIT must be a git commit sha (7-40 lowercase hex characters)")
	}
	if !reSemver.MatchString(cfg.TelemtVersion) {
		return cfg, errors.New("TELEMT_VERSION must be a release version like 3.5.7")
	}
	if !reRepo.MatchString(cfg.GitHubRepo) {
		return cfg, errors.New("GITHUB_REPO must be an owner/name slug like greenpandorik/tgproxy-panel")
	}
	if cfg.TelemtSHA256 != "" && !reSHA256.MatchString(cfg.TelemtSHA256) {
		return cfg, errors.New("TELEMT_SHA256_X86_64 must be the 64 hex characters of the sha256 of telemt-x86_64-linux-gnu.tar.gz")
	}
	if cfg.NodeDriver == "gateway" && cfg.TelemtSHA256 == "" {
		return cfg, errors.New("TELEMT_SHA256_X86_64 is required when NODE_DRIVER=gateway (sha256 of the telemt " + cfg.TelemtVersion + " release asset telemt-x86_64-linux-gnu.tar.gz; the node install script verifies the download against it)")
	}
	if (cfg.ProbeToken != "" || len(cfg.ProbeLocations) > 0) && (len(cfg.ProbeToken) < 32 || len(cfg.ProbeLocations) == 0) {
		return cfg, errors.New("PROBE_TOKEN requires at least 32 characters and PROBE_LOCATIONS")
	}
	for _, loc := range cfg.ProbeLocations {
		if !regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`).MatchString(loc) {
			return cfg, errors.New("invalid PROBE_LOCATIONS entry")
		}
	}
	if cfg.BackupRecipient != "" {
		if _, err := backup.ParseRecipient(cfg.BackupRecipient); err != nil {
			return cfg, errors.New("BACKUP_AGE_RECIPIENT must be one public age recipient (hybrid or X25519)")
		}
	}
	if cfg.BackupUploadURL != "" && cfg.BackupRecipient == "" {
		return cfg, errors.New("BACKUP_UPLOAD_URL requires BACKUP_AGE_RECIPIENT")
	}
	for _, endpoint := range []string{cfg.BackupUploadURL, cfg.AlertWebhookURL} {
		if endpoint == "" {
			continue
		}
		u, err := url.Parse(endpoint)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return cfg, errors.New("backup and alert endpoints require HTTPS URLs without credentials, query or fragment")
		}
	}
	if cfg.AlertWebhookURL != "" && len(cfg.AlertWebhookSecret) < 32 {
		return cfg, errors.New("ALERT_WEBHOOK_SECRET requires at least 32 characters")
	}
	return cfg, nil
}

var reCommit = regexp.MustCompile(`^[0-9a-f]{7,40}$`)

var (
	reSemver = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
	reSHA256 = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

var reRepo = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)

func key32(b64 string) ([]byte, error) {
	if b64 == "" {
		return nil, errors.New("required (base64 of 32 random bytes)")
	}
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, errors.New("must be standard base64")
	}
	if len(raw) != 32 {
		return nil, fmt.Errorf("must decode to 32 bytes, got %d", len(raw))
	}
	return raw, nil
}
