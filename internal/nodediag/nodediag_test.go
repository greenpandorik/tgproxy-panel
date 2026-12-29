package nodediag

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"tgwebproxy/internal/domain"
	"tgwebproxy/internal/nodecheck"
	"tgwebproxy/internal/nodedriver"
	"tgwebproxy/internal/telemt"
)

const webMetricsText = `# TYPE telemt_web_carrier_selections_total counter
telemt_web_carrier_selections_total{carrier="https",disposition="learned"} 12
# TYPE telemt_web_carrier_reported_failures_total counter
telemt_web_carrier_reported_failures_total{carrier="https",phase="dial",reason="timeout"} 0
# TYPE telemt_web_rejections_total counter
telemt_web_rejections_total{reason="quota"} 0
telemt_tls_front_profile_domains{status="configured"} 1
telemt_tls_front_profile_domains{status="emitted"} 1
telemt_tls_front_profile_domains{status="suppressed"} 0
telemt_handshake_failures_by_class_total{class="timeout"} 0
`

type fakeNode struct {
	online     bool
	health     nodedriver.HealthReport
	healthErr  error
	metrics    string
	metricsErr error
}

func (f fakeNode) Online(uuid.UUID) bool { return f.online }

func (f fakeNode) Health(context.Context, uuid.UUID) (nodedriver.HealthReport, error) {
	return f.health, f.healthErr
}

func (f fakeNode) Metrics(context.Context, uuid.UUID) (string, error) {
	return f.metrics, f.metricsErr
}

type fakeResolver struct {
	addrs []net.IPAddr
	err   error
}

func (f fakeResolver) LookupIPAddr(context.Context, string) ([]net.IPAddr, error) {
	return f.addrs, f.err
}

func healthyHealth() nodedriver.HealthReport {
	yes := true
	return nodedriver.HealthReport{
		RelayActive: true, MTProxyActive: true, CaddyActive: true, Healthz: true, Readyz: true,
		TProxyVersion: "telemt 3.5.7", UpstreamHealthy: true, EffectiveLatencyMs: 42,
		ConnectSuccessTotal: 100, DcDataAvailable: true,
		DCs:          []nodedriver.DcLatency{{DC: 1, LatencyMs: 40, Known: true}, {DC: 2, LatencyMs: 45, Known: true}},
		Capabilities: nodedriver.TelemtCapabilities{telemt.CapTLSEmulation: &yes},
	}
}

// frontServer is a TLS front that negotiates HTTP/2 and serves a decoy page, reachable on 443
// and on the Fake-TLS port.
func frontServer(t *testing.T) (*httptest.Server, *nodecheck.Checker) {
	t.Helper()
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("a decoy page"))
	}))
	srv.TLS = &tls.Config{NextProtos: []string{"h2", "http/1.1"}}
	srv.StartTLS()
	t.Cleanup(srv.Close)

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	dial := func(_ context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		if host != "example.com" && host != "5.6.7.8" {
			return nil, fmt.Errorf("unexpected dial host %q", host)
		}
		switch port {
		case "443", "8443":
			return net.Dial(network, srv.Listener.Addr().String())
		default:
			return nil, fmt.Errorf("unexpected dial port %q", port)
		}
	}
	checker := &nodecheck.Checker{
		Resolver:  fakeResolver{addrs: []net.IPAddr{{IP: net.ParseIP("5.6.7.8")}}},
		Dial:      dial,
		TLSConfig: &tls.Config{RootCAs: pool},
		Timeout:   3 * time.Second,
	}
	return srv, checker
}

func telemtTarget() Target {
	return Target{
		NodeID: uuid.New(), Hostname: "example.com", PublicIP: "5.6.7.8",
		TLSDomain: "example.com", ClassicPort: 8443, Telemt: true,
	}
}

func TestUpstreamLatencyGradesAndFreshness(t *testing.T) {
	for _, tc := range []struct {
		ms   float64
		age  int64
		want domain.CheckStatus
	}{
		{0, 0, domain.CheckNotAvailable},
		{149.9, 0, domain.CheckOK},
		{150, 120, domain.CheckWarn},
		{399.9, 0, domain.CheckWarn},
		{400, 0, domain.CheckFail},
		{1001, 120, domain.CheckFail},
		{500, 121, domain.CheckNotAvailable},
		{40, 180, domain.CheckNotAvailable},
	} {
		h := healthyHealth()
		h.EffectiveLatencyMs = tc.ms
		h.UpstreamLastCheckAgeSecs = tc.age
		g := telegramGroup(nodeFacts{configured: true, online: true, health: h})
		run := domain.DiagnosticsRun{Groups: []domain.DiagnosticGroup{g}}
		c := checkIn(t, run, domain.GroupTelegram, "upstream_latency")
		if c.Status != tc.want {
			t.Errorf("%v ms at age %ds: got %s, want %s", tc.ms, tc.age, c.Status, tc.want)
		}
	}
}

