// Package telemt is a client for the telemt Control API (docs: Architecture/API/API.md).
package telemt

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DefaultMetricsURL is telemt's Prometheus listener from the node template ([server] metrics_listen).
const DefaultMetricsURL = "http://127.0.0.1:9090/metrics"

// maxResponseBytes caps a single API response. /metrics is the largest realistic body.
const maxResponseBytes = 8 << 20

// Client talks to one node's telemt control API.
type Client struct {
	BaseURL    string
	AuthHeader string
	// MetricsURL is the Prometheus endpoint used by Metrics; it is not part of the /v1 API.
	MetricsURL string
	HTTP       *http.Client

	mu              sync.Mutex
	runtimeInstance string
}

// New returns a client for baseURL (e.g.
func New(baseURL, authHeader string) *Client {
	return &Client{
		BaseURL:    strings.TrimRight(baseURL, "/"),
		AuthHeader: authHeader,
		MetricsURL: DefaultMetricsURL,
		HTTP:       &http.Client{Timeout: 10 * time.Second},
	}
}

func (c *Client) httpc() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return http.DefaultClient
}

// do performs one API call and unwraps the envelope into out, returning the config revision.
func (c *Client) do(ctx context.Context, method, path string, body, out any) (string, error) {
	return c.doIfMatch(ctx, method, path, body, out, "")
}

func (c *Client) doIfMatch(ctx context.Context, method, path string, body, out any, revision string) (string, error) {
	var rdr io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return "", err
		}
		rdr = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, rdr)
	if err != nil {
		return "", err
	}
	if c.AuthHeader != "" {
		req.Header.Set("Authorization", c.AuthHeader)
	}
	if revision != "" {
		req.Header.Set("If-Match", revision)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpc().Do(req)
	if err != nil {
		return "", fmt.Errorf("telemt %s %s: %w", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return "", fmt.Errorf("telemt %s %s: %w", method, path, err)
	}

	var env envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		// A non-envelope body (proxy error page, plain text) is only meaningful as a status.
		if resp.StatusCode >= 400 {
			return "", &APIError{Status: resp.StatusCode, Code: "unexpected_response", Message: http.StatusText(resp.StatusCode)}
		}
		return "", fmt.Errorf("telemt %s %s: invalid response body", method, path)
	}
	if !env.OK {
		e := &APIError{Status: resp.StatusCode, Code: "unexpected_response", Message: http.StatusText(resp.StatusCode)}
		if env.Error != nil {
			e.Code, e.Message = env.Error.Code, env.Error.Message
		}
		return "", e
	}
	if out != nil && len(env.Data) > 0 {
		if err := json.Unmarshal(env.Data, out); err != nil {
			return env.Revision, fmt.Errorf("telemt %s %s: decode data: %w", method, path, err)
		}
	}
	return env.Revision, nil
}

func userPath(username string, suffix ...string) string {
	p := "/v1/users/" + url.PathEscape(username)
	if len(suffix) > 0 {
		p += "/" + suffix[0]
	}
	return p
}

func (c *Client) Health(ctx context.Context) (HealthData, error) {
	var out HealthData
	_, err := c.do(ctx, http.MethodGet, "/v1/health", nil, &out)
	return out, err
}

// Ready reports readiness.
func (c *Client) Ready(ctx context.Context) (ReadyData, error) {
	var out ReadyData
	_, err := c.do(ctx, http.MethodGet, "/v1/health/ready", nil, &out)
	return out, err
}

func (c *Client) SystemInfo(ctx context.Context) (SystemInfo, error) {
	var out SystemInfo
	_, err := c.do(ctx, http.MethodGet, "/v1/system/info", nil, &out)
	return out, err
}

// ListUsers returns the configured users sorted by username.
func (c *Client) ListUsers(ctx context.Context) ([]User, error) {
	var out []User
	_, err := c.do(ctx, http.MethodGet, "/v1/users", nil, &out)
	return out, err
}

// CreateUser creates a user; the returned User carries the effective secret.
func (c *Client) CreateUser(ctx context.Context, req CreateUserRequest) (User, error) {
	var out createUserResponse
	if _, err := c.do(ctx, http.MethodPost, "/v1/users", req, &out); err != nil {
		return User{}, err
	}
	u := out.User
	u.Secret = out.Secret
	return u, nil
}

func (c *Client) PatchUser(ctx context.Context, username string, req PatchUserRequest) (User, error) {
	var out User
	_, err := c.do(ctx, http.MethodPatch, userPath(username), req, &out)
	return out, err
}

