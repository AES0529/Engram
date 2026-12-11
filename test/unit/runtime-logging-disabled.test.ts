import { describe, expect, it, vi } from 'vitest';
vi.unmock('@/core/logger');
const events = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock('@/core/events', () => ({ EventBus: events }));
import { Logger } from '@/core/logger';
import { ModelLogger } from '@/core/logger/ModelLogger';
import { RecallLogService } from '@/core/logger/RecallLogger';

describe('runtime logging disabled', () => {
    it('does not collect, broadcast, or subscribe to runtime events', () => {
        Logger.init();
        const listener = vi.fn();
        const unsubscribe = Logger.subscribe(listener);
        for (let i = 0; i < 6000; i++) {
            Logger.debug('test', 'message', { i });
        }
        Logger.info('test', 'info');
        Logger.warn('test', 'warning');
        Logger.error('test', 'error');
        expect(Logger.getLogs()).toEqual([]);
        expect(listener).not.toHaveBeenCalled();
        expect(events.subscribe).not.toHaveBeenCalled();
        unsubscribe();
    });
    it('still records and broadcasts model requests and responses', () => {
        ModelLogger.clear();
        const listener = vi.fn();
        const unsubscribe = ModelLogger.subscribe(listener);
        const id = ModelLogger.logSend({ type: 'query', userPrompt: 'query prompt' });
        ModelLogger.logReceive(id, { response: 'query response', status: 'success' });
        expect(ModelLogger.getAll().some(e => e.userPrompt === 'query prompt')).toBe(true);
        expect(ModelLogger.getAll().some(e => e.response === 'query response')).toBe(true);
        expect(listener).toHaveBeenCalled();
        unsubscribe();
        ModelLogger.clear();
    });
    it('still records and broadcasts recall logs', () => {
        RecallLogService.clear();
        const listener = vi.fn();
        const unsubscribe = RecallLogService.subscribe(listener);
        RecallLogService.log({
            query: 'recall query', mode: 'agentic', results: [],
            stats: { totalCandidates: 0, topKCount: 0, rerankCount: 0, latencyMs: 1 },
        });
        expect(RecallLogService.getLogs()[0].query).toBe('recall query');
        expect(listener).toHaveBeenCalled();
        unsubscribe();
        RecallLogService.clear();
    });
});
