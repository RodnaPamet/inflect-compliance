/**
 * Request bodies for the lightweight agent builder (Inflect Business P11.3c;
 * U25), the admin console's way to set up an agent over the module tools a
 * workspace holds.
 *
 * The schema is the first, cheap refusal; the usecase
 * (`usecases/agent-builder.ts`) is the authority, and the register's and the
 * profile's own usecases ask everything again. Strict at every level: a member
 * the builder does not take (a tier, an autonomy level, a data scope, a model
 * tier) is refused, never ignored, because the builder derives those itself.
 *
 * Client-safe: no server import.
 */
import { z } from 'zod';

import { PROFILE_INSTRUCTIONS_MAX_CHARS, PROFILE_MAX_SKILLS, PROFILE_MAX_TOOLS, PROFILE_MAX_TURNS } from '@/lib/agentic/agent-profile';
import { AGENT_TEMPLATE_TRIGGERS } from '@/lib/modules/agent-template-types';
import { SkillRefSchema } from './agent-profile.schemas';
import { ClassifyAiSystemSchema } from './ai-system.schemas';

/** What a builder agent is told, taught, reads with and runs on. */
export const BuilderBehaviourSchema = z
    .object({
        instructions: z.string().min(1).max(PROFILE_INSTRUCTIONS_MAX_CHARS),
        toolNames: z.array(z.string().min(1).max(100)).min(1).max(PROFILE_MAX_TOOLS),
        allowedTriggers: z.array(z.enum(AGENT_TEMPLATE_TRIGGERS)).min(1).max(AGENT_TEMPLATE_TRIGGERS.length),
        maxTurns: z.number().int().min(1).max(PROFILE_MAX_TURNS).optional(),
        /** The skills the version mounts, whole; none when absent. */
        skillRefs: z.array(SkillRefSchema).max(PROFILE_MAX_SKILLS).optional(),
    })
    .strict();
export type BuilderBehaviourInput = z.infer<typeof BuilderBehaviourSchema>;

/**
 * Building an agent: its name, its accountable owner (the caller when absent),
 * the template it started from if any, the EU AI Act questionnaire ANSWERED
 * (each of the four questions; `null` or `false` is "does not apply", and `{}`
 * is a 400, never a quiet MINIMAL), and its first behaviour.
 */
export const BuildAgentSchema = z
    .object({
        name: z.string().min(2).max(200).trim(),
        description: z.string().max(4000).optional().nullable(),
        ownerUserId: z.string().min(1).max(64).optional(),
        templateKey: z.string().min(1).max(120).optional().nullable(),
        classification: ClassifyAiSystemSchema.shape.classification,
        behaviour: BuilderBehaviourSchema,
    })
    .strict();
export type BuildAgentInput = z.infer<typeof BuildAgentSchema>;
