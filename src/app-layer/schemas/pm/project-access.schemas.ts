/**
 * Request schemas for who can see a project of the PM module (Islestone module 8.4d).
 * Every body is strict: no other schema of the module takes `isPrivate` of a project
 * that stands (`tests/integration/pm-project-access.test.ts` asks each).
 */
import { z } from 'zod';

import { PROJECT_PEOPLE_MAX } from '@/lib/pm/projects/access';

const Id = z.string().min(1).max(64);
const People = z.array(Id).max(PROJECT_PEOPLE_MAX);

/** Make a project private to these people, or open it. The people are named only as it becomes private. */
export const SetProjectAccessSchema = z.discriminatedUnion('isPrivate', [z.object({ isPrivate: z.literal(true), userIds: People }).strict(), z.object({ isPrivate: z.literal(false) }).strict()]);

/** What a change would end. */
export const PreviewProjectAccessSchema = z.discriminatedUnion('to', [
    z.object({ to: z.literal('PRIVATE'), userIds: People }).strict(),
    z.object({ to: z.literal('OPEN') }).strict(),
    z.object({ to: z.literal('WITHOUT'), userId: Id }).strict(),
]);

export const AddProjectPeopleSchema = z.object({ userIds: People.min(1) }).strict();
