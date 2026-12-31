/** The mark of each filter of the work-item list: in its bar, and below an answer of the assistant (7.3). */
import { Bot, CalendarDays, CircleDot, ClipboardCheck, Flag, Folder, Goal, Hourglass, Layers, ListChecks, Milestone, Repeat, Shapes, Tag, UserCheck, type LucideIcon } from 'lucide-react';

import type { ListFilter, ListFilterKey } from '@/lib/pm/work-items/list-choices';

const FILTER_ICONS: Readonly<Record<ListFilterKey, LucideIcon>> = {
    stateCategory: CircleDot,
    stateId: CircleDot,
    priority: Flag,
    typeId: Shapes,
    labelId: Tag,
    assigneeId: UserCheck,
    projectId: Folder,
    cycleId: Repeat,
    milestoneId: Milestone,
    waitingOnId: Hourglass,
    reviewerId: ClipboardCheck,
    delegate: Bot,
    goalId: Goal,
    initiativeId: Layers,
    due: CalendarDays,
};

export const filterIcon = ({ key, field }: Pick<ListFilter, 'key' | 'field'>): LucideIcon => (field ? (field.type === 'PERSON' ? UserCheck : ListChecks) : FILTER_ICONS[key as ListFilterKey]);
