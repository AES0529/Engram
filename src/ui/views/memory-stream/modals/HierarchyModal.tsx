import React, { useMemo, useState } from 'react';
import { SettingsManager } from '@/config/settings';
import type { EventNode } from '@/data/types/graph';
import { MacroService } from '@/integrations/tavern';
import { PromptLoader } from '@/integrations/llm/PromptLoader';
import { eventTrimmer } from '@/modules/memory/EventTrimmer';
import { buildTree, removeEvents, setParent } from '@/modules/memory/hierarchy';
import { getCurrentDb } from '@/state/memory/slices/coreSlice';
import { SimpleModal } from '@/ui/components/feedback/SimpleModal';
import type { useMemoryStream } from '../hooks/useMemoryStream';

export function HierarchyModal({ ms, close }: { ms: ReturnType<typeof useMemoryStream>; close: () => void }) {
    const [db] = useState(getCurrentDb);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [parent, chooseParent] = useState('');
    const [template, setTemplate] = useState('builtin_trim');
    const [open, setOpen] = useState(new Set<string>());
    const tree = useMemo(() => buildTree(ms.events), [ms.events]);
    const selected = ms.events.filter(e => ms.checkedIds.has(e.id));
    const level = selected[0]?.level;
    const same = selected.length > 0 && selected.every(e => e.level === level && !e.is_locked);
    const canMerge = same && selected.length >= 2 && selected.every(e => !e.is_archived && !e.parent_id);
    const templates = useMemo(() => {
        PromptLoader.init();
        const all = [...PromptLoader.getAllTemplates(), ...(SettingsManager.get('apiSettings')?.promptTemplates ?? [])];
        return [...new Map(all.filter(t => t.category === 'trim').map(t => [t.id, t])).values()];
    }, []);
    const title = (e: EventNode) => 'L' + e.level + ' · #' + (e.source_range?.start_index ?? '?') + '–' + (e.source_range?.end_index ?? '?') +
        ' ' + (e.structured_kv.event && e.structured_kv.event !== '精简合并' ? e.structured_kv.event : e.summary.slice(0, 38));

    async function run(action: (database: NonNullable<typeof db>) => Promise<unknown>) {
        setBusy(true);
        setMessage('');
        try {
            if (!db || db !== getCurrentDb()) throw Error('聊天已更换，请重新打开');
            await action(db);
            ms.setCheckedIds(new Set());
            chooseParent('');
            await ms.loadEvents();
            await MacroService.refreshCache([]);
            setMessage('已更新记忆层级');
        } catch (error) {
            setMessage(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    }

    function toggle(ids: Set<string>, id: string) {
        const next = new Set(ids);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    }

    function row(event: EventNode): React.ReactNode {
        const children = tree.children.get(event.id) ?? [];
        const expanded = open.has(event.id);
        return <div key={event.id} className="border-l border-border pl-2">
            <div className="flex items-center gap-2 py-2">
                <input type="checkbox" checked={ms.checkedIds.has(event.id)}
                    aria-label={title(event)} onChange={() => ms.setCheckedIds(ids => toggle(ids, event.id))} />
                <button className="text-left flex-1 min-w-0" onClick={() => setOpen(toggle(open, event.id))}>
                    {expanded ? '▾ ' : '▸ '}{title(event)}
                    <span className="ml-2 text-muted-foreground">{children.length ? children.length + ' 条子项 · ' : ''}
                        {event.is_locked ? '锁定 · ' : ''}{event.is_archived ? event.parent_id ? '归档' : '待挂接' : '默认显示'}</span>
                </button>
                {children.length > 0 && !event.parent_id && <button className="text-primary" onClick={() => {
                    if (window.confirm('拆分并移除该卷摘要？只恢复直接子项，保留下级关系。')) {
                        void run(database => removeEvents(database, [event.id], true));
                    }
                }}>拆分</button>}
            </div>
            {expanded && <div className="pl-2">
                <p className="text-muted-foreground whitespace-pre-wrap break-words mb-2">{event.summary}</p>
                {children.map(row)}
            </div>}
        </div>;
    }

    function backup() {
        const events = ms.events.map(({ embedding, ...event }) => ({ ...event, is_embedded: false }));
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify({ events })], { type: 'application/json' }));
        link.download = 'Engram-events-' + Date.now() + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    return <SimpleModal title="记忆层级" isOpen onClose={() => !busy && close()} maxWidth="max-w-3xl">
        <fieldset disabled={busy} className="text-xs space-y-3 min-w-0">
            <div className="flex flex-wrap items-center gap-3">
                <button onClick={backup}>导出事件备份</button>
                <button onClick={() => ms.setCheckedIds(new Set())}>清空选择（{selected.length}）</button>
                <button onClick={() => {
                    const group = ms.events.filter(e => !e.is_archived && !e.is_locked && !e.parent_id && e.level === (level ?? 0));
                    ms.setCheckedIds(new Set(group.slice(0, 5).map(e => e.id)));
                }}>选最早 5 条 L{level ?? 0}</button>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
                <select className="bg-background p-2 border rounded max-w-full" value={template} onChange={e => setTemplate(e.target.value)}>
                    {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <button className="bg-primary text-primary-foreground px-3 py-2 rounded disabled:opacity-40" disabled={!canMerge}
                    onClick={() => run(async () => {
                        const result = await eventTrimmer.trim(true, selected, template);
                        if (!result) throw Error('合并未完成，请检查模型日志');
                    })}>精简合并{canMerge ? ' → L' + (level + 1) : ''}</button>
            </div>
            <p className="text-muted-foreground">选择至少两条同级、未锁定、未归档的事件。可在 API 预设的提示词模板中编辑记忆精简并绑定模型。</p>
            <div className="flex flex-wrap gap-2 items-center">
                <select className="bg-background p-2 border rounded max-w-full flex-1 min-w-0" value={parent} onChange={e => chooseParent(e.target.value)}>
                    <option value="">选择已有上级</option>
                    {same && ms.events.filter(e => e.level === level + 1 && !e.is_locked).map(e =>
                        <option value={e.id} key={e.id}>{title(e)}</option>)}
                </select>
                <button disabled={!same || tree.byId.get(parent)?.level !== level + 1} className="text-primary disabled:opacity-40"
                    onClick={() => run(database => setParent(database, selected.map(e => e.id), parent))}>挂接并归档</button>
                <button disabled={!same || !selected.every(e => e.parent_id)} className="disabled:opacity-40"
                    onClick={() => run(database => setParent(database, selected.map(e => e.id)))}>解除挂接</button>
            </div>
            <p className="text-muted-foreground">挂接只修改归属，摘要请手动核对。解除挂接后保留归档状态。备份可通过事件导入追加恢复。</p>
            <div role="status">{busy ? '处理中…' : message}</div>
            <div className="overflow-auto max-h-[45vh]">{tree.roots.map(row)}</div>
        </fieldset>
    </SimpleModal>;
}
