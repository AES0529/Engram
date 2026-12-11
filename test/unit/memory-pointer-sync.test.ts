import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

const mocks = vi.hoisted(() => ({
    chatId: 'A' as string | null,
    read: vi.fn(),
    write: vi.fn().mockResolvedValue(undefined),
    handlers: new Map<string, () => Promise<void>>(),
    store: null as any,
}));
vi.mock('@/data/ChatManager', () => ({ chatManager: { getState: mocks.read, updateState: mocks.write } }));
vi.mock('@/data/db', () => ({
    getDbForChat: (id: string) => ({ id }),
    tryGetDbForChat: vi.fn(), deleteDatabase: vi.fn(),
}));
vi.mock('@/state/memoryStore', () => ({ useMemoryStore: { getState: () => mocks.store.getState() } }));
vi.mock('@/integrations/tavern/core/events', () => ({
    TavernEventType: { CHAT_CHANGED: 'changed', APP_READY: 'ready' },
    EventBus: { on: (event: string, fn: () => Promise<void>) => mocks.handlers.set(event, fn) },
}));
vi.mock('@/integrations/tavern', async () => {
    const { ChatHistoryHelper } = await import('@/integrations/tavern/chat/chatHistory');
    return {
        getCurrentChatId: () => mocks.chatId,
        getCurrentCharacter: () => null,
        getCurrentChat: () => [],
        MacroService: {
            getChatHistory: ChatHistoryHelper.getChatHistory.bind(ChatHistoryHelper),
            getSummaries: () => '', getEntityStates: () => '',
        },
    };
});
vi.mock('@/modules/workflow/steps', () => ({ regexProcessor: { process: (text: string) => text } }));
vi.mock('@/config/settings', () => ({ SettingsManager: { get: () => ({ floorInterval: 4 }) } }));
vi.mock('@/integrations/tavern/worldbook', () => ({ WorldInfoService: { getScopes: () => ({}) } }));
vi.mock('@/integrations/llm/PromptLoader', () => ({ PromptLoader: { getAllTemplates: () => [] } }));

import { createCoreSlice } from '@/state/memory/slices/coreSlice';
import { initializeMemoryChatSync } from '@/state/memory/chatSync';
import { FetchContext } from '@/modules/workflow/steps/context/FetchContext';

function deferred() {
    let resolve!: (value: { last_summarized_floor: number }) => void;
    const promise = new Promise<{ last_summarized_floor: number }>(r => { resolve = r; });
    return { resolve, promise };
}
function context(input = {}) {
    return { input, config: {}, metadata: {}, data: {} } as any;
}

beforeEach(() => {
    mocks.chatId = 'A';
    mocks.read.mockReset().mockResolvedValue({ last_summarized_floor: 5 });
    mocks.write.mockClear();
    mocks.store = createStore(createCoreSlice);
    (window as any).SillyTavern.getContext.mockReturnValue({
        chat: Array.from({ length: 6 }, (_, i) => ({ mes: `floor-${i + 1}` })),
    });
});

describe('summary pointer hydration and recall', () => {
    it('restores the saved pointer at startup without rewriting it', async () => {
        await initializeMemoryChatSync();
        expect(mocks.store.getState().lastSummarizedFloor).toBe(5);
        expect(mocks.write).not.toHaveBeenCalled();
    });
    it('waits for hydration before building recall history, sharing the pending read', async () => {
        const pending = deferred();
        mocks.read.mockReturnValue(pending.promise);
        const init = mocks.store.getState().initChat();
        const job = context();
        const run = new FetchContext().execute(job);
        expect(job.input.chatHistory).toBeUndefined();
        pending.resolve({ last_summarized_floor: 5 });
        await Promise.all([init, run]);
        expect(mocks.read).toHaveBeenCalledTimes(1);
        expect(job.input.chatHistory).toBe('floor-6');
    });
    it('reloads on chat changes, including same-chat reloads and genuine zero', async () => {
        await initializeMemoryChatSync();
        mocks.chatId = 'B';
        mocks.read.mockResolvedValue({ last_summarized_floor: 3 });
        await mocks.handlers.get('changed')!();
        expect(mocks.store.getState().lastSummarizedFloor).toBe(3);
        mocks.read.mockResolvedValue({ last_summarized_floor: 0 });
        await mocks.handlers.get('changed')!();
        const job = context();
        await new FetchContext().execute(job);
        expect(job.input.chatHistory).toBe('floor-3\n\nfloor-4\n\nfloor-5\n\nfloor-6');
    });
    it('loads the chat on APP_READY if startup had no chat', async () => {
        mocks.chatId = null;
        await initializeMemoryChatSync();
        mocks.chatId = 'A';
        await mocks.handlers.get('ready')!();
        expect(mocks.store.getState().lastSummarizedFloor).toBe(5);
    });
    it('discards a delayed old-chat read and cancels its recall', async () => {
        const old = deferred();
        mocks.read.mockReturnValueOnce(old.promise);
        const job = context();
        const run = new FetchContext().execute(job);
        const rejected = expect(run).rejects.toThrow('聊天已切换');
        mocks.chatId = 'B';
        mocks.read.mockResolvedValue({ last_summarized_floor: 2 });
        await mocks.store.getState().initChat();
        old.resolve({ last_summarized_floor: 5 });
        await rejected;
        expect(mocks.store.getState().currentChatId).toBe('B');
        expect(mocks.store.getState().lastSummarizedFloor).toBe(2);
        expect(job.input.chatHistory).toBeUndefined();
    });
    it('does not let a pending load overwrite a manual pointer update', async () => {
        const pending = deferred();
        mocks.read.mockReturnValue(pending.promise);
        const init = mocks.store.getState().initChat();
        const update = mocks.store.getState().setLastSummarizedFloor(4);
        pending.resolve({ last_summarized_floor: 5 });
        await Promise.all([init, update]);
        expect(mocks.store.getState().lastSummarizedFloor).toBe(4);
        expect(mocks.write).toHaveBeenCalledWith({ last_summarized_floor: 4 });
    });
    it('preserves explicit ranges and external imports without hydrating', async () => {
        const range = context({ range: [2, 3] });
        await new FetchContext().execute(range);
        expect(range.input.chatHistory).toBe('floor-2\n\nfloor-3');
        const imported = context({ isImport: true, text: 'imported text' });
        await new FetchContext().execute(imported);
        expect(imported.input.chatHistory).toBe('imported text');
        expect(mocks.read).not.toHaveBeenCalled();
    });
});
