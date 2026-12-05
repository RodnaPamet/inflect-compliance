/**
 * MCP prompts (#6121): four curated message templates, the owner's choice of
 * 2026-12-05.
 *
 * A prompt GRANTS NOTHING. It is text a client shows its user and sends to its
 * model, and it names tools; each of those tools is still called through
 * `authorizeToolCall`, and a propose tool still only queues a proposal a person
 * decides in the product. Three rules hold that:
 *
 *   - **A prompt is offered only with its tools.** `prompts/list` lists, and
 *     `prompts/get` serves, a prompt only when every tool it names is in what
 *     `tools/list` offers this caller (grants, policy card, approved pins). A
 *     prompt naming a tool the caller cannot call would plan a refusal.
 *   - **A prompt carries no tenant data.** Its text is built from the template
 *     and the caller's own argument values; the model fetches what it needs
 *     through the tools. So `prompts/get` reads nothing a tool would gate.
 *   - **Arguments are bounded data.** Each value is checked against its
 *     argument's pattern and length and placed inside a quoted line, never
 *     spliced into an instruction.
 *
 * Arguments name what the tools can resolve. There is no tool that reads a risk
 * or a control by id, so `draft_risk_treatment` and `review_control_evidence`
 * take a title or search text, which `list_risks` / `search_controls` find.
 */
import { badRequest } from '@/lib/errors/types';

import { authorizePromptGet, denyToolCall, type McpInvocation } from './authorize';
import type {
    McpCompletionRequest,
    McpCompletionResult,
    McpPromptDescriptor,
    McpPromptResult,
} from './protocol';
import { completeFrameworkKey } from './resources';

interface PromptArgument {
    name: string;
    description: string;
    required: boolean;
    /** What a value must match; checked before the value reaches any text. */
    pattern: RegExp;
    /** Completed with framework keys by `completion/complete`. */
    completesFrameworkKey?: boolean;
}

interface PromptDefinition {
    name: string;
    title: string;
    description: string;
    arguments: readonly PromptArgument[];
    /** Every tool the text names. The prompt is offered only when all are. */
    tools: readonly string[];
    render: (args: Readonly<Record<string, string>>) => string;
}

const FRAMEWORK_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REQUIREMENT_CODE = /^[A-Za-z0-9][A-Za-z0-9 ._:()/-]{0,63}$/;
/** A title or search text: printable, one line, bounded. */
const SEARCH_TEXT = /^[^\u0000-\u001F\u007F]{1,200}$/;

const frameworkArg: PromptArgument = {
    name: 'framework',
    description: 'Framework key, for example ISO27001. Completion offers the keys in this workspace.',
    required: true,
    pattern: FRAMEWORK_KEY,
    completesFrameworkKey: true,
};

/** A value shown as data: one quoted line, with its own quotes escaped. */
function quoted(value: string): string {
    return JSON.stringify(value);
}

const PROMPTS: readonly PromptDefinition[] = [
    {
        name: 'draft_soa_justification',
        title: 'Draft a Statement of Applicability justification',
        description:
            "Drafts the applicability justification for one requirement of a framework, from the " +
            'requirement and the controls mapped to it.',
        arguments: [
            frameworkArg,
            {
                name: 'requirement',
                description: 'The requirement code, for example A.5.1.',
                required: true,
                pattern: REQUIREMENT_CODE,
            },
        ],
        tools: ['get_framework_status', 'find_coverage_gaps', 'search_controls'],
        render: (a) =>
            [
                'Draft a Statement of Applicability justification for one requirement.',
                `Framework key: ${quoted(a.framework)}`,
                `Requirement code: ${quoted(a.requirement)}`,
                '',
                'Use get_framework_status for the framework, find_coverage_gaps to see whether the ' +
                    'requirement is covered, and search_controls to find the controls that address it.',
                'Write two to four sentences: whether the requirement applies, why, and which ' +
                    'controls implement it. If it is not covered, say so plainly and do not invent a control.',
                'This is a draft for a person to review; do not record it anywhere.',
            ].join('\n'),
    },
    {
        name: 'framework_gap_analysis',
        title: 'Framework gap analysis',
        description:
            "Lists the requirements of a framework that no control covers, with suggested controls for each.",
        arguments: [frameworkArg],
        tools: ['get_framework_status', 'find_coverage_gaps', 'search_controls'],
        render: (a) =>
            [
                'Analyse the coverage gaps of one framework.',
                `Framework key: ${quoted(a.framework)}`,
                '',
                'Use get_framework_status for the overall coverage and find_coverage_gaps for the ' +
                    'requirements no control covers. For each gap, use search_controls to check whether ' +
                    'an existing control could be mapped before suggesting a new one.',
                'Answer with a table: requirement code, what it asks, an existing control that could ' +
                    'cover it (if any), and a suggested control. State the coverage figure the tool returned.',
            ].join('\n'),
    },
    {
        name: 'draft_risk_treatment',
        title: 'Draft a risk treatment plan',
        description:
            'Reads a risk and proposes the controls that would treat it. The proposals are queued for a ' +
            'person to approve; nothing is created by this prompt.',
        arguments: [
            {
                name: 'risk',
                description: "The risk's title, or text that finds it.",
                required: true,
                pattern: SEARCH_TEXT,
            },
        ],
        tools: ['list_risks', 'search_controls', 'propose_controls'],
        render: (a) =>
            [
                'Draft a treatment plan for one risk.',
                `Risk (title or search text): ${quoted(a.risk)}`,
                '',
                'Use list_risks with this text as its q filter to find the risk. If more than one risk ' +
                    'matches, ask the user which one before going on.',
                'Use search_controls to find existing controls that already treat it. Then propose the ' +
                    'missing controls with propose_controls, each with a rationale tied to the risk.',
                'propose_controls only queues proposals; a person approves or rejects each in the ' +
                    'product. Tell the user that, and summarise the plan.',
            ].join('\n'),
    },
    {
        name: 'review_control_evidence',
        title: "Review a control's evidence",
        description: "Summarises a control's evidence: what is current, what is about to expire, and what is missing.",
        arguments: [
            {
                name: 'control',
                description: "The control's code or title, or text that finds it.",
                required: true,
                pattern: SEARCH_TEXT,
            },
        ],
        tools: ['search_controls', 'list_evidence_expiring'],
        render: (a) =>
            [
                "Review the evidence for one control.",
                `Control (code, title or search text): ${quoted(a.control)}`,
                '',
                'Use search_controls to find the control. If more than one control matches, ask the ' +
                    'user which one before going on.',
                'Use list_evidence_expiring to find its evidence that expires within 90 days.',
                'Summarise: the evidence that expires soon, evidence that looks stale or is missing for ' +
                    'what the control claims, and what to collect next. Do not mark anything reviewed.',
            ].join('\n'),
    },
];

