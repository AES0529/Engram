import { expect, it } from 'vitest';
import type { EventNode } from '@/data/types/graph';
import { recallTree } from '@/modules/memory/recallTree';

function event(id: string, level: number, parent_id?: string, is_archived = !!parent_id) {
    return { id, level, parent_id, is_archived, summary: id, timestamp: 1 } as EventNode;
}

const events = [
    event('root', 2), event('A', 1, 'root'), event('B', 1, 'root'),
    event('a', 0, 'A'), event('b', 0, 'B'),
    event('C', 1), event('c', 0, 'C'), event('legacy', 0, undefined, true), event('active', 0),
];

async function run(data: EventNode[], choices: string[], limit = 3) {
    const rounds: string[][] = [];
    const reasons: string[][] = [];
    const hits = await recallTree(data, limit, 0, async (items, _round, _, parents) => {
        rounds.push(items.map(e => e.id).sort());
        reasons.push(parents.map(p => p.reason ?? ''));
        return items.filter(e => choices.includes(e.id)).map(e => ({ id: e.id, score: 1, reason: 'why ' + e.id }));
    }, () => {}, (_, error) => { throw error; });
    return { rounds, reasons, ids: hits.map(h => h.id).sort() };
}

it('groups independent and expanded archives at the same level only', async () => {
    expect(await run(events, ['A', 'a', 'b', 'c'])).toEqual({
        rounds: [['A', 'B'], ['a', 'c', 'legacy']],
        reasons: [[], ['why A']], ids: ['A', 'a', 'c'],
    });
});

it('keeps independent L0 candidates after an empty L1 selection', async () => {
    expect(await run(events, ['c'])).toEqual({
        rounds: [['A', 'B'], ['c', 'legacy']], reasons: [[], []], ids: ['c'],
    });
});

it('skips levels without candidates and respects the configured request limit', async () => {
    const data = [event('high', 3, undefined, true), ...events.slice(5)];
    expect((await run(data, [])).rounds).toEqual([['high'], ['c', 'legacy']]);
    expect((await run(events, ['A'], 1)).rounds).toEqual([['A', 'B']]);
    expect((await run(events.slice(5), [])).rounds).toEqual([['c', 'legacy']]);
});
