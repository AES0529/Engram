import type { IStep } from '../../core/Step';
import type { JobContext } from '../../core/JobContext';
import { useMemoryStore } from '@/state/memoryStore';
import { Logger } from '@/core/logger';
import type { EventNode } from '@/data/types/graph';

export class FetchEventsToTrim implements IStep {
    name = 'FetchEventsToTrim';

    async execute(context: JobContext): Promise<void> {
        const config = context.config || {};
        const keepRecentCount = config.keepRecentCount ?? 3;

        const store = useMemoryStore.getState();
        const { getCurrentDb } = await import('@/state/memory/slices/coreSlice');
        const db = getCurrentDb();
        if (!db) throw Error('请先打开聊天');
        context.input.trimDb = db;
        const eventsToMerge: EventNode[] = config.selectedEvents ?? await store.getEventsToMerge(keepRecentCount);

        if (config.selectedEvents && eventsToMerge.some(e =>
            e.parent_id || e.is_locked || e.is_archived || e.level !== eventsToMerge[0].level)) {
            throw Error('请选择同级、未归档且未锁定的事件');
        }

        if (eventsToMerge.length < 2) {
            // 逻辑决定是throw还是warn。通常如果手动触发，应该throw明确告知。
            if (context.trigger === 'manual') {
                throw new Error('待合并的事件不足 (需要至少 2 条)');
            } else {
                Logger.debug('FetchEventsToTrim', '事件不足，无需精简');
                // 可以设置一个标志让后续步骤跳过
                context.data = context.data || {};
                context.data.skipTrimming = true;
            }
        }

        context.input.eventsToMerge = eventsToMerge;
        context.data = context.data || {};
        context.data.sourceEventIds = eventsToMerge.map((e: EventNode) => e.id);

        Logger.debug('FetchEventsToTrim', `获取了 ${eventsToMerge.length} 条待合并事件`);
    }
}
