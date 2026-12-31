'use client';

/**
 * The conversation window (#3838, #3846-#3850).
 *
 * ═══ WHY `Sheet` AND NOT A HAND-ROLLED PANEL ═══
 *
 * Epic 54 forbids hand-rolling a `fixed inset-0 bg-black/...` overlay, and
 * `Sheet` is the documented answer for "inspect without losing context" —
 * which is the whole point here. The assistant must be able to answer "which
 * of THESE has no evidence" about the list already on screen, so the page
 * behind it has to stay rendered and stay where it was.
 *
 * It is a Vaul drawer: a right-side panel on desktop and a BOTTOM drawer on
 * mobile, which is the right motion from a bottom-right launcher.
 *
 * ═══ WHAT THIS COMPONENT REFUSES TO DO ═══
 *
 * It does not drive the UI (#3846). No navigation on the user's behalf, no
 * form filling, no clicking. Links are rendered for the user to follow. That
 * boundary is not only a UX stance — it is what keeps the assistant out of
 * the write path, and it is why a link here is an `<a>` the user activates
 * rather than a `router.push` the assistant performs.
 *
 * ═══ A CONVERSATION, NOT ONE TURN (#5054) ═══
 *
 * Each question stays on screen with its answer, and the next question carries
 * the earlier finished turns (windowed by `selectHistoryWindow`) so "now make
 * it a map" has something to refer to. The input is multi-line: a pasted
 * process keeps its line breaks, Enter sends and Shift+Enter starts a line.
 * Nothing the person types is ever cut; over the stated limit, Send is refused
 * with a sentence and the text stays where it is.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
// The tool-row icons are gone: the rows already
// SAY "unavailable" and "partial result" — an icon beside that text was
// decoration carrying no information the label did not.
import { ArrowRight, TriangleWarning } from '@inflect/ui/components/ui/icons/glyphs';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Sheet } from '@/components/ui/sheet';
import { EmptyState } from '@/components/ui/empty-state';
import { Textarea } from '@/components/ui/textarea';
import { useEnterSubmit } from '@/components/ui/hooks';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useQuestionRefusalText } from '@/components/agentic/question-run';
import { useMayOpenProposalQueue } from '@/components/agentic/use-proposal-queue-href';
import { AD_HOC_QUESTION_MAX_CHARS } from '@/lib/agentic/workflows/ad-hoc-question';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { MODULE_NAMES } from '@/lib/modules/gate';
import { TextLink } from '@/components/ui/text-link';
import { useTenantApiUrl, useTenantContext, useTenantHref } from '@/lib/tenant-context-provider';

import { isKnownAssistantRoute } from '@/app-layer/ai/assistant/nav-routes';
import { pathTokensIn } from '@/app-layer/ai/assistant/guidance';
// The CLIENT-SAFE limits module: it imports nothing, so the number the counter
// shows is the number the server schema enforces, with no server code shipped.
import { ASSISTANT_QUESTION_MAX_CHARS, selectHistoryWindow } from '@/app-layer/ai/assistant/limits';

import { AnswerPageLink, AnswerText, linkedRecords } from './answer-links';
import { AssistantStarters } from './AssistantStarters';
import { useAssistantOpen, type AssistantChatRequest, type AssistantDraft } from './assistant-open-context';
import { useAssistantPageContext } from './assistant-page-context';
import { RememberedNote } from './RememberedNote';
import { MODULE_LISTS, MODULE_RECORDS, MODULE_SUGGESTIONS } from './module-records';
import {
    type OpenedChatWire,
    hasUnsavedAnswer,
    historyTurnOf,
    isHistoryEligible,
    useAssistantStream,
    type AskableAgent,
    type AssistantTurn,
    type AssistantTurnState,
} from './use-assistant-stream';
import { useAssistantWords } from './use-assistant-words';

interface AssistantSheetProps {
    /** Does this deployment let a person ask an agent of the register? */
    agents: boolean;
    open: boolean;
    onClose: () => void;
    /** Where the focus goes once the sheet is gone. */
    onCloseAutoFocus: (event: Event) => void;
    titleId: string;
}

/** Charts are heavy and most answers have none, so what draws them loads with the first one. */
const AnswerAttachments = dynamic(() => import('./AnswerAttachments').then((m) => m.AnswerAttachments), { ssr: false, loading: () => null });

/** The counter appears from this part of the limit on, so a long paste is seen approaching the limit. */
const COUNTER_FROM = 0.8;

/** The input grows with its text up to this height (`max-h-48`), then scrolls. */
const INPUT_MAX_HEIGHT_PX = 192;

