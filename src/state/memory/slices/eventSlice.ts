import { removeEvents, renderSummaries, validateLinks } from '@/modules/memory/hierarchy';
import { generateShortUUID } from '@/core/utils';
import type { EventNode } from '@/data/types/graph';
import { WorldInfoService } from '@/integrations/tavern';
import type { StateCreator } from 'zustand';
import { getCurrentDb, tryGetCurrentDb } from './coreSlice';

type ImportedEventMeta = Partial<EventNode['structured_kv']>;

interface ImportedEventInput {
    id?: string;
    parent_id?: string;
    summary: string;
    meta?: ImportedEventMeta;
    structured_kv?: ImportedEventMeta;
    significance_score?: number;
    level?: number;
    is_archived?: boolean;
    is_embedded?: boolean;
    is_locked?: boolean;
    timestamp?: number;
    source_range?: EventNode['source_range'];
}

interface EventImportDocument {
    events: ImportedEventInput[];
}

export interface EventJSONImportPreview {
    events: EventNode[];
    total: number;
}

export interface EventJSONImportResult {
    created: number;
}

function toStringArray(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.map(item => String(item).trim()).filter(Boolean);
    }
    if (typeof value === 'string') {
        return value.split(/[,，]/).map(item => item.trim()).filter(Boolean);
    }
    return [];
}

function burnEventSummary(kv: EventNode['structured_kv'], rawSummary: string): string {
    const titleSuffixParts: string[] = [];
    if (kv.causality) { titleSuffixParts.push(kv.causality); }
    if (kv.logic.length > 0) { titleSuffixParts.push(kv.logic.join(', ')); }
    const titleSuffix = titleSuffixParts.length > 0 ? ` (${titleSuffixParts.join(' | ')})` : '';

    const titleLine = kv.event ? `${kv.event}${titleSuffix}:\n` : '';

    const metaParts: string[] = [];
    if (kv.time_anchor) { metaParts.push(kv.time_anchor); }
    if (kv.location.length > 0) { metaParts.push(kv.location.join(', ')); }
    if (kv.role.length > 0) { metaParts.push(kv.role.join(', ')); }
    const metaLine = metaParts.length > 0 ? `(${metaParts.join(' | ')}) ` : '';

    return `${titleLine}${metaLine}${rawSummary}`;
}

function normalizeImportedEvent(input: ImportedEventInput, index: number, timestamp: number): EventNode {
    if (!input || typeof input !== 'object') {
        throw new Error(`events[${index}] 必须是对象`);
    }
    if (typeof input.summary !== 'string' || input.summary.trim().length === 0) {
        throw new Error(`events[${index}].summary 必须是非空字符串`);
    }

    const meta = input.meta || input.structured_kv || {};
    const roleSource = (meta as ImportedEventMeta & { characters?: unknown }).role
        ?? (meta as ImportedEventMeta & { characters?: unknown }).characters;
    const significance = Number(input.significance_score ?? 0.5);
    const structuredKV: EventNode['structured_kv'] = {
        causality: typeof meta.causality === 'string' ? meta.causality : '',
        event: typeof meta.event === 'string' ? meta.event : '',
        location: toStringArray(meta.location),
        logic: toStringArray(meta.logic),
        role: toStringArray(roleSource),
        time_anchor: typeof meta.time_anchor === 'string' ? meta.time_anchor : '',
    };
    const rawSummary = input.summary.trim();

    return {
        id: generateShortUUID('evt_preview_'),
        is_archived: Boolean(input.is_archived),
        is_embedded: Boolean(input.is_embedded),
        is_locked: Boolean(input.is_locked),
        level: Number.isFinite(Number(input.level)) ? Number(input.level) : 0,
        significance_score: Number.isFinite(significance) ? Math.min(1, Math.max(0, significance)) : 0.5,
        source_range: input.source_range || { end_index: 0, start_index: 0 },
        structured_kv: structuredKV,
        summary: input.structured_kv ? rawSummary : burnEventSummary(structuredKV, rawSummary),
        timestamp: Number.isFinite(Number(input.timestamp)) ? Number(input.timestamp) : timestamp,
    };
}

function parseEventImportDocument(jsonText: string): EventImportDocument {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.events)) {
        throw new Error('JSON 根对象必须包含 events 数组');
    }
    return parsed as EventImportDocument;
}

function buildEventImportPreview(jsonText: string): EventJSONImportPreview {
    const document = parseEventImportDocument(jsonText);
    const baseTimestamp = Date.now();
    const events = document.events.map((event, index) => normalizeImportedEvent(event, index, baseTimestamp + index));
    const remap = new Map<string, string>();
    document.events.forEach(({ id }, i) => {
        if (!id) return;
        if (remap.has(id)) throw Error('重复事件 ID：' + id);
        remap.set(id, events[i].id);
    });
    document.events.forEach(({ parent_id }, i) => {
        if (!parent_id) return;
        const parent = remap.get(parent_id);
        if (!parent) throw Error('备份缺少父事件：' + parent_id);
        events[i].parent_id = parent;
    });
    validateLinks(events);
    return { events, total: events.length };
}

