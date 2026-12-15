import { expect, it, vi } from 'vitest';
import { HierarchyRecall } from '@/modules/workflow/steps/rag/HierarchyRecall';
import type { JobContext } from '@/modules/workflow/core/JobContext';
import { createEventSlice } from '@/state/memory/slices/eventSlice';

const env = vi.hoisted(() => ({
    db: { events: { toArray: vi.fn(), bulkAdd: vi.fn() } },
    send: vi.fn(),
}));
vi.mock('@/state/memory/slices/coreSlice', () => ({ getCurrentDb: () => env.db, tryGetCurrentDb: () => env.db }));
vi.mock('@/integrations/tavern', () => ({ getCurrentChatId: () => 'test' }));
vi.mock('@/config/settings', () => ({ SettingsManager: { get: () => ({}) } }));
vi.mock('@/config/types/defaults', () => ({ getBuiltInTemplateByCategory: vi.fn() }));
vi.mock('@/integrations/llm/PromptLoader', () => ({ PromptLoader: {
    init: vi.fn(), getAllTemplates: () => [{
        id: 'custom', category: 'preprocessing', boundPresetId: 'existing-preset',
        systemPrompt: 'Select', userPromptTemplate: '{{engramIndex}} {{userInput}}',
    }, {
        id: 'layered', category: 'hierarchy',
        systemPrompt: 'Round {{engramRecallRound}} <recall_decision>',
        userPromptTemplate: '{{engramParentReasons}}\n{{engramIndex}}',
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
    expect(second.system).toContain('Select');
    expect(second.user).toContain('what happened?');
    expect(second.user).toContain('"reason":"test"');
    expect(second.user).toContain('"id":"' + records[1].id + '"');
    expect([first.presetId, second.presetId]).toEqual(['existing-preset', 'existing-preset']);
    expect(JSON.parse(context.extractedTags!.recall_decision).recalls).toHaveLength(2);
    expect(context.output).toBeUndefined();
});

it('passes only the direct parent decisions, with one shared reason per sibling group', async () => {
    env.send.mockReset();
    const entry = (id: string, level: number, parent_id?: string) => ({
        id, level, parent_id, is_archived: !!parent_id, timestamp: 1, structured_kv: { event: id },
    });
    env.db.events.toArray.mockResolvedValue([
        entry('book', 3), entry('volume', 2, 'book'), entry('chapter', 1, 'volume'),
        entry('first', 0, 'chapter'), entry('second', 0, 'chapter'), entry('legacy', 0, 'missing'),
    ]);
    const context: JobContext = {
        id: 'job', trigger: 'manual', config: { recallDb: env.db, cancelled: () => false, templateId: 'layered' },
        input: { text: 'what happened?' }, metadata: { startTime: 0, stepsExecuted: [], jumpCount: 0 },
    };
    const hit = (id: string) => ({ id, score: 0.8, reason: 'reason-' + id });
    for (const recalls of [[hit('volume'), hit('legacy')], [hit('chapter')], []]) {
        env.send.mockReturnValueOnce('<recall_decision>' + JSON.stringify({ recalls }) + '</recall_decision>');
    }
    await new HierarchyRecall(3, 0).execute(context);
    const prompts = env.send.mock.calls.map(([prompt]) => prompt);
    expect(prompts.map(p => p.system)).toEqual([1, 2, 3].map(i => 'Round ' + i + ' <recall_decision>'));
    expect(prompts[0].user).toContain('[]');
    expect(prompts[1].user).toContain('reason-volume');
    expect(prompts[1].user).not.toContain('reason-legacy');
    expect(prompts[2].user).not.toContain('reason-volume');
    expect(prompts[2].user.match(/reason-chapter/g)).toHaveLength(1);
    expect(prompts[2].user.match(/parent="chapter"/g)).toHaveLength(2);
});

it('keeps mixed-depth candidates separate and renders only eligible summaries', async () => {
    env.send.mockReset();
    const entry = (id: string, level: number, parent_id?: string) => ({
        id, summary: id, level, parent_id, is_archived: !!parent_id, timestamp: 1,
    });
    env.db.events.toArray.mockResolvedValue([
        entry('volume', 2), entry('chapter', 1, 'volume'), entry('ignored', 1, 'volume'),
        entry('detail', 0, 'chapter'), entry('hidden', 0, 'ignored'),
        entry('standalone', 1), entry('recent', 0, 'standalone'), entry('active', 0),
    ]);
    const context: JobContext = {
        id: 'job', trigger: 'manual', config: { recallDb: env.db, cancelled: () => false, templateId: 'layered' },
        input: { text: 'what happened?' }, metadata: { startTime: 0, stepsExecuted: [], jumpCount: 0 },
    };
    for (const ids of [['chapter', 'recent'], ['detail', 'recent', 'hidden']]) {
        const recalls = ids.map(id => ({ id, score: 1, reason: 'why-' + id }));
        env.send.mockReturnValueOnce('<recall_decision>' + JSON.stringify({ recalls }) + '</recall_decision>');
    }
    await new HierarchyRecall(3, 0).execute(context);
    const prompts = env.send.mock.calls.map(([prompt]) => prompt.user);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('L1');
    expect(prompts[0]).not.toContain('recent');
    expect(prompts[1]).toContain('L0');
    expect(prompts[1]).toContain('why-chapter');
    expect(prompts[1]).not.toContain('why-recent');
    expect(prompts[1]).toContain('id="recent"');
    expect(prompts[1]).not.toContain('hidden');
    const ids = JSON.parse(context.extractedTags!.recall_decision).recalls.map(({ id }: { id: string }) => id);
    expect(ids.sort()).toEqual(['chapter', 'detail', 'recent']);
    const store = createEventSlice(vi.fn(), vi.fn(), {} as any);
    expect(await store.getEventSummaries(ids)).toBe('<summary>\nvolume\n\n  detail\n\nrecent\n\nactive\n</summary>');
});
