/**
 * The MESSAGE trigger is READ before it can be WRITTEN (Agent 365 Step 6a).
 *
 * A member's message in Teams or Outlook starts a run only of a version that
 * allows MESSAGE (owner decision 2026-12-13: one trigger for both). This
 * deploy teaches every reader the value and widens the database CHECK; no
 * request can store it until the messaging endpoint ships (6b). The order
 * matters: a container on the build before reads an unknown trigger as an
 * unreadable version and refuses to run it.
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

    it('cannot be saved yet: the writable list leaves it out, and the request schema refuses it', () => {
        expect(WRITABLE_PROFILE_TRIGGERS as readonly string[]).not.toContain('MESSAGE');
        expect(AgentProfileVersionSchema.safeParse(body(['MESSAGE'])).success).toBe(false);
        expect(AgentProfileVersionSchema.safeParse(body(['ASK', 'MESSAGE'])).success).toBe(false);
        // The positive control: the same body with a writable trigger parses.
        expect(AgentProfileVersionSchema.safeParse(body(['ASK'])).success).toBe(true);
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
