import { FAILURES, stateInfo, type Problem, type Snapshot, type StateId, type StateResult } from './types.ts';

export type Verdict = Pick<StateResult, 'state' | 'status' | 'problems' | 'errors' | 'note'>;

const ERROR_WORDS = /error|fail|wrong|could ?n[o']t|couldn’t|unable|try again|retry|problem|unavailable|sorry|can[’']?t|cannot|offline/i;
const LOADING_LINE = /^(loading|downloading|fetching|updating|refreshing|retrieving|searching|please wait)\b|\b(loading|downloading|fetching|updating|refreshing|retrieving|searching)\s*(\.{2,}|…)?$/i;
/** Other ways of asking someone to wait, such as "Getting things ready…" or "Just a moment". */
const WAITING_LINE = /^\p{L}{2,}ing\b.*(\.{2,}|…)$|^((just )?(a|one) (moment|second|sec)|hang on|hold on|almost (there|ready))\b/iu;
/** Short status lines only, so prose that mentions loading does not count. */
export const isLoadingLine = (line: string) => line.length <= 40 && (LOADING_LINE.test(line) || WAITING_LINE.test(line));

const SIGN_IN_WORDS = /sign(ed)? ?(in|out)|log(ged)? ?(in|out)|session|expired|unauthori[sz]ed/i;
const ACCESS_WORDS = /permission|access|allowed|authori[sz]ed|forbidden|denied|admin/i;