func checkIn(t *testing.T, run domain.DiagnosticsRun, group, key string) domain.DiagnosticCheck {
	t.Helper()
	for _, g := range run.Groups {
		if g.Key != group {
			continue
		}
		for _, c := range g.Checks {
			if c.Key == key {
				return c
			}
		}
		t.Fatalf("group %q has no check %q: %+v", group, key, g.Checks)
	}
	t.Fatalf("run has no group %q", group)
	return domain.DiagnosticCheck{}
}

func detailOf(c domain.DiagnosticCheck) string {
	if c.Detail == nil {
		return ""
	}
	return *c.Detail
}

func countByStatus(run domain.DiagnosticsRun) map[domain.CheckStatus]int {
	out := map[domain.CheckStatus]int{}
	for _, g := range run.Groups {
		for _, c := range g.Checks {
			out[c.Status]++
		}
	}
	return out
}

func TestRunHealthyNode(t *testing.T) {
	_, checker := frontServer(t)
	e := &Engine{
		Checker: checker,
		Node:    fakeNode{online: true, health: healthyHealth(), metrics: webMetricsText},
		Timeout: 10 * time.Second,
	}
	run := e.Run(t.Context(), telemtTarget(), domain.TriggerManual)

	if run.Status != domain.DiagnosticsHealthy {
		t.Fatalf("status = %q, want healthy: %+v", run.Status, run.Groups)
	}
	if run.Trigger != domain.TriggerManual || run.FinishedAt == nil {
		t.Fatalf("run = %+v", run)
	}
	counts := countByStatus(run)
	if counts[domain.CheckFail] != 0 || counts[domain.CheckWarn] != 0 {
		for _, g := range run.Groups {
			for _, c := range g.Checks {
				if c.Status == domain.CheckFail || c.Status == domain.CheckWarn {
					t.Errorf("%s/%s = %s (%s)", g.Key, c.Key, c.Status, detailOf(c))
				}
			}
		}
		t.Fatalf("a healthy node must not fail or warn")
	}
	wantGroups := []string{
		domain.GroupDNS, domain.GroupTransport, domain.GroupReverseProxy,
		domain.GroupWebTransport, domain.GroupTelemt, domain.GroupTelegram,
	}
	for i, key := range wantGroups {
		if run.Groups[i].Key != key {
			t.Fatalf("group[%d] = %q, want %q", i, run.Groups[i].Key, key)
		}
	}
	for _, want := range []struct{ group, key string }{
		{domain.GroupDNS, "a_record"},
		{domain.GroupDNS, "public_ip_match"},
		{domain.GroupTransport, "tcp_443"},
		{domain.GroupTransport, "tls_handshake"},
		{domain.GroupTransport, "certificate"},
		{domain.GroupTransport, "certificate_expiry"},
		{domain.GroupTransport, "fake_tls_listener"},
		{domain.GroupReverseProxy, "https_response"},
		{domain.GroupReverseProxy, "decoy_site"},
		{domain.GroupReverseProxy, "caddy_service"},
		{domain.GroupWebTransport, "http2"},
		{domain.GroupWebTransport, "web_upstream"},
		{domain.GroupTelemt, "control_api"},
		{domain.GroupTelemt, "readiness"},
		{domain.GroupTelemt, "tls_emulation"},
		{domain.GroupTelemt, "tls_front_cache"},
		{domain.GroupTelemt, "tls_front_errors"},
		{domain.GroupTelegram, "upstream_health"},
		{domain.GroupTelegram, "datacenters"},
	} {
		if c := checkIn(t, run, want.group, want.key); c.Status != domain.CheckOK {
			t.Errorf("%s/%s = %s (%s), want ok", want.group, want.key, c.Status, detailOf(c))
		}
	}
	if h2 := checkIn(t, run, domain.GroupWebTransport, "http2"); h2.Value == nil || *h2.Value != "h2" {
		t.Fatalf("http2 = %+v, want the negotiated h2", h2)
	}
}

