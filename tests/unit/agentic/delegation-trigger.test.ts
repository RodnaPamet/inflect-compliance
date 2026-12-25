/**
 * The DELEGATION trigger, a work item handed to the agent (Islestone module
 * 6.3c2): a version may be saved with it, in the full editor and in the agent
 * builder; the two forms offer it only where the workspace holds the module, or
 * to a version that names it already.
 */
import { AgentProfileVersionSchema } from '@/app-layer/schemas/agent-profile.schemas';
import { BuilderBehaviourSchema } from '@/app-layer/schemas/agent-builder.schemas';
import { PROFILE_TRIGGERS, WRITABLE_PROFILE_TRIGGERS } from '@/lib/agentic/agent-profile';
import { DELEGATION_ITEM_TOOL, lacksItemTool, offeredTriggers } from '@/lib/agentic/delegation-trigger';
import { MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { AGENT_TEMPLATE_TRIGGERS } from '@/lib/modules/agent-template-types';

describe('the DELEGATION trigger', () => {
    it('is read and written, and both save bodies take it', () => {
        expect(PROFILE_TRIGGERS).toContain('DELEGATION');
        expect(WRITABLE_PROFILE_TRIGGERS).toContain('DELEGATION');
        const behaviour = { instructions: 'Work on the item.', toolNames: [DELEGATION_ITEM_TOOL], allowedTriggers: ['DELEGATION'] };
        expect(BuilderBehaviourSchema.safeParse(behaviour).success).toBe(true);
        expect(
            AgentProfileVersionSchema.safeParse({ ...behaviour, skillRefs: [], modelTier: 'balanced', effort: 'medium', maxTurns: 3, outputKind: 'ANSWER_ONLY' }).success,
        ).toBe(true);
    });

    it('is offered where the module is held or the version names it, and no other trigger ever is left out', () => {
        const others = ['ASK', 'AUTOMATION', 'TEST_RUN', 'MESSAGE'];
        expect(offeredTriggers(WRITABLE_PROFILE_TRIGGERS, { holdsWorkItems: false, starting: [] })).toEqual(others);
        expect(offeredTriggers(WRITABLE_PROFILE_TRIGGERS, { holdsWorkItems: true, starting: [] })).toEqual([...others, 'DELEGATION']);
        expect(offeredTriggers(WRITABLE_PROFILE_TRIGGERS, { holdsWorkItems: false, starting: ['DELEGATION'] })).toEqual([...others, 'DELEGATION']);
        expect(offeredTriggers(AGENT_TEMPLATE_TRIGGERS, { holdsWorkItems: false, starting: [] })).toEqual(['ASK', 'AUTOMATION', 'TEST_RUN']);
    });

    it('needs the tool that reads the item, which is one of the module\'s own', () => {
        expect(MCP_MODULE_READ_TOOL_NAMES.PM as readonly string[]).toContain(DELEGATION_ITEM_TOOL);
        expect(lacksItemTool(['DELEGATION'], ['pm_list_work_items'])).toBe(true);
        expect(lacksItemTool(['DELEGATION'], [DELEGATION_ITEM_TOOL])).toBe(false);
        expect(lacksItemTool(['ASK'], [])).toBe(false);
    });
});
