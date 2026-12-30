package api

import (
	"net/http"
	"time"

	"tgwebproxy/internal/store/db"
)

const (
	trendsWindow = 24 * time.Hour
	// trendsPeopleStep gives the 24-hour people line 72 points.
	trendsPeopleStep = 20 * 60
	// trendsCoverageSlack is how late the stored history may start and still cover the day before.
	trendsCoverageSlack = time.Hour
)

type peoplePointJSON struct {
	T            time.Time `json:"t"`
	PeopleOnline int32     `json:"people_online"`
}

// handleDashboardTrends returns the selected people series and fixed daily summaries.
func (s *Server) handleDashboardTrends(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	mid := now.Add(-trendsWindow)
	since := mid.Add(-trendsWindow)

	// Only the people chart follows the selected range. Traffic and reporting
	// history always describe the last day.
	window, step := trendsWindow, int64(trendsPeopleStep)
	switch r.URL.Query().Get("range") {
	case "", "24h":
	case "1h":
		window, step = time.Hour, 60
	case "6h":
		window, step = 6*time.Hour, 300
	case "7d":
		window, step = 7*trendsWindow, 7200
	default:
		badRequest(w, "invalid range")
		return
	}
	rows, err := s.store.Q.FleetPeopleSeries(r.Context(), db.FleetPeopleSeriesParams{Since: now.Add(-window), Step: step})
	if err != nil {
		internal(w)
		return
	}
	people := make([]peoplePointJSON, 0, len(rows))
	for _, row := range rows {
		people = append(people, peoplePointJSON{T: row.T, PeopleOnline: row.PeopleOnline})
	}

	traffic, err := s.store.Q.FleetTraffic(r.Context(), db.FleetTrafficParams{Since: since, Mid: mid})
	if err != nil {
		internal(w)
		return
	}
	var current, previous *int64
	if traffic.CurrentSteps > 0 {
		current = &traffic.Current
		if traffic.PreviousSteps > 0 && !traffic.Earliest.After(since.Add(trendsCoverageSlack)) {
			previous = &traffic.Previous
		}
	}
	intervals, err := s.store.Q.NodeReportingIntervals(r.Context(), db.NodeReportingIntervalsParams{Since: mid, UntilAt: now})
	if err != nil {
		internal(w)
		return
	}
	reporting := make(map[string][]int32)
	for _, row := range intervals {
		id := row.NodeID.String()
		reporting[id] = append(reporting[id], row.Bucket)
	}
	writeJSON(w, 200, map[string]any{"as_of": now, "reporting": reporting, "people": people, "traffic_24h": current, "traffic_prev_24h": previous})
}
