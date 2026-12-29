/**
 * What an agent that runs here is doing on a work item (Islestone module
 * 6.3c2), read from the session the server answers with. Client-safe and pure.
 */
import type { ModuleRunState } from '@/lib/modules/agent-run-types';

import { DELEGATE_LIMITS, type DelegateOption, type DelegateSessionDto } from './types';

/** Its run's state while it has one, or BUSY: it waits for a free place, and the job tries again. */
export type DelegateDoing = Exclude<ModuleRunState, 'ENDED'> | 'BUSY';

/** What a session's agent is doing now. Null when it runs elsewhere, asks something, has ended or is between two runs. */
export function delegateDoing(s: Pick<DelegateSessionDto, 'runsHere' | 'status' | 'endedAt' | 'run' | 'startRefusal'>): DelegateDoing | null {
    if (!s.runsHere || s.endedAt !== null || s.status === 'AWAITING_INPUT') return null;
    if (s.run) return s.run.state;
    return s.startRefusal === 'BUSY' ? 'BUSY' : null;
}

/** When an agent that is handed an item starts on it: at once, not before the month's AI is whole again, or when it next looks elsewhere. */
export type AgentStart = 'NOW' | 'NEXT_MONTH' | 'ELSEWHERE';

export function agentStart({ runsHere, monthUsedUp }: Pick<DelegateOption, 'runsHere' | 'monthUsedUp'>): AgentStart {
    if (!runsHere) return 'ELSEWHERE';
    return monthUsedUp ? 'NEXT_MONTH' : 'NOW';
}

/**
 * Characters of one message to an agent. One that runs here is started with the
 * message, which then has to fit whole in what a run may be told.
 */
export function delegateTextMax(runsHere: boolean): number {
    return runsHere ? DELEGATE_LIMITS.runPrompt : DELEGATE_LIMITS.entryText;
}
