import type { SearchAdapter, SearchResult } from '../SearchService';
import { Target, Zap } from 'lucide-react';

export class LogAdapter implements SearchAdapter {
    async search(query: string): Promise<SearchResult[]> {
        const lowerQuery = query.toLowerCase().trim();
        const keywords = ['log', 'debug', 'error', 'warn', 'info', 'dev'];

        if (keywords.some(k => k.includes(lowerQuery)) || lowerQuery.includes('log')) {
            return this.getLogActions();
        }
        return [];
    }

    private getLogActions(): SearchResult[] {
        return [
            {
                action: (nav) => nav('devlog:model'),
                description: '查看 LLM 请求和响应',
                icon: Zap,
                id: 'log-view-all',
                score: 9,
                title: '查看模型日志',
                type: 'log'
            },
            {
                id: 'log-recall',
                type: 'log',
                title: '查看召回日志',
                description: '查看召回命中条目和得分',
                icon: Target,
                action: (nav) => nav('devlog:recall'),
                score: 8
            }
        ];
    }
}
