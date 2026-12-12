import type { EventNode } from '@/data/types/graph';
import type { AgenticRecall } from '@/modules/preprocessing/types';
import { buildTree } from './hierarchy';

export function candidateIndex(events: EventNode[]) {
    const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const records = events.map(e => {
        const kv = e.structured_kv;
        const title = kv.event && kv.event !== '精简合并' ? kv.event : e.summary.slice(0, 100);
        const attributes = {
            id: e.id, level: String(e.level), parent: e.parent_id, event: title,
            role: kv.role?.join(', '), location: String(kv.location || ''), causality: kv.causality,
            hints: kv.logic?.join(', '), time: kv.time_anchor,
        };
        const fields = Object.entries(attributes).filter(([,v]) => v)
            .map(([key, value]) => key + '="' + escape(value!) + '"');
        return '<record ' + fields.join(' ') + '/>';
    });
    return ['<agentic_index><archived_summary>', ...records, '</archived_summary></agentic_index>'].join('\n');
}

export async function recallTree(events: EventNode[], maxRounds: number, retries: number,
    request: (items: EventNode[], round: number, attempt: number) => Promise<AgenticRecall[]>,
    checkActive: () => void, onFailure: (round: number, error: unknown) => void) {
    const tree = buildTree(events);
    let items = tree.first;
    const saved: AgenticRecall[] = [];
    for (let round = 1; round <= maxRounds && items.length; round++) {
        const allowed = new Set(items.map(e => e.id));
        const selected = new Map<string, AgenticRecall>();
        for (let attempt = 0; attempt <= retries; attempt++) {
            checkActive();
            try {
                const recalls = await request(items, round, attempt);
                checkActive();
                if (!Array.isArray(recalls)) throw Error('响应缺少 recalls 数组');
                for (const hit of recalls) {
                    if (allowed.has(hit?.id) && Number.isFinite(hit.score) && hit.score >= 0 && hit.score <= 1) {
                        selected.set(hit.id, hit);
                    }
                }
                if (recalls.length && !selected.size) throw Error('返回的事件 ID 或评分无效');
                break;
            } catch (error: any) {
                checkActive();
                if (error?.isCancellation || error?.message === 'UserCancelled' || error?.name === 'AbortError') throw error;
                if (attempt === retries) {
                    onFailure(round, error);
                    return saved;
                }
                await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
            }
        }
        saved.push(...selected.values());
        items = [...selected.keys()].flatMap(id => tree.children.get(id) ?? []);
    }
    return saved;
}
