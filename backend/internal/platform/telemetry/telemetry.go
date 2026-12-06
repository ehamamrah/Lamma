// Package telemetry configures OpenTelemetry tracing. Export is enabled only
// when an OTLP endpoint is configured; otherwise tracing is a no-op.
package telemetry

import (
	"context"
	"fmt"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
)

// Shutdown flushes and stops the tracer provider.
type Shutdown func(context.Context) error

// Setup installs a global tracer provider exporting to endpoint (host:port).
// Plaintext export is allowed only when insecure is set (development).
//
// Incoming trace context is ignored: the API is public, and honouring a
// client's sampled flag would let any caller force 100% sampling (SP9-2).
func Setup(ctx context.Context, endpoint, version string, insecure bool) (Shutdown, error) {
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator())
	if endpoint == "" {
		return func(context.Context) error { return nil }, nil
	}
	opts := []otlptracehttp.Option{otlptracehttp.WithEndpoint(endpoint)}
	if insecure {
		opts = append(opts, otlptracehttp.WithInsecure())
	}
	exp, err := otlptracehttp.New(ctx, opts...)
	if err != nil {
		return nil, fmt.Errorf("otlp exporter: %w", err)
	}
	res := resource.NewWithAttributes(semconv.SchemaURL,
		semconv.ServiceName("lamma-api"), semconv.ServiceVersion(version))
	tp := sdktrace.NewTracerProvider(
		sdktrace.WithSpanProcessor(redactor{}),
		sdktrace.WithBatcher(exp),
		sdktrace.WithResource(res),
		sdktrace.WithSampler(sdktrace.TraceIDRatioBased(0.1)),
	)
	otel.SetTracerProvider(tp)
	return tp.Shutdown, nil
}

// redacted lists span attributes that carry capabilities or personal data:
// the URL path holds the meeting code, the client address is a raw IP.
var redacted = []attribute.KeyValue{
	attribute.String("url.path", "[redacted]"),
	attribute.String("url.full", "[redacted]"),
	attribute.String("client.address", "[redacted]"),
	attribute.String("network.peer.address", "[redacted]"),
	attribute.String("http.target", "[redacted]"),
}

// redactor overwrites sensitive attributes as spans start, before any export.
type redactor struct{}

func (redactor) OnStart(_ context.Context, s sdktrace.ReadWriteSpan) {
	for _, kv := range redacted {
		for _, have := range s.Attributes() {
			if have.Key == kv.Key {
				s.SetAttributes(kv)
				break
			}
		}
	}
}

func (redactor) OnEnd(sdktrace.ReadOnlySpan)      {}
func (redactor) Shutdown(context.Context) error   { return nil }
func (redactor) ForceFlush(context.Context) error { return nil }
