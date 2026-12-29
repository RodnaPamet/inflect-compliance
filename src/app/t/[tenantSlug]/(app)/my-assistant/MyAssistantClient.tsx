'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';

import type { MyAssistant } from '@/app-layer/usecases/assistant-profile';
import { useAssistantOpen } from '@/components/assistant/assistant-open-context';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';

import { ChatsSection } from './ChatsSection';
import { InstructionsSection } from './InstructionsSection';
import { MemorySection } from './MemorySection';
import { MyDataSection } from './MyDataSection';

type Tab = 'chats' | 'instructions' | 'memory' | 'data';

const SECTION = { chats: ChatsSection, instructions: InstructionsSection, memory: MemorySection, data: MyDataSection } as const satisfies Record<Tab, unknown>;

/** One person's own page: what the assistant has from them, a part at a time. */
export function MyAssistantClient({ initial }: { initial: MyAssistant }) {
    const t = useTranslations('assistant.mine');
    const tCommon = useTranslations('common');
    const tenantHref = useTenantHref();
    const [mine, setMine] = useState(initial);
    // What the person changed here while the page was being read again is newer than what that read brings.
    const changes = useRef(0);
    const change = useCallback((next: SetStateAction<MyAssistant>) => {
        changes.current += 1;
        setMine(next);
    }, []);
    // The assistant's window opens over this page. What was asked there may have left something here, whichever part is shown.
    const apiUrl = useTenantApiUrl();
    const { open } = useAssistantOpen();
    const [seen, setSeen] = useState({ open, visits: 0 });
    if (open !== seen.open) setSeen({ open, visits: seen.visits + (open ? 0 : 1) });
    useEffect(() => {
        if (seen.visits === 0) return;
        const reading = new AbortController();
        const before = changes.current;
        void (async () => {
            const res = await fetch(apiUrl('/assistant/profile'), { signal: reading.signal }).catch(() => null);
            const now = res?.ok ? ((await res.json().catch(() => null)) as MyAssistant | null) : null;
            if (now !== null && !reading.signal.aborted && changes.current === before) setMine(now);
        })();
        return () => reading.abort();
    }, [seen.visits, apiUrl]);
    const [tab, setTab] = useState<Tab>(initial.chatsAllowed || initial.hasChats ? 'chats' : 'instructions');
    const Section = SECTION[tab];
    return (
        <EntityDetailLayout<Tab>
            id="my-assistant-page"
            breadcrumbs={[{ label: tCommon('sections.dashboard'), href: tenantHref('/dashboard') }, { label: t('title') }]}
            back={{ smart: true }}
            title={t('title')}
            tabs={[
                { key: 'chats', label: t('tabs.chats') },
                { key: 'instructions', label: t('tabs.instructions') },
                { key: 'memory', label: t('tabs.memory') },
                { key: 'data', label: t('tabs.data') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <Section mine={mine} visits={seen.visits} onChange={change} />
        </EntityDetailLayout>
    );
}
