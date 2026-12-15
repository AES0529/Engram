import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it, vi } from 'vitest';
import type { ChatDatabase } from '@/data/db';
import type { EventNode } from '@/data/types/graph';
import { mergeEvents, removeEvents, renderSummaries, setParent, validateLinks } from '@/modules/memory/hierarchy';
import { recallTree } from '@/modules/memory/recallTree';

function event(id: string, level: number, parent_id?: string) {
    return { id, level, parent_id, summary: id, timestamp: 1, is_archived: !!parent_id } as EventNode;
}
const root = event('volume', 2);
const chapter = event('chapter', 1, root.id);
const events = [root, chapter, event('other', 1, root.id), event('a', 0, chapter.id), event('b', 0, chapter.id)];
const select = (id: string) => ({ id, reason: 'test', score: 1 });
const active = () => {};
const fail = () => { throw Error('unexpected failure'); };

it('merges atomically, rejects a stale merge and splits one level only', async () => {
    const db = new Dexie('tree-test') as ChatDatabase;
    db.version(1).stores({ events: 'id' });
    const entries = [event('a', 0), event('b', 0)];
    await db.events.bulkAdd(entries);
    const group = event('one', 1);
    await mergeEvents(db, entries, group);
    await expect(mergeEvents(db, entries, event('two', 1))).rejects.toThrow();
    expect(await db.events.count()).toBe(3);
    await db.events.add(event('other', 1));
    await mergeEvents(db, [group, event('other', 1)], root);
    await removeEvents(db, [root.id], true);
    expect(await db.events.get('a')).toMatchObject({ parent_id: 'one', is_archived: true });
    expect((await db.events.get('one'))?.is_archived).toBe(false);
    await setParent(db, ['a'], 'other');
    expect((await db.events.get('a'))?.parent_id).toBe('other');
    await expect(setParent(db, ['a'], 'b')).rejects.toThrow();
    await db.delete();
});

it('only suppresses a parent when every direct child is selected', () => {
    expect(renderSummaries(events, ['chapter','a'])).toContain('chapter');
    const rendered = renderSummaries(events, ['chapter','other','a','b','b']);
    expect(rendered).toBe('<summary>\na\n\nb\n\nother\n</summary>');
    expect(renderSummaries(events)).toBe('<summary>\nvolume\n</summary>');
    expect(() => validateLinks([chapter])).toThrow();
});

it.each([1, 2, 3])('uses exactly %i successful calls for a complete path', async depth => {
    const path = Array.from({ length: depth + 1 }, (_, i) => event(String(i), i, i === depth ? undefined : String(i+1)));
    const request = vi.fn(async (items: EventNode[]) => items.map(e => select(e.id)));
    expect(await recallTree(path, 3, 1, request, active, fail)).toHaveLength(depth);
    expect(request).toHaveBeenCalledTimes(depth);
});

it('keeps unlinked archives searchable and never retries an explicit empty decision', async () => {
    const request = vi.fn(async (_items: EventNode[], _round: number, _attempt: number) => []);
    await recallTree([...events, { ...event('legacy', 0), is_archived: true }], 3, 1, request, active, fail);
    expect(request.mock.calls.map(([items, round, attempt]) => [round, attempt, items.map(e => e.id)])).toEqual([
        [1, 0, ['chapter', 'other']],
        [2, 0, ['legacy']],
    ]);
});

it('retries only the failed round and returns the checkpoint when retries are exhausted', async () => {
    const requests: number[] = [];
    const failed = vi.fn();
    const hits = await recallTree(events, 3, 1, async (_, round) => {
        requests.push(round);
        if (round === 2) throw Error('timeout');
        return [select('chapter')];
    }, active, failed);
    expect(hits).toEqual([select('chapter')]);
    expect(requests).toEqual([1,2,2]);
    expect(failed).toHaveBeenCalledOnce();
});

it('recovers after an empty body and expands siblings in a single request', async () => {
    const calls: string[][] = [];
    const hits = await recallTree([...events, event('c', 0, 'other')], 2, 1, async (items, round, attempt) => {
        calls.push(items.map(e => e.id));
        if (round === 2 && !attempt) throw Error('empty response');
        return items.map(e => select(e.id));
    }, active, fail);
    expect(calls).toEqual([['chapter', 'other'], ['a', 'b', 'c'], ['a', 'b', 'c']]);
    expect(hits).toHaveLength(5);
});

it('stops at the configured depth without re-running earlier rounds', async () => {
    const hits = await recallTree(events, 1, 1, async () => [select('chapter')], active, fail);
    expect(hits).toEqual([select('chapter')]);
});
