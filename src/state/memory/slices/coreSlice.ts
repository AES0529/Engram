import { chatManager } from '@/data/ChatManager';
import { type ChatDatabase, deleteDatabase, getDbForChat, tryGetDbForChat } from '@/data/db';
import type { EventNode } from '@/data/types/graph';
import { getCurrentChatId } from '@/integrations/tavern';
import type { StateCreator } from 'zustand';

export interface CoreState {
    currentChatId: string | null;
    lastSummarizedFloor: number;
    isProcessing: boolean;
    recentEvents: EventNode[];

    // Actions
    initChat: () => Promise<ChatDatabase | null>;
    setLastSummarizedFloor: (floor: number) => Promise<void>;
    setProcessing: (isProcessing: boolean) => void;
    reset: () => void;
    clearChatDatabase: () => Promise<void>;
    deleteChatDatabase: () => Promise<void>;

    // V0.6 Compat
    resolveScope: (chatId: string, characterName?: string) => Promise<{ id: number }>;
    currentScope: { id: number } | null;
}

/**
 * 获取当前聊天的数据库实例 (会自动创建)
 */
export function getCurrentDb(): ChatDatabase | null {
    const chatId = getCurrentChatId();
    if (!chatId) {return null;}
    return getDbForChat(chatId);
}

/**
 * 尝试获取当前聊天的数据库实例 (不会自动创建)
 */
export function tryGetCurrentDb(): ChatDatabase | null {
    const chatId = getCurrentChatId();
    if (!chatId) {return null;}
    return tryGetDbForChat(chatId);
}

export const createCoreSlice: StateCreator<any, [], [], CoreState> = (set, get) => {
    let generation = 0;
    let loading: { chatId: string; promise: Promise<ChatDatabase | null> } | null = null;

    return ({
    clearChatDatabase: async () => {
        let db = getCurrentDb();
        if (!db) {
            // Try to initialize it if missing
            db = await get().initChat();
            if (!db) {
                console.warn('[MemoryStore] No database available to clear');
                return;
            }
        }

        try {
            await db.transaction('rw', db.events, db.entities, db.meta, async () => {
                await db.events.clear();
                await db.entities.clear();
                await db.meta.clear();
            });
            set({
                lastSummarizedFloor: 0,
                recentEvents: []
            });
            console.info('[MemoryStore] Database cleared successfully');
        } catch (e) {
            console.error('[MemoryStore] Failed to clear database:', e);
            throw e;
        }
    },
    currentChatId: null,
    currentScope: null,
    deleteChatDatabase: async () => {
        const chatId = get().currentChatId || getCurrentChatId();
        if (!chatId) {
            throw new Error('未连接到聊天，无法删除');
        }

        try {
            await deleteDatabase(chatId);
            get().reset();
            console.info('[MemoryStore] Database deleted successfully');
        } catch (e) {
            console.error('[MemoryStore] Failed to delete database:', e);
            throw e;
        }
    },
    initChat: async () => {
        const chatId = getCurrentChatId();
        if (!chatId) {
            get().reset();
            return null;
        }
        if (loading?.chatId === chatId) {return loading.promise;}
        if (chatId === get().currentChatId) {return getDbForChat(chatId);}

        const request = ++generation;
        // Never expose the previous chat's pointer while the new one is loading.
        set({ currentChatId: null, currentScope: null, lastSummarizedFloor: 0, recentEvents: [] });
        const promise = (async () => {
            const state = await chatManager.getState();
            if (request !== generation || getCurrentChatId() !== chatId) {
                return null;
            }
            set({
                currentChatId: chatId,
                currentScope: { id: 1 },
                lastSummarizedFloor: state.last_summarized_floor,
                recentEvents: []
            });
            return getDbForChat(chatId);
        })();
        loading = { chatId, promise };
        try {
            return await promise;
        } finally {
            if (loading?.promise === promise) {loading = null;}
        }
    },

    isProcessing: false,

    lastSummarizedFloor: 0,

    recentEvents: [],

    reset: () => {
        ++generation;
        loading = null;
        set({
            currentChatId: null,
            currentScope: null,
            lastSummarizedFloor: 0,
            isProcessing: false,
            recentEvents: []
        });
    },

    resolveScope: async (chatId, _characterName) => {
        if (chatId !== getCurrentChatId() || !await get().initChat()) {
            throw new Error('聊天已切换或尚未就绪');
        }
        return { id: 1 };
    },

    setLastSummarizedFloor: async (floor) => {
        const chatId = getCurrentChatId();
        if (!await get().initChat() || getCurrentChatId() !== chatId) {
            throw new Error('聊天已切换或尚未就绪');
        }
        const request = generation;
        await chatManager.updateState({ last_summarized_floor: floor });
        if (request === generation && getCurrentChatId() === chatId) {
            set({ lastSummarizedFloor: floor });
        }
    },

    setProcessing: (isProcessing) => set({ isProcessing })
    });
};
