package telemetry

import (
	"context"
	"testing"

	"go.opentelemetry.io/otel/attribute"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
)

func TestRedactorHidesMeetingCodeAndClientIP(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(redactor{}), sdktrace.WithSpanProcessor(rec))
	_, span := tp.Tracer("t").Start(context.Background(), "GET", trace.WithAttributes(
		attribute.String("url.path", "/api/v1/meetings/abcd-efgh-jkmn/join"),
		attribute.String("client.address", "203.0.113.7"),
		attribute.String("http.request.method", "POST"),
	))
	span.End()
	got := map[attribute.Key]string{}
	for _, kv := range rec.Ended()[0].Attributes() {
		got[kv.Key] = kv.Value.AsString()
	}
	if got["url.path"] != "[redacted]" || got["client.address"] != "[redacted]" || got["http.request.method"] != "POST" {
		t.Fatalf("attributes = %v", got)
	}
	if _, ok := got["url.full"]; ok {
		t.Fatal("absent attributes must not be added")
	}
}