func TestTLSFrontCacheFailureIsVisible(t *testing.T) {
	_, checker := frontServer(t)
	metrics := strings.Replace(webMetricsText, `telemt_tls_front_profile_domains{status="emitted"} 1`, `telemt_tls_front_profile_domains{status="emitted"} 0`, 1)
	e := &Engine{Checker: checker, Node: fakeNode{online: true, health: healthyHealth(), metrics: metrics}, Timeout: 10 * time.Second}
	run := e.Run(t.Context(), telemtTarget(), domain.TriggerManual)
	if c := checkIn(t, run, domain.GroupTelemt, "tls_emulation"); c.Status != domain.CheckFail {
		t.Fatalf("tls_emulation = %+v, want fail", c)
	}
	if c := checkIn(t, run, domain.GroupTelemt, "tls_front_cache"); c.Status != domain.CheckFail {
		t.Fatalf("tls_front_cache = %+v, want fail", c)
	}
}

// A node the panel cannot reach reports what it could not check, not a wall of failures.
func TestRunUnreachableNodeIsNotAllFailures(t *testing.T) {
	e := &Engine{
		Checker: &nodecheck.Checker{
			Resolver: fakeResolver{addrs: []net.IPAddr{{IP: net.ParseIP("5.6.7.8")}}},
			Dial: func(context.Context, string, string) (net.Conn, error) {
				return nil, errors.New("connection refused")
			},
			Timeout: time.Second,
		},
		Node:    fakeNode{online: false},
		Timeout: 10 * time.Second,
	}
	run := e.Run(t.Context(), telemtTarget(), domain.TriggerManual)

	if run.Status != domain.DiagnosticsOffline {
		t.Fatalf("status = %q, want offline: %+v", run.Status, run.Groups)
	}
	counts := countByStatus(run)
	if counts[domain.CheckNotAvailable] < counts[domain.CheckFail] {
		t.Fatalf("an unreachable node should mostly be not_available, got %v", counts)
	}
	// The three reachability checks are the only failures; everything downstream is unknown.
	if got := counts[domain.CheckFail]; got != 3 {
		t.Fatalf("failures = %d, want the three reachability checks: %v", got, counts)
	}
	if c := checkIn(t, run, domain.GroupTransport, "tcp_443"); c.Status != domain.CheckFail {
		t.Fatalf("tcp_443 = %+v, want fail", c)
	}
	if c := checkIn(t, run, domain.GroupTelemt, "agent_link"); c.Status != domain.CheckFail {
		t.Fatalf("agent_link = %+v, want fail", c)
	}
	for _, key := range []string{"tls_handshake", "certificate", "certificate_expiry", "fake_tls_listener"} {
		if c := checkIn(t, run, domain.GroupTransport, key); c.Status != domain.CheckNotAvailable {
			t.Errorf("%s = %s, want not_available", key, c.Status)
		}
	}
}

// telemt not answering is not the same as telemt being broken.
func TestTelemtUnreachableIsNotAvailable(t *testing.T) {
	_, checker := frontServer(t)
	e := &Engine{
		Checker: checker,
		Node:    fakeNode{online: true, healthErr: errors.New("stream closed"), metricsErr: errors.New("stream closed")},
		Timeout: 10 * time.Second,
	}
	run := e.Run(t.Context(), telemtTarget(), domain.TriggerManual)

	for _, key := range []string{"service", "control_api", "readiness", "build"} {
		c := checkIn(t, run, domain.GroupTelemt, key)
		if c.Status != domain.CheckNotAvailable {
			t.Errorf("telemt/%s = %s, want not_available", key, c.Status)
		}
		if !strings.Contains(detailOf(c), "stream closed") {
			t.Errorf("telemt/%s detail = %q, want the reason it could not be read", key, detailOf(c))
		}
	}
	for _, key := range []string{"upstream_health", "upstream_latency", "datacenters", "connect_attempts"} {
		if c := checkIn(t, run, domain.GroupTelegram, key); c.Status != domain.CheckNotAvailable {
			t.Errorf("telegram/%s = %s, want not_available", key, c.Status)
		}
	}
	for _, key := range []string{"carrier_selections", "carrier_failures", "web_rejections", "web_upstream"} {
		if c := checkIn(t, run, domain.GroupWebTransport, key); c.Status != domain.CheckNotAvailable {
			t.Errorf("web_transport/%s = %s, want not_available", key, c.Status)
		}
	}
	// The public side still answered, so the run is not offline and the front's checks stand.
	if run.Status == domain.DiagnosticsOffline {
		t.Fatalf("a reachable front must not be reported offline: %+v", run)
	}
	if c := checkIn(t, run, domain.GroupTransport, "tcp_443"); c.Status != domain.CheckOK {
		t.Fatalf("tcp_443 = %+v, want ok", c)
	}
}

