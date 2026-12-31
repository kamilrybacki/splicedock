// What a request says that waits because of text from outside (ADR 0024).

import type { AfterOutsideText } from '../../contracts/outbound/after-outside-text.js';

/** What the audit log and the metrics call it. */
export const OUTSIDE_TEXT_RULE = 'outside_text';

const REASON = 'after text from ';
/** Why a person is asked, stored with the request. */
export const reasonOf = ({ source }: AfterOutsideText): string => REASON + source;
/** Where the text came from, if that is the reason of a request. */
export const sourceIn = (reason: string | null | undefined): string | undefined => (reason?.startsWith(REASON) ? reason.slice(REASON.length) : undefined);
/** For the agent, which should be able to tell its user. */
export const explain = ({ source }: AfterOutsideText): string => `This call changes something, and it comes after text from ${source}, so a person has to look at it first. `;
export const NOBODY_TO_ASK = 'That is not possible, because only a caller with a profile token can ask a person.';
