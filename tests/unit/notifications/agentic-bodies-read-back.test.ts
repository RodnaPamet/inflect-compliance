/**
 * How a stored agentic bell body is read back in the reader's language.
 *
 * `localizedNotificationBody` re-renders English the emitter stored, from the
 * text alone: the type picks the sentence, the sentence's fixed text finds the
 * subject and detail slots, and each slot is either a phrase the module wrote
 * (translated) or a name a person chose (shown as written). Anything it cannot
 * read back — another type's sentence, a detail some later emitter wrote, an
 * axis it does not know — must come back exactly as stored, never half
 * translated.
 *
 * The translator here resolves keys against the real `notificationBodies`
 * catalogue of `messages/en.json` and throws on a key that is not there, so a
 * test also proves every key the module asks for exists. The English
 * catalogue words some phrases differently from the stored English ("tool
 * mix" for `TOOL_MIX`, "autonomy level" for `autonomyLevel`), which is what
 * tells a translated slot from one passed through.
 */
import en from '../../../messages/en.json';
import {
    AGENTIC_SUBJECT,
    ORPHAN_DETAIL,
    agenticBodyText,
    agentIdSubject,
    localizedNotificationBody,
    parseAgenticBody,
    pinDetail,
    toolSubject,
    type BodyTranslator,
} from '@/lib/notifications/agentic-bodies';

type Catalogue = { readonly [key: string]: string | Catalogue };

const CATALOGUE = (en as unknown as { notificationBodies: Catalogue }).notificationBodies;

/** A `next-intl`-shaped translator over the English catalogue: `{x}` placeholders only. */
const t: BodyTranslator = (key, values = {}) => {
    let node: string | Catalogue = CATALOGUE;
    for (const part of key.split('.')) {
        if (typeof node === 'string' || !(part in node)) throw new Error(`missing message notificationBodies.${key}`);
        node = node[part];
    }
    if (typeof node !== 'string') throw new Error(`notificationBodies.${key} is not a message`);
    return node.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
};

const read = (type: string, stored: string) => localizedNotificationBody(type, stored, t);

/** The catalogue's own sentence for a kind, filled — what a correct read-back must equal. */
const sentence = (kind: string, subject: string, detail?: string) =>
    detail === undefined ? t(`body.${kind}`, { subject }) : t(`bodyWithDetail.${kind}`, { subject, detail });

describe('subjects', () => {
    it('the product’s own subjects are translated, a name is shown as its owner wrote it', () => {
        const kind = 'AGENT_PROPOSAL_QUARANTINED';
        const credential = agenticBodyText(kind, AGENTIC_SUBJECT.UNATTRIBUTED_CREDENTIAL, null);
        expect(read(kind, credential)).toBe(sentence(kind, 'an unattributed credential'));

        const named = agenticBodyText(kind, 'Kestrel “night shift”', null);
        expect(read(kind, named)).toBe(sentence(kind, 'Kestrel “night shift”'));

        const kill = 'AGENT_KILL_SWITCH_ENGAGED';
        const everyAgent = agenticBodyText(kill, AGENTIC_SUBJECT.EVERY_AGENT, null);
        expect(read(kill, everyAgent)).toBe(sentence(kill, t('subject.everyAgent')));
    });

    it('a tool subject keeps the tool’s name and takes the catalogue’s quotes', () => {
        const kind = 'AGENT_TOOL_MANIFEST_PIN_CHANGED';
        const stored = agenticBodyText(kind, toolSubject('read_risks'), pinDetail(null));
        expect(read(kind, stored)).toBe(sentence(kind, 'The tool “read_risks”', 'first approval for this tool'));
    });

    it('an agent id is translated only when it has the shape of an id', () => {
        const kind = 'AGENT_KILL_SWITCH_ENGAGED';
        const id = 'cabcdefghijklmnopqrstu01';
        expect(read(kind, agenticBodyText(kind, agentIdSubject(id), null))).toBe(sentence(kind, `Agent ${id}`));

        // "Agent Smith" is somebody's name for an agent, not a fallback id.
        const smith = agenticBodyText(kind, 'Agent Smith', null);
        expect(read(kind, smith)).toBe(sentence(kind, 'Agent Smith'));
    });
});

describe('circuit-breaker signals', () => {
    const kind = 'AGENT_CIRCUIT_BREAKER_TRIPPED';

    it('every code it knows is translated, in the stored order', () => {
        const stored = agenticBodyText(kind, 'Kestrel', 'TOOL_MIX, REJECTION_RATE');
        expect(read(kind, stored)).toBe(sentence(kind, 'Kestrel', 'tool mix, rejection rate'));
    });

    it('a code a later breaker adds is passed through beside the translated ones', () => {
        const stored = agenticBodyText(kind, 'Kestrel', 'GUARD_BLOCK, SPEND_SPIKE');
        expect(read(kind, stored)).toBe(sentence(kind, 'Kestrel', 'guard blocks, SPEND_SPIKE'));
    });

    it('a breaker body with no detail reads as the sentence without one', () => {
        const stored = agenticBodyText(kind, 'Kestrel', null);
        expect(parseAgenticBody(kind, stored)).toStrictEqual({ subject: 'Kestrel', detail: null });
        expect(read(kind, stored)).toBe(sentence(kind, 'Kestrel'));
    });
});

