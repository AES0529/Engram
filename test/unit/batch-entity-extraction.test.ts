import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    config: { enabled: false, floorInterval: 5 },
    extractByRange: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/data/ChatManager', () => ({ chatManager: { getState: vi.fn().mockResolvedValue({ current_floor: 10 }) } }));
vi.mock('@/integrations/tavern', () => ({ MacroService: { getCurrentMessageCount: () => 10 } }));
vi.mock('@/modules/memory', () => ({ summarizerService: { getConfig: () => ({ floorInterval: 10, bufferSize: 0 }) } }));
vi.mock('@/modules/memory/EntityExtractor', () => ({ entityBuilder: {
    getConfig: () => mocks.config,
    extractByRange: mocks.extractByRange,
} }));
vi.mock('@/modules/memory/EventTrimmer', () => ({ eventTrimmer: { getConfig: () => ({ enabled: false }) } }));
vi.mock('@/modules/rag/embedding/EmbeddingService', () => ({ embeddingService: {} }));
vi.mock('@/ui/services/NotificationService', () => ({ notificationService: {} }));

import { HistoryTask } from '@/modules/batch/tasks/HistoryTask';

describe('manual batch entity extraction', () => {
    beforeEach(() => { vi.clearAllMocks(); mocks.config.enabled = false; });

    it.each([false, true])('queues and executes the selected entity ranges with automatic extraction enabled=%s', async (enabled) => {
        mocks.config.enabled = enabled;
        const handler = new HistoryTask(1, 10, ['entity']);
        const tasks = await handler.estimate();
        expect(tasks).toHaveLength(1);
        expect(tasks[0]).toMatchObject({ type: 'entity', progress: { current: 0, total: 2 } });
        const progress = vi.fn();
        for await (const _ of handler.execute(tasks, () => false, progress)) { /* drain */ }
        expect(mocks.extractByRange.mock.calls).toEqual([[[1, 5], true], [[6, 10], true]]);
        expect(progress).toHaveBeenLastCalledWith(0, 2);
        expect(mocks.config.enabled).toBe(enabled);
    });

    it('does not queue entities when the user selected only summaries', async () => {
        const tasks = await new HistoryTask(1, 10, ['summary']).estimate();
        expect(tasks.map(task => task.type)).toEqual(['summary']);
        expect(mocks.extractByRange).not.toHaveBeenCalled();
    });
});
