import { FAILURES, type Problem, type Snapshot, type StateId, type StateResult } from './types.ts';

export type Verdict = Pick<StateResult, 'state' | 'status' | 'problems' | 'errors' | 'note'>;

const ERROR_WORDS = /error|fail|wrong|could ?n[o']t|couldn’t|unable|try again|retry|problem|unavailable|sorry|can[’']?t|cannot|offline/i;
const LOADING_LINE = /^(loading|fetching|updating|refreshing|please wait)\b|\b(loading|fetching|updating|refreshing)\s*(\.{2,}|…)?$/i;
/** Short status lines only, so prose that mentions loading does not count. */
export const isLoadingLine = (line: string) => line.length <= 40 && LOADING_LINE.test(line);

const SIGN_IN_WORDS = /sign(ed)? ?(in|out)|log(ged)? ?(in|out)|session|expired|unauthori[sz]ed/i;
const ACCESS_WORDS = /permission|access|allowed|authori[sz]ed|forbidden|denied|admin/i;

/** Error objects or stack traces printed where a person should see a message. */
const RAW_DETAILS = /^\s*[{[]\s*["{[].{60,}|"stack"\s*:|\bat \S+ \(?(https?|webpack|file):\/\//;

const normal = (line: string) => line.replace(/\d+([.,]\d+)*/g, '#').trim().toLowerCase();

/** Lines a person would read as a message, that the normal page does not have. */
export function newMessages(base: Snapshot, now: Snapshot): string[] {
  const known = new Set(base.lines.map(normal));
  return now.lines.filter((line) => {
    if (known.has(normal(line)) || isLoadingLine(line)) return false;
    const words = line.split(/\s+/).filter((w) => /\p{L}/u.test(w));
    return words.length >= 2 || /[^\u0000-\u024F\s]{4,}/.test(line);
  });
}

const problem = (title: string, detail: string, expected: string): Problem => ({ severity: 'problem', title, detail, expected });
const check = (title: string, detail: string, expected: string): Problem => ({ severity: 'check', title, detail, expected });

/** True when everything on the normal page is still there. */
function looksNormal(base: Snapshot, now: Snapshot) {
  const shown = new Set(now.lines.map(normal));
  return base.lines.every((line) => isLoadingLine(line) || shown.has(normal(line)));
}

export function skipReason(state: StateId, base: Snapshot, targets: string[]): string | null {
  const calls = base.calls.filter((c) => targets.includes(c.key));
  if (state === 'empty' && !calls.some((c) => c.hasItems)) return 'The response has no lists with items in them.';
  if (state === 'long' && !base.longKeys.length) return 'No text from the response was found on the page.';
  return null;
}

export function evaluate(state: StateId, base: Snapshot, now: Snapshot): Verdict {
  const problems: Problem[] = [];
  const errors = now.errors.filter((e) => !base.errors.includes(e));
  const done = (note = ''): Verdict => {
    if (errors.length && !problems.length) {
      problems.push(problem('Uncaught error', 'The page threw an error it did not handle.', 'Handle this response without an uncaught error.'));
    }
    const status = problems.some((p) => p.severity === 'problem') ? 'problem' : problems.length ? 'check' : 'passed';
    return { state, status, problems, errors, note };
  };

  if (now.path !== base.path) {
    if (state === 'loggedout') return done(`The page sent the user to ${now.path}.`);
    problems.push(check('Page moved elsewhere', `The page went to ${now.path}.`, 'Stay on the page, unless this redirect is intended.'));
    return done();
  }
  if (!now.hits) return { state, status: 'skipped', problems, errors: [], note: 'The page did not make the call this time.' };

  if (base.lines.length && !now.lines.length && state !== 'slow') {
    problems.push(problem('Page goes blank', 'Everything on the page disappeared.', 'Keep the page visible and explain what happened.'));
    return done();
  }
  const messages = newMessages(base, now);
  if (messages.some((m) => RAW_DETAILS.test(m))) {
    problems.push(problem('Raw error details shown', 'The page printed technical data, such as an error object or stack trace.', 'Show a short, readable message instead.'));
    return done();
  }
  const stuck = now.indicators > base.indicators;

  if (state === 'slow') {
    if (!stuck && looksNormal(base, now)) return done('The page was already usable while this call was waiting.');
    if (!stuck) problems.push(problem('No loading indicator', 'Nothing showed that data was on its way.', 'Show a loading message, spinner or skeleton while waiting.'));
    return done('A loading indicator appeared.');
  }

  if (state === 'empty') {
    if (stuck) problems.push(problem('Loading never stops', 'The page still looked like it was loading.', 'Treat an empty list as a finished response.'));
    else if (!messages.length) problems.push(problem('No message shown', 'The list was empty, with nothing to explain why.', 'Show a short message when there are no items.'));
    return done('A message explained the empty list.');
  }

  if (FAILURES[state]) {
    const alert = now.alertVisible;
    const says = (words: RegExp) => messages.some((m) => words.test(m));
    const specific = (state === 'loggedout' && says(SIGN_IN_WORDS)) || (state === 'forbidden' && says(ACCESS_WORDS));
    const explained = alert || specific || says(ERROR_WORDS);
    const expected = {
      loggedout: 'Send the user to sign in, or say that their session has ended.',
      forbidden: 'Say that the user does not have access.',
    }[state as string] ?? 'Show an error message, ideally with a retry.';
    if (stuck && !explained) problems.push(problem('Loading never stops', 'The call failed, but the page kept loading.', `Stop loading. ${expected}`));
    else if (!explained && messages.length) problems.push(check('Error may be hidden', 'New text appeared, but it did not read like an error.', expected));
    else if (!explained && looksNormal(base, now)) problems.push(check('Failure not mentioned', 'The page looked normal although a call failed.', expected));
    else if (!explained) problems.push(problem('No error message', 'The call failed and the page did not say so.', expected));
    if (state === 'loggedout' && !specific) return done('An error message appeared, though it did not mention signing in.');
    return done('An error message appeared.');
  }

  const spills = now.overflow.filter((o) => o.kind === 'overflow');
  const cuts = now.overflow.filter((o) => o.kind === 'cut');
  if (spills.length) problems.push(problem('Text overflows', `Content runs outside ${spills[0]!.element}.`, 'Wrap or shorten long text so it stays inside its container.'));
  else if (now.scrollsSideways && !base.scrollsSideways) problems.push(problem('Page scrolls sideways', 'Long text made the page wider than the window.', 'Keep long text within the page width.'));
  if (cuts.length) problems.push(check('Text is cut off', `Text is clipped by ${cuts[0]!.element} with no ellipsis.`, 'Wrap the text, or show an ellipsis.'));
  return done('Long text stayed inside its container.');
}

/** For pages that reload or redirect so often that they can never be read. */
export function keepsReloading(state: StateId): Verdict {
  return {
    state, status: 'problem', errors: [], note: '',
    problems: [problem('Page keeps reloading', 'The page reloaded or redirected again and again.', 'Stop after one redirect, and do not redirect from the page the user is sent to.')],
  };
}
