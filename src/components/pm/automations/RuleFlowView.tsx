'use client';

/**
 * The flow view's region on the Rules tab (Islestone module A36d; Islestone's
 * `RuleFlowView.tsx`, sub-phase 5.1c, same licensor): `AutomationFlowBuilder`
 * loaded with `next/dynamic` and `ssr: false`, so React Flow, its stylesheet and
 * dagre ship only when somebody opens the flow view, behind an error boundary that
 * points back to the list, which shows the same rules. The region is labelled and
 * described: the list and the rule's builder are the keyboard's way to everything
 * the flow view does.
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Component, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import type { RuleFlowProps } from './AutomationFlowBuilder';

const RuleFlow = dynamic(() => import('./AutomationFlowBuilder'), {
    ssr: false,
    loading: () => <Skeleton className="h-full min-h-96 w-full" />,
});

class FlowBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    override render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

export function RuleFlowView({ onShowList, ...props }: RuleFlowProps & { onShowList: () => void }) {
    const tFlow = useTranslations('modules.pm.automations.flow');
    return (
        <div role="region" aria-label={tFlow('regionLabel')} aria-describedby="pm-automation-flow-description" className="flex h-full min-h-0 flex-col" data-testid="pm-automation-flow">
            <p id="pm-automation-flow-description" className="sr-only">
                {props.manage ? tFlow('descriptionManage') : tFlow('descriptionView')}
            </p>
            <FlowBoundary
                fallback={
                    <div role="alert" className="flex items-center gap-tight p-4 text-sm text-content-muted">
                        <span>{tFlow('loadFailed')}</span>
                        <Button variant="secondary" text={tFlow('showList')} onClick={onShowList} />
                    </div>
                }
            >
                <RuleFlow {...props} />
            </FlowBoundary>
        </div>
    );
}
