package api_test

import (
	"io"
	"strings"
	"testing"

	"tgwebproxy/internal/api/apitest"
	"tgwebproxy/internal/config"
	"tgwebproxy/internal/version"
)

type publicStatusResp struct {
	Version      string `json:"version"`
	NodesTotal   int    `json:"nodes_total"`
	NodesOnline  int    `json:"nodes_online"`
	NodesPending int    `json:"nodes_pending"`
	RelayCommit  string `json:"relay_commit"`
}

// The fleet's size, its health and the running version are the operator's business. The login
// page no longer shows them, and an anonymous caller cannot read them either: the address of a
// panel reaches people it was not meant for, and this is the answer they would have got.
func TestStatusRequiresASession(t *testing.T) {
	h := apitest.New(t)
	h.CreateAdmin("root", "pass-123456", "owner")
	owner := h.Login("root", "pass-123456")
	node, _ := createNode(t, owner, "ams1.example.test")
	// Registration marks the node offline before its first heartbeat arrives.
	if _, err := h.Store.Pool.Exec(t.Context(), `UPDATE nodes SET status='offline' WHERE id=$1`, node.ID); err != nil {
		t.Fatal(err)
	}
	createNode(t, owner, "fra1.example.test")

	if resp := h.Anonymous().Get("/api/v1/status/public"); resp.StatusCode != 401 {
		t.Fatalf("anonymous status: %d, want 401", resp.StatusCode)
	}

	resp := owner.Get("/api/v1/status/public")
	if resp.StatusCode != 200 {
		t.Fatalf("signed-in status: %d", resp.StatusCode)
	}
	// A shared cache between the panel and the browser must not keep this and serve it on.
	if cc := resp.Header.Get("Cache-Control"); !strings.HasPrefix(cc, "private") {
		t.Fatalf("Cache-Control = %q, want it private", cc)
	}
	var got publicStatusResp
	owner.JSON(resp, &got)

	if got.Version != version.Version {
		t.Fatalf("version = %q, want %q", got.Version, version.Version)
	}
	if got.NodesTotal != 2 {
		t.Fatalf("nodes_total = %d, want 2", got.NodesTotal)
	}
	// Neither the registered nor the unregistered node has reported yet.
	if got.NodesPending != 2 {
		t.Fatalf("nodes_pending = %d, want 2", got.NodesPending)
	}
	if got.NodesOnline != 0 {
		t.Fatalf("nodes_online = %d, want 0", got.NodesOnline)
	}
	if want := config.DefaultTProxyCommit[:7]; got.RelayCommit != want {
		t.Fatalf("relay_commit = %q, want the 7-char short form %q", got.RelayCommit, want)
	}
}

func TestPublicStatusLeaksNoHostnames(t *testing.T) {
	h := apitest.New(t)
	h.CreateAdmin("root", "pass-123456", "owner")
	owner := h.Login("root", "pass-123456")
	node, _ := createNode(t, owner, "secret-host.example.test")

	resp := owner.Get("/api/v1/status/public")
	if resp.StatusCode != 200 {
		t.Fatalf("signed-in status: %d", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	for _, secret := range []string{node.Hostname, node.Name, node.ID.String()} {
		if strings.Contains(string(body), secret) {
			t.Fatalf("public status leaked %q: %s", secret, body)
		}
	}
}
