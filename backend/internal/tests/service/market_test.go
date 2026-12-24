package service_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"video-canvas/internal/service"
)

func TestMarketCatalog(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/market/v1/catalog" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Instance-Key") != "" {
			t.Errorf("unexpected request")
		}
		_, _ = w.Write([]byte(`{"items":[{"id":"test.image","version":"1.0.0","title":"Image"}]}`))
	}))
	defer target.Close()
	s := service.NewPluginMarket(nil, nil, target.URL, target.URL, "")
	result, err := s.Catalog(context.Background())
	if err != nil || len(result.Items) != 1 || result.Items[0].ID != "test.image" {
		t.Fatal(err)
	}
}
