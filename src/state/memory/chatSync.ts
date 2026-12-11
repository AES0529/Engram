import { Logger } from '@/core/logger';
import { EventBus, TavernEventType } from '@/integrations/tavern/core/events';
import { useMemoryStore } from '@/state/memoryStore';

let subscribed = false;

export async function initializeMemoryChatSync(): Promise<void> {
    const reload = async () => {
        useMemoryStore.getState().reset();
        try {
            await useMemoryStore.getState().initChat();
        } catch (error) {
            Logger.warn('MemoryStore', '加载聊天总结指针失败', error);
        }
    };
    if (!subscribed) {
        EventBus.on(TavernEventType.CHAT_CHANGED, reload);
        EventBus.on(TavernEventType.APP_READY, reload);
        subscribed = true;
    }
    await reload();
}
