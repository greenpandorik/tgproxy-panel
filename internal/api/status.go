package api

import (
	"net/http"
	"sync"
	"time"

	"tgwebproxy/internal/updates"
	"tgwebproxy/internal/version"
)

// publicStatusTTL caps how often a caller can make the panel count nodes.
const publicStatusTTL = 10 * time.Second

// relayCommitShort is how many characters of the pinned MTProxy commit the public status shows.
const relayCommitShort = 7

// publicStatus is the session-protected overview of the deployment.
type publicStatus struct {
	Version      string `json:"version"`
	NodesTotal   int    `json:"nodes_total"`
	NodesOnline  int    `json:"nodes_online"`
	NodesPending int    `json:"nodes_pending"`
	RelayCommit  string `json:"relay_commit"`
}

type publicStatusCache struct {
	mu       sync.Mutex
	body     publicStatus
	cachedAt time.Time
}

func (s *Server) handlePublicStatus(w http.ResponseWriter, r *http.Request) {
	s.publicStatus.mu.Lock()
	defer s.publicStatus.mu.Unlock()

	if time.Since(s.publicStatus.cachedAt) >= publicStatusTTL {
		rows, err := s.store.Q.CountNodesByStatus(r.Context())
		if err != nil {
			internal(w)
			return
		}
		var total, online, pending int
		for _, c := range rows {
			total += int(c.N)
			pending += int(c.AwaitingFirst)
			if string(c.Status) == "online" {
				online = int(c.N)
			} else if string(c.Status) == "pending" {
				pending += int(c.N)
			}
		}
		commit := s.cfg.TProxyCommit
		if len(commit) > relayCommitShort {
			commit = commit[:relayCommitShort]
		}
		s.publicStatus.body = publicStatus{
			Version:      version.Version,
			NodesTotal:   total,
			NodesOnline:  online,
			NodesPending: pending,
			RelayCommit:  commit,
		}
		s.publicStatus.cachedAt = time.Now()
	}

	// private: the answer needs a session, so a shared cache in front of the panel must not
	// keep a copy and hand it to the next caller.
	w.Header().Set("Cache-Control", "private, max-age=10")
	writeJSON(w, http.StatusOK, s.publicStatus.body)
}

func (s *Server) handleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, max-age=300")
	if s.updates == nil {
		writeJSON(w, http.StatusOK, updates.Disabled(s.cfg.GitHubRepo, version.Version))
		return
	}
	writeJSON(w, http.StatusOK, s.updates.Status(r.Context()))
}