describe('manifest-pin details', () => {
    const kind = 'AGENT_TOOL_MANIFEST_PIN_CHANGED';

    it('a revision keeps its number', () => {
        const stored = agenticBodyText(kind, toolSubject('read_risks'), pinDetail(12));
        expect(read(kind, stored)).toBe(
            sentence(kind, 'The tool “read_risks”', 'revision 12, replacing the definition previously on file'),
        );
    });

    it('a detail no emitter of this module wrote leaves the whole body as stored', () => {
        const stored = agenticBodyText(kind, toolSubject('read_risks'), 'approved by the platform');
        expect(read(kind, stored)).toBe(stored);
    });
});

describe('risk-assessment staleness details', () => {
    const kind = 'AGENT_RISK_ASSESSMENT_STALE';

    it('moved axes and granted tools are each translated, and “(none)” is a value', () => {
        const detail = 'dataAccessScope (none) → TENANT; granted since scoring: read_risks, propose_task';
        const stored = agenticBodyText(kind, 'Kestrel', detail);
        expect(read(kind, stored)).toBe(
            sentence(
                kind,
                'Kestrel',
                'data access scope: (none) → TENANT; granted since scoring: read_risks, propose_task',
            ),
        );
    });

    it('a value moved TO none is translated on that side', () => {
        const stored = agenticBodyText(kind, 'Kestrel', 'modelRef claude-x → (none)');
        expect(read(kind, stored)).toBe(sentence(kind, 'Kestrel', 'declared model: claude-x → (none)'));
    });

    it('an axis the module does not know leaves the body as stored', () => {
        const stored = agenticBodyText(kind, 'Kestrel', 'autonomyLevel 2 → 3; budgetCeiling 10 → 50');
        expect(read(kind, stored)).toBe(stored);
    });

    it('an item that is not an axis move at all leaves the body as stored', () => {
        const stored = agenticBodyText(kind, 'Kestrel', 'scored by a later rule');
        expect(read(kind, stored)).toBe(stored);
    });
});

describe('owner-departed details', () => {
    const kind = 'AGENT_OWNER_DEPARTED';

    it('each outcome of the owner-orphan pass is translated', () => {
        for (const key of Object.keys(ORPHAN_DETAIL) as (keyof typeof ORPHAN_DETAIL)[]) {
            const stored = agenticBodyText(kind, 'Kestrel', ORPHAN_DETAIL[key]);
            expect(read(kind, stored)).toBe(sentence(kind, 'Kestrel', t(`orphan.${key}`)));
        }
        // The catalogue words the DRY_RUN outcome for people, so the stored
        // English and the shown English differ.
        const dryRun = agenticBodyText(kind, 'Kestrel', ORPHAN_DETAIL.WOULD_SUSPEND_AND_KILL);
        expect(read(kind, dryRun)).toContain('is in dry run');
    });

    it('an outcome a later pass adds leaves the body as stored', () => {
        const stored = agenticBodyText(kind, 'Kestrel', 'the owner-orphan pass handed it to a deputy.');
        expect(read(kind, stored)).toBe(stored);
    });

    it('a body without the detail reads as the sentence without one', () => {
        expect(read(kind, agenticBodyText(kind, 'Kestrel', null))).toBe(sentence(kind, 'Kestrel'));
    });
});

describe('bodies that are not read back', () => {
    it('a type that is not agentic is shown as stored', () => {
        expect(read('TASK_ASSIGNED', 'Kestrel is stopped at the tool boundary.')).toBe(
            'Kestrel is stopped at the tool boundary.',
        );
    });

    it('another type’s sentence under an agentic type is shown as stored', () => {
        const quarantine = agenticBodyText('AGENT_PROPOSAL_QUARANTINED', 'Kestrel', null);
        expect(read('AGENT_KILL_SWITCH_ENGAGED', quarantine)).toBe(quarantine);
    });

    it('a sentence with no subject before its fixed text does not parse', () => {
        const kind = 'AGENT_KILL_SWITCH_ENGAGED';
        const noSubject = agenticBodyText(kind, '', null);
        expect(parseAgenticBody(kind, noSubject)).toBeNull();
        expect(read(kind, noSubject)).toBe(noSubject);
    });

    it('a detail slot opened the wrong way does not parse', () => {
        const kind = 'AGENT_CIRCUIT_BREAKER_TRIPPED';
        const wrongOpen = agenticBodyText(kind, 'Kestrel', null).replace(
            'circuit breaker.',
            'circuit breaker (GUARD_BLOCK).',
        );
        expect(parseAgenticBody(kind, wrongOpen)).toBeNull();
        expect(read(kind, wrongOpen)).toBe(wrongOpen);
    });

    it('a detail slot opened with nothing in it does not parse', () => {
        const kind = 'AGENT_CIRCUIT_BREAKER_TRIPPED';
        const empty = agenticBodyText(kind, 'Kestrel', '');
        expect(parseAgenticBody(kind, empty)).toBeNull();
        expect(read(kind, empty)).toBe(empty);
    });
});