export function AssistantSheet({ agents, open, onClose, onCloseAutoFocus, titleId }: AssistantSheetProps) {
    const t = useTranslations('assistant');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    // What the assistant is for this person (Islestone module 6.4d): it says no
    // more of itself than it will do, and offers no page it may not name.
    const { assistant } = useTenantContext();
    const description = t(assistant?.proposes ? 'description' : 'descriptionAnswersOnly');
    const pageContext = useAssistantPageContext();
    const { turns, busy: answering, ask, askAgent, cancel, reset, resume, forget } = useAssistantStream(
        apiUrl('assistant/stream'),
        apiUrl('agents/questions'),
    );
    // Whom the next question goes to. Read once the window opens, and only
    // where there may be somebody: asking takes `controls.view`, as the
    // compliance assistant does.
    const { data: askable } = useTenantSWR<{ agents: readonly AskableAgent[]; truncated: boolean }>(
        agents && open && assistant?.compliance ? 'assistant/agents' : null,
        { revalidateOnFocus: false },
    );
    const [chosen, setChosen] = useState<AskableAgent | null>(null);
    const agent = askable?.agents.find((a) => a.id === chosen?.id) ?? null;
    const [question, setQuestion] = useState('');
    const formRef = useRef<HTMLFormElement>(null);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    // Set when the cursor should go to a box that is not drawn yet.
    const focusInputRef = useRef(false);
    const repliesRef = useRef<HTMLOListElement>(null);
    const inputId = useId();
    const hintId = useId();

    // ── A QUESTION BROUGHT TO THE BOX (Islestone module 6.4a) ──
    //
    // From the palette, or a starter below. It takes the place of an earlier
    // one, and never of what the person typed, which it follows on a new line.
    const { draft, chat } = useAssistantOpen();
    const [taken, setTaken] = useState<AssistantDraft | null>(null);
    const [brought, setBrought] = useState<string | null>(null);
    const bring = (text: string): void => {
        setQuestion(question.trim() === '' || question === brought ? text : `${question.trimEnd()}\n${text}`);
        setBrought(text);
    };
    // During render, the documented way to derive state from a changed prop.
    if (draft !== null && draft !== taken) {
        setTaken(draft);
        bring(draft.text);
    }
    useEffect(() => {
        if (taken === null) return;
        if (inputRef.current) inputRef.current.focus();
        else focusInputRef.current = true;
    }, [taken]);

    // ── A SAVED CHAT BROUGHT TO THE WINDOW ──
    //
    // From My assistant. `opened` is what the window then says above the turns.
    const [opened, setOpened] = useState<{ state: 'loading' | 'failed' } | { state: 'shown'; lastTurnAt: string; earlier: number } | null>(null);
    const [asked, setAsked] = useState<AssistantChatRequest | null>(null);
    if (chat !== null && chat !== asked) {
        setAsked(chat);
        setOpened({ state: 'loading' });
    }
    // Closed before it arrived: the read is stopped, and nothing is on its way any more.
    if (chat === null && opened?.state === 'loading') setOpened(null);
    const chatUrl = chat === null ? null : apiUrl(`assistant/chats/${chat.id}`);
    const agentGone = t('saved.agentGone');
    useEffect(() => {
        // `chat` is what makes the same chat asked for twice two requests.
        if (chat === null || chatUrl === null) return;
        const reading = new AbortController();
        void (async () => {
            const res = await fetch(chatUrl, { signal: reading.signal }).catch(() => null);
            const body = res?.ok ? ((await res.json().catch(() => null)) as OpenedChatWire | null) : null;
            if (reading.signal.aborted) return;
            if (body === null) {
                setOpened({ state: 'failed' });
                return;
            }
            resume(body, agentGone);
            setOpened({ state: 'shown', lastTurnAt: body.lastTurnAt, earlier: body.earlier });
        })();
        return () => reading.abort();
    }, [chat, chatUrl, agentGone, resume]);
    // Said while the newest answer is: that this conversation is saved, and for how long.
    const newest = turns.findLast((turn) => turn.state.saved !== null || isHistoryEligible(turn));
    const saved = newest === undefined || newest.state.saved === 'failed' ? null : newest.state.saved;

    // A question asked while a saved chat is on its way would be replaced by it, so it waits.
    const busy = answering || opened?.state === 'loading';

    // What is sent is the TRIMMED text, so that is what is counted. Nothing is
    // ever cut: over the limit, the text stays in the box and Send is refused
    // with a sentence (#5054). That is also why the textarea has no
    // `maxLength`, which would silently truncate a paste.
    const length = question.trim().length;
    const maxChars = agent ? AD_HOC_QUESTION_MAX_CHARS : ASSISTANT_QUESTION_MAX_CHARS;
    const tooLong = length > maxChars;
    const nearLimit = length >= Math.floor(maxChars * COUNTER_FROM);

    // A touch keyboard has no Shift+Enter, so there Enter must stay a new line
    // and the Ask button sends. Read after mount (SSR has no pointer), and kept
    // current if the pointer changes, e.g. a tablet docked to a keyboard.
    const coarsePointer = useCoarsePointer();

    // The earlier turns that go with the next question, and how many no longer
    // fit. Computed from the transcript, so what is sent is what is on screen.
    const historyWindow = useMemo(
        () => selectHistoryWindow(turns.filter(isHistoryEligible).map(historyTurnOf)),
        [turns],
    );

    // Enter sends; Shift+Enter is left to the browser, which inserts the new
    // line; an open IME composition never sends. All three are the shared
    // hook's, which is why it is used rather than a keydown handler here.
    // `stopPropagation` keeps the Enter from the sheet and the shortcut registry.
    // Off on a touch keyboard, where Enter is the only way to start a line.
    const { handleKeyDown } = useEnterSubmit({
        formRef,
        modifier: 'always',
        stopPropagation: true,
        enabled: !coarsePointer,
    });

    const submit = useCallback(
        (e: React.FormEvent) => {
            e.preventDefault();
            const q = question.trim();
            if (q === '' || tooLong || busy) return;
            if (agent) void askAgent(q, agent);
            else void ask({ question: q, pageContext, history: historyWindow.turns, hasUnsaved: hasUnsavedAnswer(turns) });
            // The question now lives in the transcript, so the box is cleared
            // for the follow-up.
            setQuestion('');
        },
        [ask, askAgent, agent, question, pageContext, historyWindow, turns, tooLong, busy],
    );

    // Grow with the text, then scroll. Measured on every change of the text,
    // when the box MOUNTS (the drawer unmounts its content on close, so a
    // reopened sheet holding a long draft gets a fresh textarea), and when the
    // window is resized, since a narrower box wraps to more lines.
    const setInputRef = useCallback((el: HTMLTextAreaElement | null) => {
        inputRef.current = el;
        fitToContent(el);
        if (el !== null && focusInputRef.current) {
            focusInputRef.current = false;
            el.focus();
        }
    }, []);
    useLayoutEffect(() => {
        fitToContent(inputRef.current);
    }, [question]);
    useEffect(() => {
        const onResize = () => fitToContent(inputRef.current);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    // Keep the newest reply in view as it grows, until the person scrolls.
    useEffect(() => followNewestReply(repliesRef.current), [turns.length]);

    // When a turn ends, the input is usable again: put the cursor back in it,
    // but only if focus was LOST (the disabled box or the unmounted Stop button
    // dropped it). Somebody who moved to a link in an earlier answer while
    // this one streamed is left where they are.
    const wasBusy = useRef(false);
    useEffect(() => {
        if (wasBusy.current && !busy && focusWasLost(formRef.current)) inputRef.current?.focus();
        wasBusy.current = busy;
    }, [busy]);

    // "New conversation" unmounts itself (it shows only while there are
    // turns), so focus goes to the input rather than to nowhere.
    const startNewConversation = useCallback(() => {
        reset();
        setOpened(null);
        inputRef.current?.focus();
    }, [reset]);

    const close = useCallback(() => {
        // Closing mid-turn stops the stream. Leaving it running would keep
        // spending tokens on an answer nobody will see. The conversation
        // itself is kept for when it reopens. An agent's run goes on at the
        // server either way, so its answer is still waited for.
        if (turns.at(-1)?.agent == null) cancel();
        onClose();
    }, [turns, cancel, onClose]);

    return (
        <Sheet
            open={open}
            onOpenChange={(next) => {
                if (!next) close();
            }}
            // Escape and click-outside are Vaul's, which is one of the reasons
            // not to hand-roll this (#3839).
            title={t('title')}
            description={description}
            data-testid="assistant-sheet"
            contentProps={{ onCloseAutoFocus }}
        >
            <Sheet.Header>
                <Sheet.Title id={titleId}>{t('title')}</Sheet.Title>
                <Sheet.Description>{description}</Sheet.Description>
                <TextLink href={tenantHref('/my-assistant')} onClick={close} className="text-sm" data-testid="assistant-mine">
                    {t('mine.title')}
                </TextLink>
                {saved ? (
                    <p className="text-xs text-content-muted" data-testid="assistant-saves">
                        {t('saved.on', { days: saved.keepDays })}
                    </p>
                ) : null}
            </Sheet.Header>

            <Sheet.Body>
                {opened === null ? null : (
                    <p className="mb-default text-sm text-content-muted" role="status" data-testid="assistant-opened-chat">
                        {opened.state === 'shown'
                            ? [
                                  t('saved.opened', { date: formatDate(opened.lastTurnAt) }),
                                  ...(opened.earlier > 0 ? [t('saved.earlier', { count: opened.earlier })] : []),
                              ].join(' ')
                            : t(`saved.${opened.state}`)}
                    </p>
                )}
                {turns.length === 0 && opened?.state === 'loading' ? null : turns.length === 0 ? (
                    <EmptyState
                        title={t('emptyTitle')}
                        description={
                            assistant?.compliance
                                ? t('emptyDescription')
                                : // By name: the page behind it may be of a module it does not read.
                                  t(assistant?.proposes ? 'emptyDescriptionModule' : 'emptyDescriptionAnswersOnly', {
                                      modules: (assistant?.modules ?? []).map((m) => MODULE_NAMES[m]).join(', '),
                                  })
                        }
                        data-testid="assistant-empty"
                    >
                        <AssistantStarters
                            route={pageContext.route}
                            beside={pageContext.selectedIds?.length === 1 ? (pageContext.entity ?? null) : null}
                            onPick={(text) => {
                                bring(text);
                                inputRef.current?.focus();
                            }}
                        />
                    </EmptyState>
                ) : (
                    <ol ref={repliesRef} aria-label={t('conversationLabel')} className="flex flex-col gap-section">
                        {turns.map((turn) => (
                            <li key={turn.id} data-testid="assistant-turn">
                                <AssistantTurnView turn={turn} tenantHref={tenantHref} onFollow={close} onForgotten={forget} />
                            </li>
                        ))}
                    </ol>
                )}
            </Sheet.Body>

            <Sheet.Footer>
                <form ref={formRef} className="flex w-full flex-col gap-tight" onSubmit={submit}>
                    {askable && askable.agents.length > 0 ? (
                        <AgentPicker {...askable} agent={agent} onChoose={setChosen} disabled={busy} />
                    ) : null}
                    {/* Epic 55's Textarea, labelled for screen readers only, as
                        the single-line input was. Its `error` slot is a live
                        role="alert", so the over-limit sentence is announced,
                        and it is CONSTANT while the question stays over the
                        limit: a sentence carrying the running count would be
                        read out again on every keystroke. The count lives in
                        the hint below, which is not live. */}
                    <Textarea
                        ref={setInputRef}
                        id={inputId}
                        aria-label={t('questionLabel')}
                        aria-describedby={hintId}
                        data-testid="assistant-input"
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={agent ? t('agent.placeholder', { name: agent.name }) : t('questionPlaceholder')}
                        enterKeyHint={coarsePointer ? 'enter' : 'send'}
                        rows={2}
                        disabled={busy}
                        className="max-h-48 resize-none overflow-y-auto"
                        error={tooLong ? t('questionTooLong', { max: maxChars }) : undefined}
                    />
                    <p id={hintId} className="text-xs text-content-muted" data-testid="assistant-input-hint">
                        {nearLimit
                            ? t('questionCounter', { count: length, max: maxChars })
                            : coarsePointer
                              ? t('questionHintTouch')
                              : t('questionHint')}
                    </p>
                    <div className="flex items-center justify-end gap-tight">
                        {historyWindow.dropped > 0 && !agent ? (
                            <p
                                className="mr-auto text-xs text-content-muted"
                                data-testid="assistant-history-trimmed"
                            >
                                {t('historyTrimmed')}
                            </p>
                        ) : null}
                        {turns.length > 0 && !busy ? (
                            <Button type="button" variant="secondary" onClick={startNewConversation}>
                                {t('newConversation')}
                            </Button>
                        ) : null}
                        {answering ? (
                            <Button type="button" variant="secondary" onClick={cancel}>
                                {t('cancel')}
                            </Button>
                        ) : (
                            <Button type="submit" variant="primary" disabled={length === 0 || tooLong || busy}>
                                {t('send')}
                            </Button>
                        )}
                    </div>
                </form>
            </Sheet.Footer>
        </Sheet>
    );
}

/** The assistant's own entry in the list. No agent's id is empty. */
const ASSISTANT_OPTION = '';

/** Who answers the next question: the assistant, or an agent of the register that takes questions. */
function AgentPicker({
    agents,
    truncated,
    agent,
    onChoose,
    disabled,
}: {
    agents: readonly AskableAgent[];
    /** The workspace has more agents that take questions than the list holds. */
    truncated: boolean;
    agent: AskableAgent | null;
    onChoose: (agent: AskableAgent | null) => void;
    disabled: boolean;
}) {
    const t = useTranslations('assistant');
    const labelId = useId();
    const noteId = useId();
    const options = useMemo(
        () => [
            { value: ASSISTANT_OPTION, label: t('title'), first: true, separatorAfter: true },
            ...agents.map((a) => ({ value: a.id, label: a.name })),
        ],
        [agents, t],
    );
    return (
        <div className="flex flex-col gap-1" data-testid="assistant-agent-picker">
            <div className="flex items-center gap-tight">
                <span id={labelId} className="shrink-0 text-sm text-content-muted">
                    {t('agent.label')}
                </span>
                <Combobox
                    id="assistant-agent"
                    options={options}
                    selected={options.find((o) => o.value === (agent?.id ?? ASSISTANT_OPTION)) ?? null}
                    setSelected={(o) => onChoose(agents.find((a) => a.id === o?.value) ?? null)}
                    buttonProps={{ 'aria-label': `${t('agent.label')} ${agent?.name ?? t('title')}`, className: 'min-w-0 flex-1' }}
                    searchPlaceholder={t('agent.search')}
                    disabled={disabled}
                    aria-describedby={agent ? noteId : undefined}
                    matchTriggerWidth
                    caret
                />
            </div>
            {agent ? (
                <p id={noteId} className="text-xs text-content-muted">
                    {t('agent.note')}
                </p>
            ) : null}
            {truncated ? <p className="text-xs text-content-muted">{t('agent.truncated', { count: agents.length })}</p> : null}
        </div>
    );
}

/**
 * Size the box to its text, up to {@link INPUT_MAX_HEIGHT_PX}, then scroll.
 * Measured from `auto` so it also shrinks when text is deleted. A zero
 * `scrollHeight` means there is no layout (a test environment), and the box
 * keeps its `rows`.
 */
function fitToContent(el: HTMLTextAreaElement | null): void {
    if (el === null) return;
    el.style.height = 'auto';
    if (el.scrollHeight === 0) {
        el.style.height = '';
        return;
    }
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + borders, INPUT_MAX_HEIGHT_PX)}px`;
}

/**
 * Keep what came back for the newest question in view while it grows: the
 * answer arrives whole and after a pause, and a module's cards after that, so
 * the one scroll that showed the question left them all below the edge.
 *
 * What follows the question is brought to the TOP, and the browser goes no
 * further than the end. So a reply that fits is seen to its end, with the
 * question above it where there is room, and a longer one is seen from its
 * first line.
 *
 * A person who has scrolled since is left where they are, and so is one whose
 * press made the turn shorter (a suggestion that was decided). A shorter turn or
 * a taller view can leave nothing to show below, and the browser then moves back
 * to the end by itself: that is nobody's scroll, so the reply is still followed.
 */
function followNewestReply(turns: HTMLOListElement | null): (() => void) | undefined {
    const turn = turns?.lastElementChild;
    const question = turn?.querySelector('[data-testid="assistant-question"]');
    const view = turns?.closest('[data-sheet-body]');
    if (!turn || !question || !view) return undefined;
    let placed = 0;
    let height = 0;
    const place = () => {
        (question.nextElementSibling ?? question).scrollIntoView?.({ block: 'start' });
        placed = view.scrollTop;
        height = turn.scrollHeight;
    };
    place();
    const follow = new ResizeObserver(() => {
        if (view.scrollTop < placed && view.scrollTop + view.clientHeight >= view.scrollHeight - 1) {
            placed = view.scrollTop;
            height = turn.scrollHeight;
        }
        // A browser rounds the place it scrolled to.
        if (Math.abs(view.scrollTop - placed) > 1) follow.disconnect();
        else if (turn.scrollHeight > height) place();
    });
    follow.observe(turn);
    follow.observe(view);
    return () => follow.disconnect();
}

/**
 * Focus is nowhere a person put it: on nothing, on the page body, on a wrapper
 * around the form (the drawer moves focus to its own container when the
 * focused Stop button is removed), or still inside the form itself.
 */
function focusWasLost(form: HTMLFormElement | null): boolean {
    const active = document.activeElement;
    if (active === null || form === null) return true;
    return active.contains(form) || form.contains(active);
}

const COARSE_POINTER = '(pointer: coarse)';

function subscribeCoarsePointer(onChange: () => void): () => void {
    if (typeof window.matchMedia !== 'function') return () => undefined;
    const query = window.matchMedia(COARSE_POINTER);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
}

/** Is the primary pointer a finger? False on the server, and where `matchMedia` is missing. */
function useCoarsePointer(): boolean {
    return useSyncExternalStore(
        subscribeCoarsePointer,
        () => typeof window.matchMedia === 'function' && window.matchMedia(COARSE_POINTER).matches,
        () => false,
    );
}

/** Which note, and which module's card, a turn's proposals get: a module's own card shows its queued ones, by id. */
function proposalsOnScreen(proposals: AssistantTurnState['proposals']) {
    const queued = proposals.filter((p) => p.status === 'PENDING');
    const modules = [...new Set(queued.flatMap((p) => p.module ?? []))];
    const cards = modules.flatMap((module) => {
        // Absent for a module this build does not know, from a newer server.
        const Card = MODULE_SUGGESTIONS[module];
        return Card ? [{ module, Card, ids: queued.flatMap((p) => (p.module === module ? [p.id] : [])) }] : [];
    });
    return {
        cards,
        queued: queued.some((p) => !cards.some((c) => c.module === p.module)),
        withheld: queued.length < proposals.length,
    };
}

/**
 * That something waits in the review queue, and the way there for a person
 * whom its page admits. Anybody else was sent to a page that refused them, and
 * is told who decides instead (Islestone module 6.4d).
 */
function QueuedProposal() {
    const t = useTranslations('assistant');
    const tenantHref = useTenantHref();
    const mayOpen = useMayOpenProposalQueue();
    return (
        <div
            className="flex flex-col gap-1 rounded-md border border-border-subtle bg-bg-subtle p-3"
            data-testid="assistant-proposal-queued"
        >
            <p className="text-sm font-medium text-content-emphasis">{t('proposalQueued')}</p>
            <p className="text-xs text-content-muted">{t(mayOpen ? 'proposalQueuedDescription' : 'proposalQueuedElsewhere')}</p>
            {/* A PRODUCT-authored link, not one derived from model text, so it
                does not go through the nav route table, which exists to
                constrain what the MODEL may name. `/agents/proposals` is the
                real queue; `/agent-proposals` is a redirect shim. */}
            {mayOpen ? (
                <a
                    href={tenantHref('/agents/proposals')}
                    className="inline-flex items-center gap-1 text-xs text-content-default underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus"
                >
                    {t('openReviewQueue')}
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </a>
            ) : null}
        </div>
    );
}

/** One question and everything that came back for it. */
function AssistantTurnView({
    turn,
    tenantHref,
    onFollow,
    onForgotten,
}: {
    turn: AssistantTurn;
    tenantHref: (path: string) => string;
    /** A link to a record was followed, to the page under the sheet. */
    onFollow: () => void;
    /** Something remembered from this question was taken back. */
    onForgotten: (id: string) => void;
}) {
    const t = useTranslations('assistant');
    const words = useAssistantWords();
    const sayRefusal = useQuestionRefusalText();
    const { assistant } = useTenantContext();
    const state = turn.state;
    // Empty for a turn that stopped before it said anything: the line below
    // says why.
    const answerText = words.answer(state);
    const live = state.phase !== 'idle' && state.phase !== 'done';
    // The same lists while the turn is unchanged: the module's card reads by them.
    const linked = useMemo(() => state.records.map((r) => ({ module: r.module, records: linkedRecords(r, tenantHref) })), [state.records, tenantHref]);
    const proposed = useMemo(() => proposalsOnScreen(state.proposals), [state.proposals]);

    return (
        <div className="flex flex-col gap-default">
            {/* ── THE QUESTION, AS TYPED (#5054) ──
                React text with `whitespace-pre-wrap`, so a pasted process
                keeps its line breaks and markup in it is shown, not run. */}
            <div
                className="rounded-md border border-border-subtle bg-bg-subtle p-3"
                data-testid="assistant-question"
            >
                {turn.agent ? (
                    <p className="text-xs text-content-muted">{t('agent.asked', { name: turn.agent.name })}</p>
                ) : (
                    <p className="sr-only">{t('youAsked')}</p>
                )}
                <p className="whitespace-pre-wrap break-words text-sm text-content-emphasis">
                    {turn.question}
                </p>
            </div>

            {/* ── WHAT IT IS DOING (#3848) ──
                A silent pause reads as a hang, so the phase is always on
                screen while the turn is live, and a tool call is NAMED rather
                than reduced to a spinner. */}
            {live ? (
                <p className="text-sm text-content-muted" aria-live="polite" data-testid="assistant-phase">
                    {state.callingTool !== null
                        ? words.calling(state.callingTool)
                        : state.phase === 'answering'
                          ? t('phaseAnswering')
                          : turn.agent
                            ? t('agent.working', { name: turn.agent.name })
                            : t('phaseThinking')}
                </p>
            ) : null}

            {state.calls.length > 0 ? (
                <ul className="flex flex-col gap-1 text-xs text-content-subtle" data-testid="assistant-calls">
                    {state.calls.map((call, i) => (
                        <li key={`${call.name}-${i}`} className="flex items-center gap-1.5">
                            <span>
                                {!call.ok
                                    ? t('toolFailed', { tool: words.tool(call.name) })
                                    : call.truncated
                                      ? t('toolTruncated', { tool: words.tool(call.name) })
                                      : words.tool(call.name)}
                            </span>
                        </li>
                    ))}
                </ul>
            ) : null}

            {state.remembered.map((fact) => (
                <RememberedNote key={fact.id} {...fact} onUndone={onForgotten} />
            ))}

            {/* ── A REFUSAL SHOWS ITS REASON (#3849) ──
                Rendered as its own block with the reason, never as a blank
                answer or a generic error: a refusal the user cannot account
                for reads as a malfunction, and they retry, which spends again. */}
            {state.refusal !== null ? (
                <div
                    className="flex flex-col gap-1 rounded-md border border-border-subtle bg-bg-muted p-3"
                    data-testid="assistant-refusal"
                >
                    <p className="flex items-center gap-1.5 text-sm font-medium text-content-emphasis">
                        <TriangleWarning className="h-4 w-4" aria-hidden="true" />
                        {t('refusalTitle')}
                    </p>
                    <p className="text-sm text-content-default">{words.refusal(state, state.refusal)}</p>
                </div>
            ) : null}

            {state.answer !== null ? (
                <div className="flex flex-col gap-compact" data-testid="assistant-answer">
                    {answerText !== '' ? (
                        <AnswerText text={answerText} records={linked.flatMap((l) => l.records)} onFollow={onFollow} />
                    ) : null}

                    {/* ── TRUNCATION IS LABELLED (#3850) ──
                        Beside the answer, not only in the call list: a total
                        computed from a partial set is wrong, and the reader of
                        the sentence is the one who needs to know. */}
                    {state.truncatedAny ? (
                        <p
                            className="rounded-md border border-border-subtle bg-bg-subtle p-2 text-xs text-content-muted"
                            data-testid="assistant-truncated"
                        >
                            {t('truncatedNotice')}
                        </p>
                    ) : null}

                    {/* ── WHAT IT SAYS AND DID NOT READ (gate H7) ──
                        In its own words, for a person to look at. No verdict:
                        a right answer may have worked one out. */}
                    {state.notRead.length > 0 ? (
                        <p
                            className="break-words rounded-md border border-border-subtle bg-bg-subtle p-2 text-xs text-content-muted"
                            data-testid="assistant-not-read"
                        >
                            {t('notRead', { said: state.notRead.join(' · ') })}
                        </p>
                    ) : null}

                    {state.attachments.length > 0 ? <AnswerAttachments attachments={state.attachments} /> : null}
                    {state.attachmentsLeftOut > 0 ? (
                        <p className="text-xs text-content-muted">{t('saved.leftOut', { count: state.attachmentsLeftOut })}</p>
                    ) : null}

                    {/* ── A QUARANTINED PROPOSAL IS NEVER "QUEUED" (#3847) ──
                        The server's prose already says this, and the UI must
                        not undo it. Keyed on each one's STATUS rather than on
                        the presence of a proposal: "we have a proposal" and "it
                        reached the queue" are different facts. Anything that is
                        not explicitly QUARANTINED still has to EARN the queued
                        label, so `proposalsOnScreen` checks for the pending
                        state by name and not by a negation. An earlier turn
                        keeps its label as the conversation scrolls.

                        ── A MODULE'S OWN IS DECIDED HERE (Islestone module 6.4c) ──
                        By its card, which reads what each would change as the
                        person who asked. Everything else is decided in the
                        review queue, and so is a module's where its card cannot
                        be had: the same note stands in its place. */}
                    {proposed.cards.map(({ module, ids, Card }) => (
                        <Card key={module} ids={ids} onFollow={onFollow} fallback={<QueuedProposal />} />
                    ))}
                    {proposed.queued ? <QueuedProposal /> : null}
                    {proposed.withheld ? (
                        <div
                            className="flex flex-col gap-1 rounded-md border border-border-subtle bg-bg-muted p-3"
                            data-testid="assistant-proposal-quarantined"
                        >
                            <p className="text-sm font-medium text-content-emphasis">
                                {t('proposalQuarantined')}
                            </p>
                            <p className="text-xs text-content-muted">{t('proposalQuarantinedDescription')}</p>
                            {/* No link to the review queue. It is not
                                there, and offering the link would imply it
                                is. */}
                        </div>
                    ) : null}

                    {/* ── THE LIST THAT WAS ASKED FOR (Islestone module 7.3) ──
                        By the module's card, with the link to it. A list that
                        was only read keeps its plain link below. */}
                    {state.records.map(({ module, shown }) => {
                        const List = MODULE_LISTS[module];
                        return List && shown ? (
                            <List key={module} shown={shown} tenantHref={tenantHref} fallback={<AnswerPageLink href={tenantHref(shown.path)}>{t('openList')}</AnswerPageLink>} />
                        ) : null;
                    })}

                    {/* ── WHAT IT NAMES, DRAWN BY THE MODULE (Islestone module 6.4b) ──
                        Read again as the person, so a card is the record as it
                        is now, whatever the sentence above says of it. */}
                    {linked.map(({ module, records }) => {
                        const Records = MODULE_RECORDS[module];
                        return Records && records.length > 0 ? <Records key={module} records={records} onFollow={onFollow} /> : null;
                    })}

                    {/* ── DEEP LINKS, NOT NAVIGATION (#3844, #3846) ──
                        An anchor the user activates. Built with `tenantHref`
                        so the slug is never hand-assembled. */}
                    <AssistantDeepLinks
                        answer={assistant?.compliance ? state.answer : null}
                        pages={state.pages}
                        lists={state.records.flatMap((r) => (r.shown && MODULE_LISTS[r.module] ? [] : (r.list ?? [])))}
                        views={state.records.flatMap((r) =>
                            (r.views ?? []).flatMap(({ key, path }) => {
                                const text = words.view(r.module, key);
                                return text === null ? [] : [{ path, text }];
                            }),
                        )}
                        tenantHref={tenantHref}
                        label={(page) => t('openPage', { page })}
                        listLabel={t('openList')}
                    />
                </div>
            ) : null}

            {state.halt !== null ? (
                <p className="text-xs text-content-muted" data-testid="assistant-halt">
                    {t('haltTitle')} — {words.halt(state)}
                </p>
            ) : null}

            {state.saved === 'failed' ? (
                <p className="text-xs text-content-muted" data-testid="assistant-not-saved">
                    {t('saved.not')}
                </p>
            ) : null}

            {state.stopped ? (
                <p className="text-xs text-content-muted" data-testid="assistant-stopped">
                    {t(turn.agent ? 'agent.stopped' : 'stopped')}
                </p>
            ) : null}

            {state.agentEnd !== null ? (
                <p className="text-sm text-content-default" data-testid="assistant-agent-end">
                    {t(`agent.end.${state.agentEnd}`)}
                </p>
            ) : null}

            {/* An ERROR is a transport failure and is NOT dressed up as a
                refusal. The two have different causes and different remedies,
                and collapsing them would make "try again" the advice for a
                governance decision. */}
            {state.error !== null ? (
                <div
                    className="flex flex-col gap-1 rounded-md border border-border-danger bg-bg-muted p-3"
                    data-testid="assistant-error"
                >
                    <p className="text-sm font-medium text-content-emphasis">{t(turn.agent ? 'agent.refused' : 'errorTitle')}</p>
                    <p className="text-sm text-content-default">
                        {turn.agent ? sayRefusal(state.error) : words.refusal(state, state.error)}
                    </p>
                </div>
            ) : null}

            {state.connectionClosed ? (
                <div
                    className="flex flex-col gap-1 rounded-md border border-border-danger bg-bg-muted p-3"
                    data-testid="assistant-error"
                >
                    <p className="text-sm font-medium text-content-emphasis">{t('errorTitle')}</p>
                    <p className="text-sm text-content-default">{t('connectionClosed')}</p>
                </div>
            ) : null}
        </div>
    );
}

/**
 * Render a link for each nav route the answer names.
 *
 * The answer has ALREADY been checked server-side — an answer naming a route
 * the nav cannot vouch for is replaced with a refusal before it is streamed
 * (`checkGuidanceRoutes`). This re-derives the links from the text rather
 * than trusting a separate list, so a link can only ever point at something
 * the sentence beside it actually mentions. The held modules' pages come with
 * the answer instead, picked from the same text by the server: which pages a
 * module has is in its manifest, which this chunk does not carry. `answer` is
 * `null` for a person whose assistant is about a module alone (6.4d): a path of
 * the product in it is then a quotation, and never a link.
 *
 * `lists` are pages of a held module with the filters of the list the answer
 * was read from. Plain addresses like the others, and for one more reason: a
 * list reads its filters from the address when its page loads, so a person who
 * is on that list already would see no change from anything less. `views` are
 * the pages the answer's figures are on (6.4e), each in the module's words; one
 * the answer also names by its address stands once.
 */
function AssistantDeepLinks({
    answer,
    pages,
    lists,
    views,
    tenantHref,
    label,
    listLabel,
}: {
    answer: string | null;
    pages: readonly string[];
    lists: readonly string[];
    views: readonly { path: string; text: string }[];
    tenantHref: (path: string) => string;
    label: (page: string) => string;
    listLabel: string;
}) {
    const links = [
        ...lists.map((path) => ({ path, text: listLabel })),
        ...views,
        ...[...(answer === null ? [] : extractLinkableRoutes(answer)), ...pages]
            .filter((path) => !views.some((view) => view.path === path))
            .map((path) => ({ path, text: label(path) })),
    ];
    if (links.length === 0) return null;

    return (
        <ul className="flex flex-wrap gap-tight" data-testid="assistant-links">
            {links.map(({ path, text }) => (
                <li key={`${text} ${path}`}>
                    <AnswerPageLink href={tenantHref(path)}>{text}</AnswerPageLink>
                </li>
            ))}
        </ul>
    );
}

/**
 * Routes mentioned in the answer, deduplicated and in first-mention order.
 *
 * Imported from the server module so the client cannot develop its own idea
 * of which routes exist — one table, two readers.
 */
function extractLinkableRoutes(answer: string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const token of pathTokensIn(answer)) {
        if (isKnownAssistantRoute(token) && !seen.has(token)) {
            seen.add(token);
            out.push(token);
        }
    }
    return out;
}

/*
 * BORDER TONE — subtle, not default.
 *
 * The policy in `tests/guards/border-tone-budget.test.ts` reserves the STRONG
 * tone for "surfaces that need explicit containment: card outer border, table
 * outer border, modal/sheet boundary" and makes the quiet one the default for
 * "quiet panel boundaries" and form-field outlines, with the tie-break
 * written down: if you have to ask which, the answer is the quiet one.
 *
 * (The strong class name is deliberately not written out here: a comment
 * naming it is a scar the counting guard would read as a live use.)
 *
 * Every bordered block in this file sits INSIDE the sheet — the sheet is the
 * discrete surface, and these are panels within it. So `subtle` is not a
 * concession to the budget, it is the tone the policy actually specifies.
 */
