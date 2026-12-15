import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it, vi } from 'vitest';
import { MemoryAdapter } from '@/modules/search/adapters/MemoryAdapter';
import { SaveEvent } from '@/modules/workflow/steps/persistence/SaveEvent';
import type { JobContext } from '@/modules/workflow/core/JobContext';

const db = new Dexie('memory-access-test');
db.version(1).stores({ events: 'id, timestamp' });
vi.mock('@/integrations/tavern', () => ({ getCurrentChatId: () => 'test' }));
vi.mock('@/data/db', () => ({ tryGetDbForChat: () => db }));
vi.mock('@/state/memoryStore', () => ({
    useMemoryStore: { getState: () => ({ initChat: async () => db }) },
}));
vi.mock('@/ui/services/NotificationService', () => ({ notificationService: {} }));
vi.mock('@/core/utils/JsonParser', () => ({
    RobustJsonParser: { parse: () => { throw new SyntaxError('invalid event'); } },
}));

it('searches the five most recent matching summaries in descending timestamp order', async () => {
    try {
        await db.table('events').bulkAdd([3, 2, 5, 7, 6, 1, 4].map(timestamp => ({
            id: String(timestamp), timestamp, summary: timestamp === 6 ? 'unrelated' : 'Alice',
        })));
        const results = await new MemoryAdapter().search('alice');
        expect(results.map(r => r.id)).toEqual(['memory-7', 'memory-5', 'memory-4', 'memory-3', 'memory-2']);
    } finally {
        await db.delete();
    }
});

it('retains the original error when event parsing throws', async () => {
    await expect(new SaveEvent().execute({ output: 'broken' } as JobContext))
        .rejects.toMatchObject({ cause: new SyntaxError('invalid event') });
});