func (c *Client) DeleteUser(ctx context.Context, username string) error {
	_, err := c.do(ctx, http.MethodDelete, userPath(username), nil, nil)
	return err
}

func (c *Client) RotateSecret(ctx context.Context, username, secret string) (User, error) {
	var body any
	if secret != "" {
		body = map[string]string{"secret": secret}
	}
	var out createUserResponse
	if _, err := c.do(ctx, http.MethodPost, userPath(username, "rotate-secret"), body, &out); err != nil {
		return User{}, err
	}
	u := out.User
	u.Secret = out.Secret
	return u, nil
}

func (c *Client) Enable(ctx context.Context, username string) (User, error) {
	var out User
	_, err := c.do(ctx, http.MethodPost, userPath(username, "enable"), nil, &out)
	return out, err
}

func (c *Client) Disable(ctx context.Context, username string) (User, error) {
	var out User
	_, err := c.do(ctx, http.MethodPost, userPath(username, "disable"), nil, &out)
	return out, err
}

// ResetQuota zeroes the user's consumed data quota; the configured quota itself is unchanged.
func (c *Client) ResetQuota(ctx context.Context, username string) error {
	_, err := c.do(ctx, http.MethodPost, userPath(username, "reset-quota"), nil, nil)
	return err
}

// GetConfig returns the editable config sections (never `access`) and the current revision.
func (c *Client) GetConfig(ctx context.Context) (map[string]any, string, error) {
	out := map[string]any{}
	rev, err := c.do(ctx, http.MethodGet, "/v1/config", nil, &out)
	if err != nil {
		return nil, "", err
	}
	return out, rev, nil
}

// PatchConfig applies a sparse patch.
func (c *Client) PatchConfig(ctx context.Context, patch map[string]any, reload bool) (PatchConfigResult, error) {
	path := "/v1/config"
	if reload {
		path += "?reload=drain&timeout_secs=" + strconv.Itoa(ReloadDrainSecs)
	}
	var out PatchConfigResult
	_, err := c.do(ctx, http.MethodPatch, path, patch, &out)
	return out, err
}

// PatchConfigAtRevision applies a patch without reload only to the config
// read by the caller. A concurrent change is reported as revision_conflict.
func (c *Client) PatchConfigAtRevision(ctx context.Context, patch map[string]any, revision string) (PatchConfigResult, error) {
	var out PatchConfigResult
	if strings.TrimSpace(revision) == "" || strings.TrimSpace(revision) == "*" {
		return out, fmt.Errorf("telemt: missing configuration revision")
	}
	_, err := c.doIfMatch(ctx, http.MethodPatch, "/v1/config", patch, &out, revision)
	return out, err
}

// ReloadDrainSecs is how long telemt lets the previous generation's sessions finish.
const ReloadDrainSecs = 30

// Reload asks telemt to activate a new runtime generation from the on-disk config.
func (c *Client) Reload(ctx context.Context, req ReloadRequest) (ReloadAccepted, error) {
	if req.Mode == "" {
		req.Mode, req.TimeoutSecs = "drain", ReloadDrainSecs
	}
	var out ReloadAccepted
	_, err := c.do(ctx, http.MethodPost, "/v1/system/reload", req, &out)
	return out, err
}

func (c *Client) ReloadStatus(ctx context.Context, id int64) (ReloadStatusData, error) {
	var out ReloadStatusData
	_, err := c.do(ctx, http.MethodGet, "/v1/system/reload/"+strconv.FormatInt(id, 10), nil, &out)
	return out, err
}

func (c *Client) ConnectionsSummary(ctx context.Context) (ConnectionsSummary, error) {
	var out ConnectionsSummary
	_, err := c.do(ctx, http.MethodGet, "/v1/runtime/connections/summary", nil, &out)
	return out, err
}

func (c *Client) UpstreamsStats(ctx context.Context) (UpstreamsStats, error) {
	var out UpstreamsStats
	_, err := c.do(ctx, http.MethodGet, "/v1/stats/upstreams", nil, &out)
	return out, err
}

// Metrics fetches the Prometheus exposition text from the metrics listener.
func (c *Client) Metrics(ctx context.Context) (string, error) {
	target := c.MetricsURL
	if target == "" {
		target = DefaultMetricsURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return "", err
	}
	resp, err := c.httpc().Do(req)
	if err != nil {
		return "", fmt.Errorf("telemt metrics: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return "", fmt.Errorf("telemt metrics: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return "", &APIError{Status: resp.StatusCode, Code: "metrics_unavailable", Message: http.StatusText(resp.StatusCode)}
	}
	return string(raw), nil
}