const BY_NAME: ReadonlyMap<string, PromptDefinition> = new Map(PROMPTS.map((p) => [p.name, p]));

/** Every prompt name, for tests and the catalogue guard. */
export const MCP_PROMPT_NAMES: readonly string[] = PROMPTS.map((p) => p.name);

function descriptorOf(p: PromptDefinition): McpPromptDescriptor {
    return {
        name: p.name,
        title: p.title,
        description: p.description,
        arguments: p.arguments.map((a) => ({
            name: a.name,
            description: a.description,
            required: a.required,
        })),
    };
}

function offered(p: PromptDefinition, offeredTools: ReadonlySet<string>): boolean {
    return p.tools.every((t) => offeredTools.has(t));
}

/** `prompts/list`: the prompts whose every tool `tools/list` offers this caller. */
export function listMcpPrompts(offeredTools: ReadonlySet<string>): McpPromptDescriptor[] {
    return PROMPTS.filter((p) => offered(p, offeredTools)).map(descriptorOf);
}

/**
 * `prompts/get`. An unknown name, or an argument that is missing, unknown or
 * fails its pattern, is `badRequest` (-32602). A prompt the caller is not
 * offered is refused with an audit row naming `prompt:<name>` and the tools it
 * lacks; the gate then holds the caller to the kill switch, the breaker, its
 * credential's liveness and its token's audience.
 */
export async function getMcpPrompt(
    inv: McpInvocation,
    name: string,
    args: Readonly<Record<string, string>>,
    offeredTools: ReadonlySet<string>,
): Promise<McpPromptResult> {
    const prompt = BY_NAME.get(name);
    if (!prompt) throw badRequest(`Unknown prompt: ${name}`);
    const values = validatedArguments(prompt, args);

    const target = `prompt:${prompt.name}`;
    if (!offered(prompt, offeredTools)) {
        const missing = prompt.tools.filter((t) => !offeredTools.has(t));
        await denyToolCall(inv.ctx, 'tool_not_offered', {
            tool: target,
            agentId: inv.governedAgentId,
            message: `This prompt needs tools you are not offered: ${missing.join(', ')}.`,
            extra: { prompt: prompt.name, missingTools: missing },
        });
    }
    await authorizePromptGet(inv, target, prompt.tools);

    return {
        description: prompt.description,
        messages: [{ role: 'user', content: { type: 'text', text: prompt.render(values) } }],
    };
}

function validatedArguments(
    prompt: PromptDefinition,
    args: Readonly<Record<string, string>>,
): Record<string, string> {
    const known = new Set(prompt.arguments.map((a) => a.name));
    for (const key of Object.keys(args)) {
        if (!known.has(key)) throw badRequest(`Unknown argument for ${prompt.name}: ${key}`);
    }
    const values: Record<string, string> = {};
    for (const a of prompt.arguments) {
        const value = args[a.name];
        if (value === undefined || value === '') {
            if (a.required) throw badRequest(`Missing argument for ${prompt.name}: ${a.name}`);
            continue;
        }
        if (!a.pattern.test(value)) throw badRequest(`Invalid value for argument ${a.name}`);
        values[a.name] = value;
    }
    return values;
}

/**
 * `completion/complete` for a prompt's argument: framework keys for a
 * framework argument, nothing for free text. `null` for a prompt or argument
 * that does not exist, which the route answers `-32602`.
 */
export async function completeMcpPromptArgument(
    inv: McpInvocation,
    request: McpCompletionRequest,
): Promise<McpCompletionResult | null> {
    if (request.ref.type !== 'ref/prompt') return null;
    const prompt = BY_NAME.get(request.ref.name);
    const argument = prompt?.arguments.find((a) => a.name === request.argument.name);
    if (!argument) return null;
    if (!argument.completesFrameworkKey) return { completion: { values: [], total: 0 } };
    return completeFrameworkKey(inv, request.argument.value);
}
