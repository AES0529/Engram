import type { EventNode } from '@/data/types/graph';
import type { ChatDatabase } from '@/data/db';

export function buildTree(events: EventNode[]) {
    const byId = new Map(events.map(e => [e.id, e]));
    const children = new Map<string, EventNode[]>();
    const roots: EventNode[] = [];
    const first: EventNode[] = [];
    for (const event of [...events].sort((a, b) => a.timestamp - b.timestamp || b.level - a.level)) {
        const parent = event.parent_id ? byId.get(event.parent_id) : undefined;
        if (parent && parent.level === event.level + 1 && event.is_archived) {
            const entries = children.get(parent.id) ?? [];
            entries.push(event);
            children.set(parent.id, entries);
            if (!parent.is_archived) first.push(event);
        } else {
            roots.push(event);
            // Legacy archives without a known parent remain searchable.
            if (event.is_archived) first.push(event);
        }
    }
    return { byId, children, roots, first };
}

export function renderSummaries(events: EventNode[], recalled: string[] = []) {
    const { children, roots } = buildTree(events);
    const hits = new Set(recalled);
    const lines: string[] = [];
    function visit(event: EventNode, depth: number) {
        const items = children.get(event.id) ?? [];
        const covered = items.length > 0 && items.every(item => hits.has(item.id));
        const show = (!event.is_archived || hits.has(event.id)) && !covered;
        if (show) lines.push('  '.repeat(depth) + event.summary);
        for (const item of items) visit(item, depth + Number(show));
    }
    for (const root of roots) visit(root, 0);
    return lines.length ? '<summary>\n' + lines.join('\n\n') + '\n</summary>' : '';
}

export function validateLinks(events: EventNode[]) {
    const byId = new Map(events.map(e => [e.id, e]));
    if (byId.size !== events.length) throw Error('事件 ID 重复');
    for (const event of events) {
        if (!Number.isSafeInteger(event.level) || event.level < 0) throw Error('层级无效');
        if (event.parent_id && (byId.get(event.parent_id)?.level !== event.level + 1 || !event.is_archived)) {
            throw Error('父事件缺失、层级或归档状态错误：' + event.id);
        }
    }
}

export async function mergeEvents(db: ChatDatabase, selected: EventNode[], parent: EventNode) {
    const ids = selected.map(e => e.id);
    if (ids.length < 2 || new Set(ids).size !== ids.length) throw Error('请至少选择两条不同事件');
    await db.transaction('rw', db.events, async () => {
        const current = await db.events.bulkGet(ids);
        current.forEach((e, i) => {
            if (!e || e.level + 1 !== parent.level || e.is_archived || e.parent_id || e.is_locked ||
                e.summary !== selected[i].summary || JSON.stringify(e.structured_kv) !== JSON.stringify(selected[i].structured_kv)) {
                throw Error('选中的事件已变化、锁定或层级不同，请刷新后重新选择');
            }
        });
        await db.events.add(parent);
        await db.events.where('id').anyOf(ids).modify({ parent_id: parent.id, is_archived: true });
    });
}

export async function setParent(db: ChatDatabase, ids: string[], parentId?: string) {
    await db.transaction('rw', db.events, async () => {
        const parent = parentId ? await db.events.get(parentId) : undefined;
        if (parentId && (!parent || parent.is_locked)) throw Error('上级不存在或已锁定');
        for (const id of ids) {
            const item = await db.events.get(id);
            if (!item || item.is_locked || (parent && parent.level !== item.level + 1)) throw Error('事件缺失、锁定或层级不匹配');
            if (item.parent_id && (await db.events.get(item.parent_id))?.is_locked) throw Error('原上级已锁定');
            await db.events.update(id, { parent_id: parentId, is_archived: parentId ? true : item.is_archived });
        }
    });
}

type BatchAction = 'unarchive' | 'delete';

export function planHierarchyBatch(events: EventNode[], ids: Set<string>, action: BatchAction) {
    const byId = new Map(events.map(e => [e.id, e]));
    const targets = events.filter(e => ids.has(e.id) && (action === 'delete' || e.is_archived));
    const restore = action === 'unarchive' ? targets :
        events.filter(e => !ids.has(e.id) && e.parent_id && ids.has(e.parent_id));
    const affected = action === 'delete' ? [...targets, ...restore] : targets;
    const blocked = affected.some(e => e.is_locked || (e.parent_id && byId.get(e.parent_id)?.is_locked));
    return { targets, restore, blocked };
}

export async function applyHierarchyBatch(db: ChatDatabase, events: EventNode[], ids: Set<string>, action: BatchAction) {
    const snapshot = (items: EventNode[]) => {
        const { targets, restore, blocked } = planHierarchyBatch(items, ids, action);
        if (blocked) throw Error('涉及锁定事件或锁定上级，请先解锁');
        if (!targets.length || (action === 'delete' && targets.length !== ids.size)) throw Error('选择已变化，请刷新后重试');
        const describe = (list: EventNode[]) => list.map(e =>
            JSON.stringify([e.id, e.parent_id, e.level, e.is_archived, e.summary, e.structured_kv?.event])).sort();
        return { targets, restore, key: JSON.stringify([describe(targets), describe(restore)]) };
    };
    const expected = snapshot(events);
    await db.transaction('rw', db.events, async () => {
        const current = snapshot(await db.events.toArray());
        if (current.key !== expected.key) throw Error('事件或挂接关系已变化，请刷新后重试');
        if (current.restore.length) {
            await db.events.where('id').anyOf(current.restore.map(e => e.id))
                .modify({ parent_id: undefined, is_archived: false });
        }
        if (action === 'delete') await db.events.bulkDelete(current.targets.map(e => e.id));
    });
}

export async function removeEvents(db: ChatDatabase, ids: string[], split = false) {
    await db.transaction('rw', db.events, async () => {
        const { byId, children } = buildTree(await db.events.toArray());
        for (const id of ids) {
            const event = byId.get(id);
            if (!event) continue;
            const items = children.get(id) ?? [];
            if (split && (event.parent_id || !items.length || event.is_locked || items.some(e => e.is_locked))) {
                throw Error('请从未锁定的顶层卷开始拆分');
            }
            if (!split && items.length) throw Error('请先在层级视图拆分该卷，再删除事件');
            if (split) {
                await db.events.where('id').anyOf(items.map(e => e.id)).modify({ parent_id: undefined, is_archived: false });
            }
        }
        await db.events.bulkDelete(ids);
    });
}
