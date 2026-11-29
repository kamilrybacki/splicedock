import { trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler, TracerProvider,
} from '@opentelemetry/sdk-trace';
import { logger } from './common/logger.js';
import { PACKAGE_VERSION } from './version.js';
import type { Env } from './env-config.js';

/** The `observability.otlp` config block, as parsed. */
export interface OtlpConfig {
  readonly enabled: boolean;
  readonly endpoint?: string | undefined;
  readonly endpoint_env: string;
  readonly headers_env: string;
  readonly service_name: string;
  readonly sample_ratio: number;
}

export interface OtlpSettings {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly serviceName: string;
  readonly sampleRatio: number;
}

/** Parses "k1=v1,k2=v2" (the OTEL_EXPORTER_OTLP_HEADERS format). Malformed pairs are dropped. */
export function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of (raw ?? '').split(',')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (key && value) headers[key] = value;
  }
  return headers;
}

/**
 * Resolves the effective OTLP settings, or undefined when export is off or has
 * no endpoint. The endpoint env var wins over the config value; the header
 * VALUES only ever come from the environment, never from the config file.
 */
export function resolveOtlpSettings(cfg: OtlpConfig, env: Env): OtlpSettings | undefined {
  if (!cfg.enabled) return undefined;
  const base = env[cfg.endpoint_env]?.trim() || cfg.endpoint;
  if (!base) {
    logger.warn('observability.otlp.enabled but no endpoint is set; tracing stays off', { endpoint_env: cfg.endpoint_env });
    return undefined;
  }
  const url = /\/v1\/traces\/?$/.test(base) ? base : `${base.replace(/\/+$/, '')}/v1/traces`;
  return {
    url,
    headers: parseOtlpHeaders(env[cfg.headers_env]),
    serviceName: cfg.service_name,
    sampleRatio: cfg.sample_ratio,
  };
}

const SHUTDOWN_TIMEOUT_MS = 5000;

/** Registers a global tracer provider that exports spans over OTLP/HTTP. Returns a flush-and-stop function. */
export function startTracing(settings: OtlpSettings): () => Promise<void> {
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': settings.serviceName, 'service.version': PACKAGE_VERSION }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(settings.sampleRatio) }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: settings.url, headers: { ...settings.headers } }) })],
  });
  trace.setGlobalTracerProvider(provider);
  logger.info('OTLP trace export enabled', { url: settings.url, sample_ratio: settings.sampleRatio });
  return async () => {
    trace.disable();
    // A dead collector must not stall process shutdown: give the flush a bounded window.
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS); timer.unref(); });
    try {
      await Promise.race([provider.shutdown(), timeout]);
    } catch (err) {
      logger.warn('OTLP trace shutdown failed', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      clearTimeout(timer);
    }
  };
}
