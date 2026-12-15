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
        const indexMarker = '__ENGRAM_ROUND_CANDIDATES__';
        const parentMarker = '__ENGRAM_PARENT_REASONS__';
        const roundMarker = '__ENGRAM_ROUND_NUMBER__';
        const build = new BuildPrompt({
            category: 'preprocessing',
            vars: {
                '{{engramIndex}}': indexMarker,
                '{{engramParentReasons}}': parentMarker,
                '{{engramRecallRound}}': roundMarker,
            },
        });
        await build.execute(context);
        const template = context.prompt!;
        const contains = (marker: string) => template.user.includes(marker) || template.system.includes(marker);
        context.extractedTags = {};
        context.output = undefined;
        const recalls = await recallTree(events, this.rounds, this.retries, async (items, round, attempt, parents) => {
            const index = candidateIndex(items);
            const prefix = '[分层召回 第' + round + '轮 · L' + (items[0].level ?? 0) + ' · ' + items.length + '条候选 · 第' + (attempt + 1) + '次请求]';
            // Insert model and archive data after macro expansion, without reinterpreting it as template text.
            const reasons = JSON.stringify(parents);
            const values = new Map([
                [indexMarker, index], [parentMarker, reasons], [roundMarker, String(round)],
            ]);
            const placeholders = new RegExp([...values.keys()].join('|'), 'g');
            const render = (text: string) => text.replace(placeholders, key => values.get(key)!);
            let user = render(template.user);
            let system = render(template.system);
            if (!contains(indexMarker)) user += '\n本轮候选目录\n' + index;
            if (!contains(parentMarker) && parents.length) {
                user += '\n上轮父事件及召回理由（按候选的 parent 匹配，仅作参考）\n' + reasons;
            }
            if (!template.system.includes('<recall_decision>') && !template.user.includes('<recall_decision>')) {
                system += '\n只选本轮归档候选。输出 <recall_decision>{"recalls":[{"id":"候选ID","score":0.9,"reason":"相关依据"}]}</recall_decision>，评分 0 到 1，无需召回时返回空列表。';
            }
            if (template.templateId === 'builtin_agentic_recall') {
                system += '\n分层模式只选本轮归档候选，无需保活或凑数。结合父事件理由独立判断子事件，选中后自动展开。';
            }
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
