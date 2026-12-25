import { trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler, TracerProvider, type SpanExporter,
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

/**
 * Parses "k1=v1,k2=v2" (the OTEL_EXPORTER_OTLP_HEADERS format). Values can be percent-encoded:
 * collectors document `Authorization=Basic%20...`. Malformed pairs are dropped.
 */
export function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of (raw ?? '').split(',')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const value = decoded(pair.slice(idx + 1).trim());
    if (key && value) headers[key] = value;
  }
  return headers;
}

function decoded(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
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
  if (!/^https?:\/\//i.test(base) || !URL.canParse(base)) {
    logger.warn('the endpoint for traces is no http:// or https:// address; tracing stays off', { endpoint_env: cfg.endpoint_env });
    return undefined;
  }
  const headers = env[cfg.headers_env];
  if (headers?.split(',').some(pair => pair.trim() && Object.keys(parseOtlpHeaders(pair)).length === 0)) {
    logger.warn('the headers for traces have a part that is no key=value; it is ignored', { headers_env: cfg.headers_env });
  }
  const url = /\/v1\/traces\/?$/.test(base) ? base : `${base.replace(/\/+$/, '')}/v1/traces`;
  return {
    url,
    headers: parseOtlpHeaders(headers),
    serviceName: cfg.service_name,
    sampleRatio: cfg.sample_ratio,
  };
}

/** Logs once when the collector stops taking traces, and once when it takes them again. The library is silent about both. */
export class ReportingTraceExporter extends OTLPTraceExporter {
  private failing = false;

  override export(...[spans, done]: Parameters<SpanExporter['export']>): void {
    super.export(spans, result => {
      const failing = result.code !== 0;
      if (failing && !this.failing) logger.warn('traces do not reach the collector', { error: reasonOf(result.error) });
      if (!failing && this.failing) logger.info('traces reach the collector again');
      this.failing = failing;
      done(result);
    });
  }
}

/** A refused connection to a name with several addresses has a code and no message. */
const reasonOf = (error: (Error & { code?: unknown }) | undefined): string => error?.message || String(error?.code ?? error?.name ?? 'unknown');

const SHUTDOWN_TIMEOUT_MS = 5000;

/** Registers a global tracer provider that exports spans over OTLP/HTTP. Returns a flush-and-stop function. */
export function startTracing(settings: OtlpSettings): () => Promise<void> {
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': settings.serviceName, 'service.version': PACKAGE_VERSION }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(settings.sampleRatio) }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new ReportingTraceExporter({ url: settings.url, headers: { ...settings.headers } }) })],
  });
  trace.setGlobalTracerProvider(provider);
  logger.info('OTLP trace export enabled', { url: settings.url.replace(/\/\/[^/]*@/, '//'), sample_ratio: settings.sampleRatio });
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