// The panel counts only the checks it ran: "n / n passed" never hides a skipped one.
func TestTallyExcludesNotAvailable(t *testing.T) {
	_, checker := frontServer(t)
	e := &Engine{
		Checker: checker,
		Node:    fakeNode{online: false},
		Timeout: 10 * time.Second,
	}
	run := e.Run(t.Context(), telemtTarget(), domain.TriggerManual)

	counts := countByStatus(run)
	if counts[domain.CheckNotAvailable] == 0 {
		t.Fatal("this run must contain not_available checks to be worth counting")
	}
	if run.NotRun != counts[domain.CheckNotAvailable] {
		t.Fatalf("not_run = %d, want %d", run.NotRun, counts[domain.CheckNotAvailable])
	}
	ran := counts[domain.CheckOK] + counts[domain.CheckWarn] + counts[domain.CheckFail]
	if run.Total != ran {
		t.Fatalf("total = %d, want %d (not_available excluded)", run.Total, ran)
	}
	if run.Passed != counts[domain.CheckOK] {
		t.Fatalf("passed = %d, want %d", run.Passed, counts[domain.CheckOK])
	}
}

// A metric family that never appeared is absent, not zero.
func TestAbsentMetricFamiliesAreNotAvailable(t *testing.T) {
	_, checker := frontServer(t)
	e := &Engine{
		Checker: checker,
		Node:    fakeNode{online: true, health: healthyHealth(), metrics: "telemt_uptime_seconds 12\n"},
		Timeout: 10 * time.Second,
	}
	run := e.Run(t.Context(), telemtTarget(), domain.TriggerManual)

	for _, key := range []string{"carrier_selections", "carrier_failures", "web_rejections"} {
		if c := checkIn(t, run, domain.GroupWebTransport, key); c.Status != domain.CheckNotAvailable {
			t.Errorf("web_transport/%s = %s (%s), want not_available", key, c.Status, detailOf(c))
		}
	}
	if c := checkIn(t, run, domain.GroupWebTransport, "web_upstream"); c.Status != domain.CheckOK {
		t.Fatalf("web_upstream = %+v, want ok", c)
	}
}

// A hostname pointing at another machine is a fault the panel can prove.
func TestPublicIPMismatchFails(t *testing.T) {
	_, checker := frontServer(t)
	target := telemtTarget()
	target.PublicIP = "9.9.9.9"
	e := &Engine{Checker: checker, Node: fakeNode{online: true, health: healthyHealth()}, Timeout: 10 * time.Second}
	run := e.Run(t.Context(), target, domain.TriggerManual)

	c := checkIn(t, run, domain.GroupDNS, "public_ip_match")
	if c.Status != domain.CheckFail || !strings.Contains(detailOf(c), "9.9.9.9") {
		t.Fatalf("public_ip_match = %+v (%s), want a failure naming the node's IP", c, detailOf(c))
	}
	if run.Status != domain.DiagnosticsDegraded {
		t.Fatalf("status = %q, want degraded", run.Status)
	}
}

func TestRunStaysInsideItsBudget(t *testing.T) {
	e := &Engine{
		Checker: &nodecheck.Checker{
			Resolver: fakeResolver{addrs: []net.IPAddr{{IP: net.ParseIP("5.6.7.8")}}},
			Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
				<-ctx.Done()
				return nil, ctx.Err()
			},
			Timeout: 30 * time.Second,
		},
		Node:    fakeNode{online: true, health: healthyHealth(), metrics: webMetricsText},
		Timeout: 700 * time.Millisecond,
	}
	start := time.Now()
	run := e.Run(context.Background(), telemtTarget(), domain.TriggerManual)
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("the pass took %v; it must divide its own 700ms budget", elapsed)
	}
	if len(run.Groups) != 7 {
		t.Fatalf("a timed-out pass still reports every group, got %d", len(run.Groups))
	}
}

