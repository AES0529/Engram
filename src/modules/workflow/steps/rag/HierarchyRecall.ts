import { RobustJsonParser } from '@/core/utils/JsonParser';
import { candidateIndex, recallTree } from '@/modules/memory/recallTree';
import { getCurrentDb } from '@/state/memory/slices/coreSlice';
import { notificationService } from '@/ui/services/NotificationService';
import type { JobContext } from '../../core/JobContext';
import { BuildPrompt } from '../context/BuildPrompt';
import { LlmRequest } from '../execution/LlmRequest';
import { CleanRegex } from '../processing/CleanRegex';
import { ExtractTags } from '../processing/ExtractTags';

export class HierarchyRecall {
    // UserReview jumps back to BuildPrompt on a manual reroll.
    name = 'BuildPrompt';

    constructor(private rounds: number, private retries: number) {}

    async execute(context: JobContext) {
        const db = context.config.recallDb;
        const checkActive = () => {
            if (!db || db !== getCurrentDb() || context.config.cancelled() || context.signal?.cancelled) {
                throw Error('UserCancelled');
            }
        };
        checkActive();
        const events = await db.events.toArray();
        checkActive();
        const marker = '__ENGRAM_ROUND_CANDIDATES__';
        const build = new BuildPrompt({ category: 'preprocessing', vars: { '{{engramIndex}}': marker } });
        await build.execute(context);
        const template = context.prompt!;
        const hasIndex = template.user.includes(marker) || template.system.includes(marker);
        context.extractedTags = {};
        context.output = undefined;
        const recalls = await recallTree(events, this.rounds, this.retries, async (items, round, attempt) => {
            const index = candidateIndex(items);
            const prefix = '[分层召回 第' + round + '轮 · ' + items.length + '条候选 · 第' + (attempt + 1) + '次请求]';
            const user = round === 1
                ? template.user.replaceAll(marker, () => index) + (hasIndex ? '' : '\n' + index)
                : ['最近对话', context.input.chatHistory, '本轮输入', context.input.text, '下级候选', index].join('\n');
            const rules = '只选本轮目录中相关的归档 ID。相关摘要会被保留并自动展开。无需召回时返回空数组。输出 <recall_decision>{"recalls":[{"id":"候选ID","score":0.9,"reason":"相关依据"}]}</recall_decision>，评分范围 0 到 1。';
            const system = round === 1 ? template.system.replaceAll(marker, () => index) + '\n' + rules : rules;
            const job: JobContext = {
                ...context, prompt: { ...template, user: prefix + '\n' + user, system },
                llmResponse: undefined, cleanedContent: undefined, extractedTags: {},
            };
            await new LlmRequest().execute(job);
            checkActive();
            await new CleanRegex('output').execute(job);
            await new ExtractTags(['output', 'query', 'recall_decision']).execute(job);
            const raw = job.extractedTags?.recall_decision || job.cleanedContent || '';
            if (!raw.trim()) throw Error('模型返回空响应');
            const result = RobustJsonParser.parse(raw);
            if (round === 1) {
                context.extractedTags = job.extractedTags;
                context.output = job.output;
                context.llmResponse = job.llmResponse;
            }
            return result?.recalls;
        }, checkActive, round => {
            notificationService.warning('第 ' + round + ' 轮召回失败，保留此前已选记忆', 'Engram');
        });
        checkActive();
        // Review only the rewritten user text, never insert the decision JSON into chat.
        context.cleanedContent = context.extractedTags?.output || context.input.text || '';
        context.extractedTags = { ...context.extractedTags, recall_decision: JSON.stringify({ recalls }) };
    }
}
