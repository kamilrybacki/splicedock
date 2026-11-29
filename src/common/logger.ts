export type Level = 'debug' | 'info' | 'warn' | 'error';

export interface LogFields {
  request_id?: string;
  tool?: string;
  profile?: string;
  driver?: string;
  duration_ms?: number;
  error?: string;
  rule?: string;
  decision?: string;
  [key: string]: unknown;
}

/** Receives one finished JSON line (with trailing newline). The composition root supplies the real destination. */
export type LogSink = (line: string) => void;

let sink: LogSink = () => {};

/** Installs the process-wide log destination. Until called, log lines are discarded. */
export function setLogSink(next: LogSink): void {
  sink = next;
}

export type LogFormat = 'json' | 'pretty';

const LEVEL_RANK: Readonly<Record<Level, number>> = { debug: 10, info: 20, warn: 30, error: 40 };

let threshold: Level = 'info';
let format: LogFormat = 'json';

export function isLevel(value: unknown): value is Level {
  return typeof value === 'string' && Object.hasOwn(LEVEL_RANK, value);
}

export function isLogFormat(value: unknown): value is LogFormat {
  return value === 'json' || value === 'pretty';
}

/** Lines below this level are dropped. Default: info. */
export function setLogLevel(next: Level): void {
  threshold = next;
}

/** `json` (default, one object per line) or `pretty` (human-readable, for a terminal). */
export function setLogFormat(next: LogFormat): void {
  format = next;
}

function prettyLine(entry: Record<string, unknown>): string {
  const { timestamp, level, message, ...rest } = entry;
  const extra = Object.entries(rest)
    .map(([k, v]) => `${k}=${JSON.stringify(v) ?? 'null'}`)
    .join(' ');
  const head = `${String(timestamp)} ${String(level).toUpperCase().padEnd(5)} ${String(message)}`;
  return extra ? `${head} ${extra}\n` : `${head}\n`;
}

function write(level: Level, message: string, fields: LogFields = {}): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[threshold]) return;
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...fields,
  };
  sink(format === 'pretty' ? prettyLine(entry) : JSON.stringify(entry) + '\n');
}

export const logger = {
  debug: (message: string, fields?: LogFields) => write('debug', message, fields),
  info:  (message: string, fields?: LogFields) => write('info',  message, fields),
  warn:  (message: string, fields?: LogFields) => write('warn',  message, fields),
  error: (message: string, fields?: LogFields) => write('error', message, fields),
};
