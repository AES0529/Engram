import { expect, it, vi } from 'vitest';
import { HierarchyRecall } from '@/modules/workflow/steps/rag/HierarchyRecall';
import type { JobContext } from '@/modules/workflow/core/JobContext';
import { createEventSlice } from '@/state/memory/slices/eventSlice';

const env = vi.hoisted(() => ({
    db: { events: { toArray: vi.fn(), bulkAdd: vi.fn() } },
    send: vi.fn(),
}));
vi.mock('@/state/memory/slices/coreSlice', () => ({ getCurrentDb: () => env.db }));
vi.mock('@/integrations/tavern', () => ({ getCurrentChatId: () => 'test' }));
vi.mock('@/config/settings', () => ({ SettingsManager: { get: () => ({}) } }));
vi.mock('@/config/types/defaults', () => ({ getBuiltInTemplateByCategory: vi.fn() }));
vi.mock('@/integrations/llm/PromptLoader', () => ({ PromptLoader: {
    init: vi.fn(), getAllTemplates: () => [{
        id: 'custom', category: 'preprocessing', boundPresetId: 'existing-preset',
        systemPrompt: 'Select', userPromptTemplate: '{{engramIndex}} {{userInput}}',
    }],
} }));
vi.mock('@/modules/workflow/steps/execution/LlmRequest', () => ({ LlmRequest: class {
    async execute(context: JobContext) {
        context.llmResponse = { success: true, content: env.send(context.prompt) };
    }
} }));
vi.mock('@/ui/services/NotificationService', () => ({ notificationService: { warning: vi.fn() } }));
vi.mock('@/core/logger', () => ({ Logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

it('restores links with fresh IDs and reuses the API preset for both rounds', async () => {
    const store = createEventSlice(vi.fn(), vi.fn(), {} as any);
    const backup = JSON.stringify({ events: [
        { id: 'root', level: 2, summary: 'volume' },
        { id: 'chapter', parent_id: 'root', level: 1, summary: 'chapter', is_archived: true },
        { id: 'leaf', parent_id: 'chapter', level: 0, summary: 'detail', is_archived: true },
    ] });
    await store.importEventsFromJSON(backup);
    const records = env.db.events.bulkAdd.mock.calls[0][0];
    expect(records[0].id).not.toBe('root');
    expect(records[1].parent_id).toBe(records[0].id);
    expect(records[2].parent_id).toBe(records[1].id);
    env.db.events.toArray.mockResolvedValue(records);
    const context: JobContext = {
        id: 'job', trigger: 'manual', config: { recallDb: env.db, cancelled: () => false, templateId: 'custom' },
        input: { text: 'what happened?' }, metadata: { startTime: 0, stepsExecuted: [], jumpCount: 0 },
    };
    for (const { id } of records.slice(1)) {
        env.send.mockReturnValueOnce('<recall_decision>' + JSON.stringify({ recalls: [{ id, score: 1, reason: 'test' }] }) + '</recall_decision>');
    }
    await new HierarchyRecall(3, 0).execute(context);
    expect(env.send).toHaveBeenCalledTimes(2);
    const [first, second] = env.send.mock.calls.map(([prompt]) => prompt);
    expect(first.user).toContain(records[1].id);
    expect(first.user).not.toContain(records[2].id);
    expect(second.user).toContain(records[2].id);
    expect([first.presetId, second.presetId]).toEqual(['existing-preset', 'existing-preset']);
    expect(JSON.parse(context.extractedTags!.recall_decision).recalls).toHaveLength(2);
    expect(context.output).toBeUndefined();
});