export interface EventState {
    saveEvent: (event: Omit<EventNode, 'id' | 'timestamp'> & { timestamp?: number }) => Promise<EventNode>;
    saveEvents: (events: (Omit<EventNode, 'id' | 'timestamp'> & { timestamp?: number })[]) => Promise<EventNode[]>;
    previewEventsFromJSON: (jsonText: string) => Promise<EventJSONImportPreview>;
    importEventsFromJSON: (jsonText: string) => Promise<EventJSONImportResult>;
    importDatabase: (sourceDbName: string) => Promise<{ events: number, entities: number }>;
    getEventSummaries: (recalledIds?: string[]) => Promise<string>;
    countEventTokens: () => Promise<{ totalTokens: number; eventCount: number; activeEventCount: number }>;

    getEventsToMerge: (keepRecentCount?: number, limit?: number) => Promise<EventNode[]>;
    deleteEvents: (eventIds: string[]) => Promise<void>;
    updateEvent: (eventId: string, updates: Partial<EventNode>) => Promise<void>;
    updateEvents: (updates: { id: string, updates: Partial<EventNode> }[]) => Promise<void>;
    getAllEvents: () => Promise<EventNode[]>;
    archiveEvents: (eventIds: string[]) => Promise<void>;
    markEventsAsEmbedded: (eventIds: string[]) => Promise<void>;
    toggleEventLock: (eventId: string) => Promise<boolean>;
    getArchivedEventSummaries: () => Promise<string>;
    /** Agentic RAG: 构建双层 XML 目录索引 (极简 structured_kv，不含 summary) */
    getAgenticIndex: () => Promise<string>;
    /** Agentic RAG: 仅返回纯蓝灯事件的完整 summary */
    getPureActiveEvents: () => Promise<string>;
}