// A public port collects connections that open and close without sending a byte: scanners, uptime
// probes, clients whose network dropped. telemt counts each as a handshake failure, the counter
// never resets, and warning on it would paint every long-running node yellow for doing nothing
// wrong. Only a class where the peer actually said something is worth the operator's attention.
func TestSilentConnectionsAreNotAHandshakeProblem(t *testing.T) {
	_, checker := frontServer(t)
	silence := strings.Replace(webMetricsText,
		`telemt_handshake_failures_by_class_total{class="timeout"} 0`,
		`telemt_handshake_failures_by_class_total{class="expected_64_got_0_connection_reset"} 918
telemt_handshake_failures_by_class_total{class="expected_64_got_0_unexpected_eof"} 204`, 1)

	e := &Engine{Checker: checker, Node: fakeNode{online: true, health: healthyHealth(), metrics: silence}, Timeout: 10 * time.Second}
	c := checkIn(t, e.Run(t.Context(), telemtTarget(), domain.TriggerManual), domain.GroupTelemt, "tls_front_errors")
	if c.Status != domain.CheckOK {
		t.Fatalf("tls_front_errors = %+v, want ok: nothing reached the handshake", c)
	}
	if c.Value == nil || *c.Value != "0" || c.Detail == nil || !strings.Contains(*c.Detail, "1122") {
		t.Fatalf("check = %+v, want nothing worth reading and the total still named", c)
	}

	real := strings.Replace(silence,
		`telemt_handshake_failures_by_class_total{class="expected_64_got_0_unexpected_eof"} 204`,
		`telemt_handshake_failures_by_class_total{class="bad_padding"} 40`, 1)
	e = &Engine{Checker: checker, Node: fakeNode{online: true, health: healthyHealth(), metrics: real}, Timeout: 10 * time.Second}
	c = checkIn(t, e.Run(t.Context(), telemtTarget(), domain.TriggerManual), domain.GroupTelemt, "tls_front_errors")
	if c.Status != domain.CheckWarn {
		t.Fatalf("tls_front_errors = %+v, want warn: a peer sent something telemt refused", c)
	}
	detail := ""
	if c.Detail != nil {
		detail = *c.Detail
	}
	if !strings.Contains(detail, "bad_padding") || strings.Contains(detail, "got_0") {
		t.Fatalf("detail = %q, want only the class worth reading", detail)
	}
}

func TestHandshakeTimeoutsAreJudgedAgainstWhatTheNodeAccepted(t *testing.T) {
	_, checker := frontServer(t)
	metrics := func(timeouts string) string {
		return strings.Replace(webMetricsText,
			`telemt_handshake_failures_by_class_total{class="timeout"} 0`,
			`telemt_handshake_failures_by_class_total{class="timeout"} `+timeouts+`
telemt_handshake_failures_by_class_total{class="expected_64_got_0_unexpected_eof"} 246
telemt_connections_total 8460`, 1)
	}
	run := func(m string) domain.DiagnosticCheck {
		e := &Engine{Checker: checker, Node: fakeNode{online: true, health: healthyHealth(), metrics: m}, Timeout: 10 * time.Second}
		return checkIn(t, e.Run(t.Context(), telemtTarget(), domain.TriggerManual), domain.GroupTelemt, "tls_front_errors")
	}

	c := run(metrics("8"))
	if c.Status != domain.CheckOK || c.Value == nil || *c.Value != "8" {
		t.Fatalf("8 timeouts in 8460 connections = %+v, want ok with the 8 still reported", c)
	}
	if c.Detail == nil || !strings.Contains(*c.Detail, "timeout: 8") || !strings.Contains(*c.Detail, "8460") {
		t.Fatalf("detail = %v, want the class, its count and the connections it is measured against", c.Detail)
	}

	c = run(metrics("300"))
	if c.Status != domain.CheckWarn || c.Value == nil || *c.Value != "300" {
		t.Fatalf("300 timeouts in 8460 connections = %+v, want warn", c)
	}
}

func TestOnlyGrowingCountersAreLifetimeCounters(t *testing.T) {
	for _, key := range []string{"tls_front_errors", "carrier_failures", "web_rejections"} {
		if !LifetimeCounter(key) {
			t.Errorf("%s is a telemt counter that only grows", key)
		}
	}
	for _, key := range []string{"connect_attempts", "certificate_expiry", "upstream_latency"} {
		if LifetimeCounter(key) {
			t.Errorf("%s describes the current state, not a lifetime total", key)
		}
	}
}

func TestWebRejectionsNameOnlyReasonsThatHappened(t *testing.T) {
	check := webRejections(telemt.WebMetrics{Rejections: telemt.LabelCounters{Present: true, Values: map[string]float64{
		"quota": 0, "body_reader_capacity": 5, "rate": 0,
	}}})
	if check.Status != domain.CheckWarn || check.Detail == nil || *check.Detail != "rejection reasons: body_reader_capacity" {
		t.Fatalf("got %s %v", check.Status, check.Detail)
	}
}
