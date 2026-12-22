'use client';

/** One part of the setup view (Inflect Business P19): what it is, its one action, and its content. */
import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';

export function SetupSection({ id, title, description, action, children }: { id: string; title: string; description: string; action?: ReactNode; children: ReactNode }) {
    return (
        <Card className="space-y-default" id={id} data-testid={id}>
            <div className="flex flex-wrap items-start justify-between gap-compact">
                <div className="min-w-0 flex-1 space-y-tight">
                    <Heading level={2}>{title}</Heading>
                    <p className="text-sm text-content-muted">{description}</p>
                </div>
                {action}
            </div>
            {children}
        </Card>
    );
}
