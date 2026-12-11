/**
 * Runtime logging is disabled in this build.
 * Keep the call signatures so existing feature code remains compatible, without
 * allocating log entries, retaining payloads, or subscribing to the event bus.
 * ModelLogger and RecallLogService remain independent and enabled.
 */
import type { LogModule } from './LogModule';
import type { LogEntry, LoggerConfig } from './types';

const discard = (_module: LogModule | string, _message: string, _data?: unknown): void => {};

export const Logger = {
    init(_userConfig?: Partial<LoggerConfig>): void {},
    debug: discard,
    info: discard,
    success: discard,
    warn: discard,
    error: discard,
    getLogs(): LogEntry[] { return []; },
    subscribe(_callback: (entry: LogEntry) => void): () => void { return () => {}; },
    clear(): void {},
    exportToMarkdown(): string { return ''; },
    getExportFilename(): string { return 'engram_log_disabled.md'; },
};
