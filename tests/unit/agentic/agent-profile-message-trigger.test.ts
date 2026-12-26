/**
 * The MESSAGE trigger: READ first (Agent 365 Step 6a), WRITTEN once the
 * messaging endpoint that starts such a run ships (6b).
 *
 * A member's message in Teams or Outlook starts a run only of a version that
 * allows MESSAGE (owner decision 2026-12-13: one trigger for both). 6a taught
 * every reader the value and widened the database CHECK; 6b lets a version be
 * saved with it. The order mattered: a container on the build before 6a reads
 * an unknown trigger as an unreadable version and refuses to run it.
 *
 * DELEGATION, a module's request for a run (Islestone module 6.3c), takes the
 * same two steps and has taken the first.
 */
import fs from 'fs';
import path from 'path';

import { PROFILE_TRIGGERS, WRITABLE_PROFILE_TRIGGERS } from '@/lib/agentic/agent-profile';
import { AgentProfileVersionSchema } from '@/app-layer/schemas/agent-profile.schemas';

const body = (allowedTriggers: string[]) => ({
    instructions: 'Summarise the open risks.',
    toolNames: ['list_risks'],
    skillRefs: [],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 3,
    outputKind: 'ANSWER_ONLY',
    allowedTriggers,
});

describe('the MESSAGE trigger', () => {
    it('is a trigger every reader knows', () => {
        expect(PROFILE_TRIGGERS).toContain('MESSAGE');
    });

    it('can be saved now the endpoint ships: the writable list has it, and the request schema takes it', () => {
        expect(WRITABLE_PROFILE_TRIGGERS as readonly string[]).toContain('MESSAGE');
        expect(AgentProfileVersionSchema.safeParse(body(['MESSAGE'])).success).toBe(true);
        expect(AgentProfileVersionSchema.safeParse(body(['ASK', 'MESSAGE'])).success).toBe(true);
        // The negative control: a value no reader knows is still refused.
        expect(AgentProfileVersionSchema.safeParse(body(['NOT_A_TRIGGER'])).success).toBe(false);
    });

    it('DELEGATION is read by this build and saved by no request yet', () => {
        expect(PROFILE_TRIGGERS).toContain('DELEGATION');
        expect(WRITABLE_PROFILE_TRIGGERS as readonly string[]).not.toContain('DELEGATION');
        expect(AgentProfileVersionSchema.safeParse(body(['DELEGATION'])).success).toBe(false);
        expect(AgentProfileVersionSchema.safeParse(body(['ASK', 'DELEGATION'])).success).toBe(false);
    });

    it('every writable trigger is a readable one', () => {
        for (const t of WRITABLE_PROFILE_TRIGGERS) expect(PROFILE_TRIGGERS).toContain(t);
    });

    it("the database CHECK admits exactly the readable list, in the latest migration that defines it", () => {
        const dir = path.join(process.cwd(), 'prisma', 'migrations');
        const defining = fs
            .readdirSync(dir)
            .filter((d) => fs.existsSync(path.join(dir, d, 'migration.sql')))
            .sort()
            .map((d) => fs.readFileSync(path.join(dir, d, 'migration.sql'), 'utf8'))
            .filter((sql) => /ADD CONSTRAINT "AgentProfileVersion_triggers_allowed"/.test(sql));
        const latest = defining[defining.length - 1];
        const listed = /"allowedTriggers" <@ ARRAY\[([^\]]*)\]::text\[\]/.exec(latest)?.[1];
        expect(listed).toBeDefined();
        const values = [...listed!.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
        expect(values).toEqual([...PROFILE_TRIGGERS].sort());
    });
});
