import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it } from 'vitest';
import type { ChatDatabase } from '@/data/db';
import type { EventNode } from '@/data/types/graph';
import { applyHierarchyBatch, validateLinks } from '@/modules/memory/hierarchy';

function event(id: string, level: number, parent_id?: string) {
    return { id, level, parent_id, summary: id, is_archived: !!parent_id } as EventNode;
}

async function fixture(run: (db: ChatDatabase, events: EventNode[]) => Promise<void>) {
    const db = new Dexie('hierarchy-batch-test') as ChatDatabase;
    db.version(1).stores({ events: 'id' });
    const events = [event('root', 2), event('chapter', 1, 'root'), event('other', 1, 'root'),
        event('a', 0, 'chapter'), event('b', 0, 'chapter'), { ...event('old', 0), is_archived: true }];
    try {
        await db.events.bulkAdd(events);
        await run(db, events);
        validateLinks(await db.events.toArray());
    } finally {
        await db.delete();
    }
}

it('unarchives across levels, skips active records and retains unselected descendants', () => fixture(async (db, events) => {
    await applyHierarchyBatch(db, events, new Set(['root', 'chapter', 'a', 'old']), 'unarchive');
    for (const id of ['root', 'chapter', 'a', 'old']) {
        const item = await db.events.get(id);
        expect(item?.is_archived).toBe(false);
        expect(item?.parent_id).toBeUndefined();
    }
    expect((await db.events.get('b'))?.parent_id).toBe('chapter');
    expect((await db.events.get('other'))?.parent_id).toBe('root');
}));

it('deletes only explicit selections and restores surviving direct children', () => fixture(async (db, events) => {
    await applyHierarchyBatch(db, events, new Set(['root','chapter','a']), 'delete');
    expect(await db.events.toCollection().primaryKeys()).toEqual(['b','old','other']);
    for (const id of ['b','other']) {
        expect((await db.events.get(id))?.is_archived).toBe(false);
        expect((await db.events.get(id))?.parent_id).toBeUndefined();
    }
    expect((await db.events.get('old'))?.is_archived).toBe(true);
}));

it('rejects locked children and locked parents without partial edits', () => fixture(async (db, events) => {
    await db.events.update('chapter', { is_locked: true });
    await expect(applyHierarchyBatch(db, events, new Set(['root','old']), 'delete')).rejects.toThrow(/锁定/);
    await expect(applyHierarchyBatch(db, events, new Set(['a','old']), 'unarchive')).rejects.toThrow(/锁定/);
    expect(await db.events.count()).toBe(6);
    expect((await db.events.get('old'))?.is_archived).toBe(true);
}));

it('rejects changed membership after confirmation', () => fixture(async (db, events) => {
    await db.events.add(event('new', 0, 'chapter'));
    await expect(applyHierarchyBatch(db, events, new Set(['chapter','old']), 'delete')).rejects.toThrow(/变化/);
    expect(await db.events.count()).toBe(7);
}));
