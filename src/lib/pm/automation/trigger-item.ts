/**
 * Whether a trigger names a work item (Islestone module A35e; Islestone's
 * `lib/automation/trigger-item.ts`, sub-phase 5.1b, same licensor), in a file of
 * its own so the rule's sheet, on the Automations pages' first load, does not
 * carry the builder's draft and the actions' schemas. Pure and client-safe.
 */
import { AUTOMATION_EVENTS, eventHasItem, isKnownAutomationEvent } from './events';

/** Does the trigger name a work item, so conditions on it and actions on it apply? */
export const triggerHasItem = (event: string): boolean => isKnownAutomationEvent(event) && eventHasItem(event);

/** Can the rule run on a work item a person names ("Run now")? Only when its trigger is about the item itself. */
export const triggerRunsOnItem = (event: string): boolean => isKnownAutomationEvent(event) && AUTOMATION_EVENTS[event].item === 'entity';