export const createEventSlice: StateCreator<any, [], [], EventState> = (set, get) => ({
    saveEvent: async (eventData) => {
        const db = getCurrentDb();
        if (!db) {throw new Error('[MemoryStore] No current chat');}

        const event: EventNode = {
            ...eventData,
            id: generateShortUUID('evt_'),
            is_archived: eventData.is_archived ?? false,
            is_embedded: eventData.is_embedded ?? false,
            timestamp: eventData.timestamp ?? Date.now(),
        };

        await db.events.add(event);

        set((state: any) => ({
            recentEvents: [...state.recentEvents, event].slice(-10)
        }));

        return event;
    },

    saveEvents: async (eventsData) => {
        const db = getCurrentDb();
        if (!db) {throw new Error('[MemoryStore] No current chat');}
        if (eventsData.length === 0) {return [];}

        const events: EventNode[] = eventsData.map(data => ({
            ...data,
            id: generateShortUUID('evt_'),
            is_archived: data.is_archived ?? false,
            is_embedded: data.is_embedded ?? false,
            timestamp: data.timestamp ?? Date.now(),
        }));

        await db.events.bulkAdd(events);

        set((state: any) => ({
            recentEvents: [...state.recentEvents, ...events].slice(-10)
        }));

        return events;
    },

    previewEventsFromJSON: async (jsonText: string) => {
        return buildEventImportPreview(jsonText);
    },

    importEventsFromJSON: async (jsonText: string) => {
        const db = getCurrentDb();
        if (!db) {throw new Error('[MemoryStore] No current chat');}

        const preview = buildEventImportPreview(jsonText);
        const ids = new Map(preview.events.map(e => [e.id, generateShortUUID('evt_')]));
        const events = preview.events.map(event => ({
            ...event,
            id: ids.get(event.id)!,
            parent_id: event.parent_id ? ids.get(event.parent_id) : undefined,
            is_embedded: false,
        }));

        if (events.length > 0) {
            await db.events.bulkAdd(events);
            set((state: any) => ({
                recentEvents: [...state.recentEvents, ...events].slice(-10)
            }));
        }

        return { created: events.length };
    },

    importDatabase: async (sourceDbName: string) => {
        const destDb = getCurrentDb();
        if (!destDb) {throw new Error('[MemoryStore] No current chat context to import into');}

        const Dexie = (await import('dexie')).default;
        const sourceDb = new Dexie(sourceDbName);
        sourceDb.version(3).stores({
            entities: 'id, name, last_updated_at',
            events: 'id, timestamp, level, is_archived, [source_range.start_index+source_range.end_index]',
            meta: 'key'
        });

        try {
            if (!(await Dexie.exists(sourceDbName))) {
                throw new Error(`Database ${sourceDbName} does not exist`);
            }
            await sourceDb.open();

            const allEvents = await sourceDb.table('events').toArray();
            const allEntities = await sourceDb.table('entities').toArray();

            validateLinks(allEvents);
            await destDb.transaction('rw', destDb.events, destDb.entities, async () => {
                if (allEvents.length) await destDb.events.bulkPut(allEvents);
                if (allEntities.length) await destDb.entities.bulkPut(allEntities);
                validateLinks(await destDb.events.toArray());
            });

            return { entities: allEntities.length, events: allEvents.length };
        } finally {
            if (sourceDb.isOpen()) {sourceDb.close();}
        }
    },

    getEventSummaries: async (recalledIds?: string[]) => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const events = await db.events.toArray();
            if (events.length === 0) {return '';}

            return renderSummaries(events, recalledIds);
        } catch (error) {
            console.error('[MemoryStore] Failed to get event summaries:', error);
            return '';
        }
    },

    countEventTokens: async () => {
        const db = getCurrentDb();
        if (!db) {return { totalTokens: 0, eventCount: 0, activeEventCount: 0 };}

        try {
            const events = await db.events.toArray();
            if (events.length === 0) {return { totalTokens: 0, eventCount: 0, activeEventCount: 0 };}

            // Trim 触发口径：仅统计新的、未归档的 lv0 细节事件
            const activeEvents = events.filter(e => e.level === 0 && !e.is_archived);
            const allSummaries = activeEvents.map(e => e.summary).join('\n\n');
            const totalTokens = await WorldInfoService.countTokens(allSummaries);

            return {
                activeEventCount: activeEvents.length,
                eventCount: events.length,
                totalTokens
            };
        } catch (error) {
            console.error('[MemoryStore] Failed to count event tokens:', error);
            return { activeEventCount: 0, eventCount: 0, totalTokens: 0 };
        }
    },

    archiveEvents: async (eventIds: string[]) => {
        if (eventIds.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}
        try {
            await db.events.where('id').anyOf(eventIds).modify({ is_archived: true });
            console.log(`[MemoryStore] Archived ${eventIds.length} events`);
        } catch (error) {
            console.error('[MemoryStore] Failed to archive events:', error);
        }
    },

    markEventsAsEmbedded: async (eventIds: string[]) => {
        if (eventIds.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}
        try {
            await db.events.where('id').anyOf(eventIds).modify({ is_embedded: true });
            console.log(`[MemoryStore] Marked ${eventIds.length} events as embedded`);
        } catch (error) {
            console.error('[MemoryStore] Failed to mark events as embedded:', error);
        }
    },

    getEventsToMerge: async (keepRecentCount = 3, limit = 5) => {
        const db = getCurrentDb();
        if (!db) {return [];}

        try {
            const events = await db.events.orderBy('timestamp').toArray();
            // V1.4.2: 增加 !e.is_locked 过滤点，锁定事件不参与精简合并
            const eligibleEvents = events.filter(e => e.level === 0 && !e.is_archived && !e.is_locked);

            if (eligibleEvents.length <= keepRecentCount) {return [];}
            return eligibleEvents.slice(0, Math.min(limit, eligibleEvents.length - keepRecentCount));
        } catch (error) {
            console.error('[MemoryStore] Failed to get events to merge:', error);
            return [];
        }
    },

    deleteEvents: async (eventIds: string[]) => {
        if (eventIds.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}

        try {
            await removeEvents(db, eventIds);
            console.log(`[MemoryStore] Deleted ${eventIds.length} events`);
        } catch (error) {
            console.error('[MemoryStore] Failed to delete events:', error);
            throw error;
        }
    },

    updateEvent: async (eventId: string, updates: Partial<EventNode>) => {
        if (!eventId) {return;}
        const db = getCurrentDb();
        if (!db) {return;}

        try {
            const { id: _id, timestamp: _ts, ...safeUpdates } = updates as any;
            const existing = await db.events.get(eventId);
            if (existing?.parent_id && safeUpdates.is_archived === false) throw Error('请先解除上级关联');
            delete safeUpdates.parent_id;
            delete safeUpdates.level;
            await db.events.update(eventId, safeUpdates);
            console.log(`[MemoryStore] Updated event: ${eventId}`, safeUpdates);
        } catch (error) {
            console.error('[MemoryStore] Failed to update event:', error);
            throw error;
        }
    },

    updateEvents: async (updatesList) => {
        if (updatesList.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}

        try {
            await db.transaction('rw', db.events, async () => {
                for (const { id, updates } of updatesList) {
                    const { id: _id, timestamp: _ts, ...safeUpdates } = updates as any;
                    const existing = await db.events.get(id);
                    if (existing?.parent_id && safeUpdates.is_archived === false) throw Error('请先解除上级关联');
                    delete safeUpdates.parent_id;
                    delete safeUpdates.level;
                    await db.events.update(id, safeUpdates);
                }
            });
            console.log(`[MemoryStore] Batch updated ${updatesList.length} events`);
        } catch (error) {
            console.error('[MemoryStore] Failed to batch update events:', error);
            throw error;
        }
    },

    toggleEventLock: async (eventId: string) => {
        if (!eventId) {return false;}
        const db = getCurrentDb();
        if (!db) {return false;}

        try {
            const existing = await db.events.get(eventId);
            if (!existing) {return false;}

            const newLockState = !existing.is_locked;
            await db.events.update(eventId, { is_locked: newLockState });
            console.log(`[MemoryStore] Toggled event lock: ${eventId} -> ${newLockState}`);
            return newLockState;
        } catch (error) {
            console.error('[MemoryStore] Failed to toggle event lock:', error);
            return false;
        }
    },

    getAllEvents: async () => {
        const db = getCurrentDb();
        if (!db) {return [];}

        try {
            return await db.events.orderBy('timestamp').toArray();
        } catch (error) {
            console.error('[MemoryStore] Failed to get all events:', error);
            return [];
        }
    },

    getArchivedEventSummaries: async () => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const events = await db.events.toArray();
            const archivedEvents = events.filter(e => e.is_archived === true);

            if (archivedEvents.length === 0) {return '';}
            archivedEvents.sort((a, b) => a.timestamp - b.timestamp);

            const summaries = archivedEvents.map(e => e.summary).join('\n\n');
            return `<archived_summary>\n${summaries}\n</archived_summary>`;
        } catch (error) {
            console.error('[MemoryStore] Failed to get archived event summaries:', error);
            return '';
        }
    },

    // ==================== Agentic RAG 数据源 ====================

    getAgenticIndex: async () => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const events = await db.events.toArray();
            if (events.length === 0) {return '';}

            // 分区：蓝灯（活跃）和 绿灯（归档）
            const activeEvents = events.filter(e => !e.is_archived && e.level === 0);
            const archivedEvents = events.filter(e => e.is_archived);

            // 按时间排序
            activeEvents.sort((a, b) => a.timestamp - b.timestamp);
            archivedEvents.sort((a, b) => a.timestamp - b.timestamp);

            // 构建极简 XML record（仅使用 structured_kv，不含 summary 长文本）
            const escapeXml = (s: string) => s.replaceAll(/&/g, '&amp;').replaceAll(/"/g, '&quot;').replaceAll(/</g, '&lt;').replaceAll(/>/g, '&gt;');

            const buildRecord = (e: EventNode, extraAttrs?: string) => {
                const kv = e.structured_kv;
                const attrs = [
                    `id="${e.id}"`,
                    `event="${escapeXml(kv?.event || '')}"`,
                    kv?.role?.length ? `role="${escapeXml(kv.role.join(', '))}"` : '',
                    kv?.location?.length ? `location="${escapeXml(kv.location.join(', '))}"` : '',
                    kv?.causality ? `causality="${escapeXml(kv.causality)}"` : '',
                    extraAttrs || '',
                ].filter(Boolean).join(' ');
                return `  <record ${attrs}/>`;
            };

            const lines: string[] = ['<agentic_index>'];

            // 活跃区（蓝灯）
            if (activeEvents.length > 0) {
                lines.push('  <active_memory>');
                for (const e of activeEvents) {
                    lines.push('  ' + buildRecord(e, `score_status="${e.significance_score.toFixed(2)}"`));
                }
                lines.push('  </active_memory>');
            }

            // 归档区（绿灯）
            if (archivedEvents.length > 0) {
                lines.push('  <archived_summary>');
                for (const e of archivedEvents) {
                    lines.push('  ' + buildRecord(e));
                }
                lines.push('  </archived_summary>');
            }

            lines.push('</agentic_index>');
            return lines.join('\n');
        } catch (error) {
            console.error('[MemoryStore] Failed to build agentic index:', error);
            return '';
        }
    },

    getPureActiveEvents: async () => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const events = await db.events.toArray();
            // 纯蓝灯：未归档事件（包含 Level>=1 大纲和 Level 0 详情）
            const activeEvents = events.filter(e => !e.is_archived);

            if (activeEvents.length === 0) {return '';}
            activeEvents.sort((a, b) => a.timestamp - b.timestamp);

            const summaries = activeEvents.map(e => e.summary).join('\n\n');
            return `<active_events>\n${summaries}\n</active_events>`;
        } catch (error) {
            console.error('[MemoryStore] Failed to get pure active events:', error);
            return '';
        }
    }
});