/** Error objects or stack traces printed where a person should see a message. */
const RAW_DETAILS = /^\s*[{[]\s*["{[].{60,}|"stack"\s*:|\bat \S+ \(?(https?|webpack|file):\/\//;

/** Single words that still explain what happened, as in "Error :(". */
const ONE_WORD = /^\W*(error|failed|failure|oops|offline|unavailable|forbidden|unauthori[sz]ed|empty|none|nothing)\b/i;

const normal = (line: string) => line.replace(/\d+([.,]\d+)*/g, '#').trim().toLowerCase();

/** Lines a person would read as a message, that the normal page does not have. */
export function newMessages(base: Snapshot, now: Snapshot): string[] {
  const known = new Set(base.lines.map(normal));
  return now.lines.filter((line) => {
    if (known.has(normal(line)) || isLoadingLine(line)) return false;
    const words = line.split(/\s+/).filter((w) => /\p{L}/u.test(w));
    return words.length >= 2 || ONE_WORD.test(line) || /[^\u0000-\u024F\s]{4,}/.test(line);
  });
}

const problem = (title: string, detail: string, expected: string): Problem => ({ severity: 'problem', title, detail, expected });
const check = (title: string, detail: string, expected: string): Problem => ({ severity: 'check', title, detail, expected });

/** True when everything on the normal page is still there. */
function looksNormal(base: Snapshot, now: Snapshot) {
  const shown = new Set(now.lines.map(normal));
  return base.lines.every((line) => isLoadingLine(line) || shown.has(normal(line)));
}

/** True when only a small part of the page depended on the call. */
function mostlyThere(base: Snapshot, now: Snapshot) {
  const shown = new Set(now.lines.map(normal));
  const wanted = base.lines.filter((line) => !isLoadingLine(line));
  return wanted.filter((line) => shown.has(normal(line))).length >= wanted.length * 0.8;
}

export function skipReason(state: StateId, base: Snapshot, targets: string[]): string | null {
  const calls = base.calls.filter((c) => targets.includes(c.key));
  if (state === 'empty' && !calls.some((c) => c.hasItems)) return 'The response has no lists with items in them.';
  if (state === 'long' && !base.longKeys.length) return 'No text from the response was found on the page.';
  return null;
}

export function evaluate(state: StateId, base: Snapshot, now: Snapshot, failing = !!FAILURES[state]): Verdict {
  const problems: Problem[] = [];
  const errors = now.errors.filter((e) => !base.errors.includes(e));
  const done = (note = ''): Verdict => {
    if (errors.length && !problems.length) {
      problems.push(problem('Uncaught error', 'The page threw an error it did not handle.', 'Handle this response without an uncaught error.'));
    }
    const status = problems.some((p) => p.severity === 'problem') ? 'problem' : problems.length ? 'check' : 'passed';
    // The notes describe a check that went well.
    return { state, status, problems, errors, note: problems.length ? '' : note };
  };

  if (now.findings) {
    if (now.findings.skip) return { state, status: 'skipped', problems, errors: [], note: now.findings.note };
    problems.push(...now.findings.found);
    return done(now.findings.note);
  }
  if (stateInfo(state).mode === 'input') {
    if (base.lines.length && !now.lines.length) {
      // The request is still unanswered at this point, so the page may well come back.
      if (now.formResults.some((f) => f.sent)) problems.push(check('Page is blank while sending', 'Everything disappeared as soon as the form was sent, and stayed away while waiting for an answer.', 'Keep the form visible and show that it is being sent.'));
      else problems.push(problem('Page goes blank', 'Everything on the page disappeared after the form was used.', 'Keep the page visible whatever is typed.'));
      return done();
    }
    const { skip, note } = judgeInput(state, now, problems);
    return skip ? { state, status: 'skipped', problems, errors: [], note } : done(note);
  }
  if (now.path !== base.path) {
    if (state === 'loggedout') return done(`The page sent the user to ${now.path}.`);
    problems.push(check('Page moved elsewhere', `The page went to ${now.path}.`, 'Stay on the page, unless this redirect is intended.'));
    return done();
  }
  if (stateInfo(state).mode === 'language') {
    const { skip, note } = judgeLanguage(state, base, now, problems);
    return skip ? { state, status: 'skipped', problems, errors: [], note } : done(note);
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
    else if (!messages.length && mostlyThere(base, now)) problems.push(check('Nothing explains the gap', 'Part of the page was empty, with nothing to say why. The rest looked normal.', 'Say that there are no items, unless this part only adds detail.'));
    else if (!messages.length) problems.push(problem('No message shown', 'The list was empty, with nothing to explain why.', 'Show a short message when there are no items.'));
    return done('A message explained the empty list.');
  }

  if (failing) {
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

  if (state === 'scenario') {
    if (stuck) problems.push(problem('Loading never stops', 'The page still looked like it was loading.', 'Show this response, or say what is wrong with it.'));
    const usual = new Set(base.overflow.map((o) => o.element));
    judgeOverflow(base, { ...now, overflow: now.overflow.filter((o) => !usual.has(o.element)) }, problems);
    return done('The page coped with this response.');
  }

  judgeOverflow(base, now, problems);
  return done('Long text stayed inside its container.');
}

function judgeOverflow(base: Snapshot, now: Snapshot, problems: Problem[]) {
  const spills = now.overflow.filter((o) => o.kind === 'overflow');
  const cuts = now.overflow.filter((o) => o.kind === 'cut');
  if (spills.length) problems.push(problem('Text overflows', `Content runs outside ${spills[0]!.element}.`, 'Wrap or shorten long text so it stays inside its container.'));
  else if (now.scrollsSideways && !base.scrollsSideways) problems.push(problem('Page scrolls sideways', `${now.widest || 'Something'} made the page wider than the window.`, 'Keep long text within the page width.'));
  if (cuts.length) problems.push(check('Text is cut off', `Text is clipped by ${cuts[0]!.element} with no ellipsis.`, 'Wrap the text, or show an ellipsis.'));
}

function judgeLanguage(state: StateId, base: Snapshot, now: Snapshot, problems: Problem[]): { skip?: boolean; note: string } {
  if (state === 'translated') {
    judgeOverflow(base, now, problems);
    return { note: 'Longer text still fitted.' };
  }

  if (state === 'rtl') {
    const flip = now.flip;
    if (!flip) return { skip: true, note: 'The page had no text to compare.' };
    if (flip.already) return { skip: true, note: 'This page is already right to left.' };
    if (flip.offscreen.length) problems.push(problem('Content leaves the screen', `${flip.offscreen[0]} moved out of view.`, 'Use logical CSS such as inset-inline-start instead of left and right.'));
    judgeOverflow(base, now, problems);
    if (flip.stayed.length) {
      const more = flip.stayed.length > 3 ? ` and ${flip.stayed.length - 3} more` : '';
      problems.push(check('Some content did not flip', `These kept their left-to-right position: ${flip.stayed.slice(0, 3).join(', ')}${more}.`, 'Use logical CSS such as margin-inline-start and text-align: start.'));
    }
    return { note: 'The layout flipped.' };
  }

  const after = new Set(now.uiLines.map(normal));
  const same = base.uiLines.filter((line) => after.has(normal(line)));
  if (!base.uiLines.length || same.length > base.uiLines.length * 0.7) {
    return { skip: true, note: 'The page did not change language, so there was nothing to compare.' };
  }
  if (same.length) {
    const some = same.slice(0, 3).map((line) => `"${line.slice(0, 60)}"`).join(', ');
    problems.push(check('Some text was not translated', `${same.length} of ${base.uiLines.length} lines stayed the same, such as ${some}.`, 'Move this text into the translation files, unless it is a name.'));
  }
  return { note: 'All interface text changed language.' };
}

function judgeInput(state: StateId, now: Snapshot, problems: Problem[]): { skip?: boolean; note: string } {
  const forms = now.formResults;
  if (!forms.length) return { skip: true, note: 'The form was gone before it could be used.' };

  if (state === 'emptyform') {
    const sent = forms.find((f) => f.sent);
    const silent = forms.find((f) => !f.sent && !f.explained);
    if (sent) problems.push(check('Empty form was sent', `${sent.form} tried to send with nothing filled in.`, 'Check required fields first, unless every field is optional.'));
    if (silent) problems.push(problem('Nothing explains the problem', `${silent.form} did not send, and did not say why.`, 'Show which fields need attention.'));
    return { note: 'The form asked for the missing details.' };
  }

  if (state === 'odd') {
    if (now.typedHtmlRan) problems.push(problem('Typed HTML becomes part of the page', 'HTML typed into a field was turned into real page content. Attackers can use this to run scripts.', 'Show typed text as plain text, or sanitise it first.'));
    const spill = now.overflow[0];
    if (spill) problems.push(problem('Typed text breaks the layout', `Text runs outside ${spill.element}.`, 'Wrap or shorten long text.'));
    return { note: 'The page coped with unusual text.' };
  }

  const twice = forms.find((f) => f.repeated.length);
  if (twice) problems.push(problem('Sent twice', `${twice.form} sent ${twice.repeated[0]!.replace(/https?:\/\/[^/]+/, '')} twice.`, 'Disable the button or ignore clicks while the first request is running.'));
  else if (forms.every((f) => !f.sent)) return { skip: true, note: 'The form did not send anything with the test details, so this could not be checked.' };
  else if (forms.every((f) => !f.sent || f.native)) return { skip: true, note: 'This form sends by loading a new page, which is not checked.' };
  return { note: 'The second click was ignored.' };
}

/** For pages that reload or redirect so often that they can never be read. */
export function keepsReloading(state: StateId): Verdict {
  return {
    state, status: 'problem', errors: [], note: '',
    problems: [problem('Page keeps reloading', 'The page reloaded or redirected again and again.', 'Stop after one redirect, and do not redirect from the page the user is sent to.')],
  };
}
