'use client';

/**
 * One step of the books' set-up (Inflect Business): its number and state, what
 * it is for in one sentence, what is recorded now, and the button that does
 * it. The step to do now is the only prominent one.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { SetupState } from '@/lib/erp/setup-ui';
import { useErpT } from '../_shared/use-erp-ui';

const STATE_VARIANT = { DONE: 'success', TODO: 'neutral', WAITING: 'warning', OPTIONAL: 'neutral', UNKNOWN: 'neutral' } as const;

export interface StepAct {
    label: string;
    onClick?: () => void;
    /** A page of its own does this step. */
    href?: string;
}

export function StepSection({
    id, number, title, description, state, next, act, more, blocked, children,
}: {
    id: string;
    number: number;
    title: string;
    description: string;
    state: SetupState;
    /** The step to do now. */
    next: boolean;
    /** Absent when the reader may not do it. */
    act?: StepAct;
    /** Smaller acts beside it. */
    more?: ReactNode;
    /** Who does this step, for somebody who may not. */
    blocked?: string;
    children?: ReactNode;
}) {
    const t = useErpT();
    const badge = next ? 'NEXT' : state;
    return (
        <Card className={next ? 'space-y-default border-border-emphasis' : 'space-y-default'} id={id} data-testid={id} aria-current={next ? 'step' : undefined}>
            <div className="min-w-0 space-y-tight">
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <Heading level={2}>{t('erp.setup.stepTitle', { number, title })}</Heading>
                    <StatusBadge variant={next ? 'info' : STATE_VARIANT[state]}>{t(`erp.setup.state.${badge}`)}</StatusBadge>
                </div>
                <p className="text-sm text-content-muted">{description}</p>
            </div>
            {children}
            {!act && blocked && state !== 'DONE' && <p className="text-sm text-content-muted" id={`${id}-blocked`}>{blocked}</p>}
            {(act || more) && (
                <div className="flex flex-wrap items-center gap-compact">
                    {act &&
                        (act.href ? (
                            <Link href={act.href} className={buttonVariants({ variant: next ? 'primary' : 'secondary' })} id={`${id}-act`}>
                                {act.label}
                            </Link>
                        ) : (
                            <Button variant={next ? 'primary' : 'secondary'} onClick={act.onClick} id={`${id}-act`}>
                                {act.label}
                            </Button>
                        ))}
                    {more}
                </div>
            )}
        </Card>
    );
}
