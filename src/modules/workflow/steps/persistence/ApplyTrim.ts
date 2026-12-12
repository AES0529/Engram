import { mergeEvents } from '@/modules/memory/hierarchy';
import { generateShortUUID } from '@/core/utils';
import { SettingsManager } from '@/config/settings';
import { Logger } from '@/core/logger';
import type { EventNode } from '@/data/types/graph';
import { MacroService } from '@/integrations/tavern';
import { embeddingService } from '@/modules/rag';
import { useMemoryStore } from '@/state/memoryStore';
import { notificationService } from '@/ui/services/NotificationService';
import type { JobContext } from '../../core/JobContext';
import type { IStep } from '../../core/Step';

export class ApplyTrim implements IStep {
    name = 'ApplyTrim';

    async execute(context: JobContext): Promise<void> {
        if (context.data?.skipTrimming) {
            return;
        }

        const eventsToMerge = context.input.eventsToMerge as EventNode[];

        // Output from ParseJson (TrimResponse structure)
        // V1.2.2: 优先从 context.parsedData 读取，对齐 ParseJson 逻辑
        const parsed = context.parsedData || context.output;

        if (!parsed || !parsed.events || parsed.events.length === 0) {
            throw new Error('ApplyTrim: 无有效的精简结果');
        }

        // 我们假设精简结果只包含 1 个合并后的事件 (或者 LLM 可能返回多个？EventTrimmer 取的是 0)
        // 原逻辑: const firstParsed = parsed.events[0];
        const firstParsed = parsed.events[0];

        // 1. 保存新的合并事件
        const { getCurrentDb } = await import('@/state/memory/slices/coreSlice');
        const db = getCurrentDb();
        if (!db || db !== context.input.trimDb) throw Error('当前聊天已更换，合并已取消');
        if (!firstParsed?.meta || parsed.events.some((e: any) => typeof e.summary !== 'string' || !e.summary.trim())) {
            throw Error('精简结果缺少有效的事件信息');
        }
        const newEvent: EventNode = {
            id: generateShortUUID('evt_'),
            summary: parsed.events.map((e: any) => e.summary).join('\n\n'), // 如果有多个，合并 summary? 或者只取第一个
            structured_kv: {
                causality: firstParsed.meta.causality || 'Chain',
                event: String(firstParsed.meta.event ?? '').trim() || firstParsed.summary.slice(0, 32),
                location: Array.isArray(firstParsed.meta.location)
                    ? firstParsed.meta.location as string[]
                    : [firstParsed.meta.location].filter((x: any) => Boolean(x)),
                logic: this.mergeArrays(eventsToMerge.map(e => e.structured_kv.logic)),
                role: this.mergeArrays(eventsToMerge.map(e => e.structured_kv.role)),
                time_anchor: firstParsed.meta.time_anchor || ''
            },
            significance_score: Math.max(...eventsToMerge.map(e => e.significance_score)),
            level: eventsToMerge[0].level + 1,
            is_embedded: false,
            is_archived: false,
            // V1.5: 时空归一化核心，抢占它所有子节点中最老的一个时间点并再提前 1 毫秒，确立绝对统领排序位置
            timestamp: Math.min(...eventsToMerge.map(e => e.timestamp)) - 1,
            source_range: {
                end_index: Math.max(...eventsToMerge.map(e => e.source_range?.end_index ?? 0)),
                start_index: Math.min(...eventsToMerge.map(e => e.source_range?.start_index ?? 0))
            }
        };
        await mergeEvents(db, eventsToMerge, newEvent);

        // 2. 联动嵌入 (Trim Linkage)
        const sourceEventIds = eventsToMerge.map(e => e.id);
        const settings = SettingsManager.get('apiSettings');
        const embeddingConfig = settings?.embeddingConfig;

        if (newEvent.level === 1 && embeddingConfig?.enabled && embeddingConfig.trigger === 'with_trim') {
            Logger.info('ApplyTrim', '触发联动嵌入', { count: eventsToMerge.length });
            try {
                // V1.2.2: 初始化 Embedding 服务配置，防止联动时配置丢失
                const vectorConfig = settings?.vectorConfig;
                if (vectorConfig) {
                    embeddingService.setConfig(vectorConfig);
                }

                await embeddingService.embedEvents(eventsToMerge);
                await db.events.where('id').anyOf(sourceEventIds).modify({ is_embedded: true });
            } catch (embedError) {
                Logger.error('ApplyTrim', '联动嵌入失败', { error: embedError });
                notificationService.warning('联动嵌入失败，但精简已完成', 'Engram');
            }
        }

        if (getCurrentDb() === db) useMemoryStore.setState(state => ({ recentEvents: [...state.recentEvents, newEvent].slice(-10) }));

        // 4. 刷新缓存
        await MacroService.refreshCache();

        Logger.success('ApplyTrim', '精简完成', {
            merged: eventsToMerge.length,
            newEventId: newEvent.id
        });

        context.output = {
            deletedCount: 0,
            newEvent,
            sourceEventIds
        };
    }

    private mergeArrays(arrays: string[][]): string[] {
        const set = new Set<string>();
        for (const arr of arrays) {
            for (const item of arr) {
                set.add(item);
            }
        }
        return [...set];
    }
}
