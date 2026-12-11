import React, { useState } from 'react';
import { Target, Zap } from 'lucide-react';
import { PageTitle } from '@/ui/components/display/PageTitle';
import { LayoutTabs } from '@/ui/components/layout/LayoutTabs';
import type { Tab } from '@/ui/components/layout/TabPills';
import { ModelLog } from './ModelLog';
import { RecallLog } from './RecallLog';

type TabType = 'model' | 'recall';
const TABS: Tab[] = [
    { icon: <Zap size={14} />, id: 'model', label: '模型日志' },
    { icon: <Target size={14} />, id: 'recall', label: '召回日志' },
];
const TAB_INFO: Record<TabType, { title: string; subtitle: string }> = {
    model: { subtitle: '查看 LLM 调用记录', title: '模型日志' },
    recall: { subtitle: '查看 RAG 召回记录', title: '召回日志' },
};

interface DevLogProps {
    initialTab?: string;
}

export const DevLog: React.FC<DevLogProps> = ({ initialTab }) => {
    // Legacy runtime links also land on model logs.
    const [activeTab, setActiveTab] = useState<TabType>(initialTab === 'recall' ? 'recall' : 'model');
    const currentInfo = TAB_INFO[activeTab];

    return (
        <div className="flex flex-col h-full">
            {/* 页面标题 */}
            <PageTitle
                breadcrumbs={['开发日志']}
                title={currentInfo.title}
                subtitle={currentInfo.subtitle}
                className="mb-2"
            />

            {/* Tab 切换 - 使用 LayoutTabs */}
            <LayoutTabs
                tabs={TABS}
                activeTab={activeTab}
                onChange={(id: string) => setActiveTab(id as TabType)}
            />

            {/* ========== 模型日志 Tab ========== */}
            {activeTab === 'model' && (
                <div className="flex-1 overflow-hidden">
                    <ModelLog />
                </div>
            )}

            {/* ========== 召回日志 Tab ========== */}
            {activeTab === 'recall' && (
                <div className="flex-1 overflow-hidden">
                    <RecallLog />
                </div>
            )}
        </div>
    );
};

