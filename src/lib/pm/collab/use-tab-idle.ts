'use client';

/**
 * Is this tab idle for "Here now" (Islestone module A28c; Islestone's
 * `use-tab-idle.ts`, sub-phase 4.3c, same licensor; its owner decision 435): no
 * input and the tab hidden for 2 minutes. A hidden tab takes no input, so the
 * tab is idle once it has stayed hidden for `PRESENCE_IDLE_AFTER_MS`, and is
 * present again the moment it is shown.
 */
import { useEffect, useState } from 'react';

import { PRESENCE_IDLE_AFTER_MS } from './presence';

export function useTabIdle(): boolean {
    const [idle, setIdle] = useState(false);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const onVisibility = () => {
            if (timer) clearTimeout(timer);
            timer = null;
            if (document.visibilityState === 'hidden') timer = setTimeout(() => setIdle(true), PRESENCE_IDLE_AFTER_MS);
            else setIdle(false);
        };
        onVisibility();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            if (timer) clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, []);
    return idle;
}
