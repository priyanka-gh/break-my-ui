import { evaluate, type Verdict } from './evaluate.ts';
import { STATES, type ModeId, type Run, type Scenario, type Snapshot, type StateId } from './types.ts';

/** Keeps runs on pages with many calls to a sensible length. */
const MAX_CALLS = 5;
/** Longer than the longest usual pause between retries, which is 4 seconds. */
const RETRY_GAP_MS = 5000;

export interface Check {
  state: StateId;
  name: string;
  targets: string[];
  scenario?: Scenario;
}

/** Notes what the normal page showed, and picks the calls to change. */
export function readBaseline(run: Run, base: Snapshot, wanted?: (key: string) => boolean) {
  const working = base.calls.filter((c) => c.status >= 200 && c.status < 300);
  run.blocked = base.blocked;
  run.calls = working;
  run.targets = working.map((c) => c.key).filter((k) => !wanted || wanted(k));
  run.longKeys = base.longKeys;
  run.baseIndicators = base.indicators;
}

export const noCallsReason = (base: Snapshot) => (base.calls.length
  ? 'The API calls on this page are already failing. Get the normal page working, then try again.'
  : 'This page made no JSON GET calls from the browser. Data loaded on the server or through GraphQL is not supported yet.');

export function planChecks(run: Run, base: Snapshot, modes: ModeId[], scenarios: Scenario[], howToPick: string): { plan: Check[]; notes: string[] } {
  const plan: Check[] = [];
  const notes: string[] = [];
  if (!run.targets.length && modes.includes('data')) notes.push(`Data checks were skipped. ${noCallsReason(base)}`);
  // One call at a time, or the first failure on the page hides all the others.
  for (const { id: state, name, mode } of STATES) {
    if (!modes.includes(mode)) continue;
    if (state === 'scenario') {
      for (const s of scenarios) if (run.targets.includes(s.call)) plan.push({ state, name: s.name, targets: [s.call], scenario: s });
      continue;
    }
    if (mode === 'input' && !base.forms) continue;
    if (mode !== 'data') {
      plan.push({ state, name, targets: [] });
      continue;
    }
    if (!run.targets.length) continue;
    const each = state === 'empty' ? run.calls.filter((c) => c.hasItems && run.targets.includes(c.key)).map((c) => c.key) : run.targets;
    if (state === 'long' || state === 'loggedout' || each.length < 2) plan.push({ state, name, targets: each.length ? each : run.targets });
    else plan.push(...each.slice(0, MAX_CALLS).map((key) => ({ state, name, targets: [key] })));
  }
  if (modes.includes('input') && !base.forms) notes.push('Input checks were skipped, because no form was visible when the page loaded.');
  if (modes.includes('data') && run.targets.length > MAX_CALLS) notes.push(`This page makes ${run.targets.length} calls. Only the first ${MAX_CALLS} were tested one by one; ${howToPick}.`);
  return { plan, notes };
}

/**
 * Data libraries often retry a failed call for several seconds before they
 * tell the user, and may then show the message only briefly. So a failing
 * verdict only counts once the retries are over.
 */
export async function judge(state: StateId, base: Snapshot, first: Snapshot, failing: boolean, lookAgain: () => Promise<Snapshot>): Promise<{ verdict: Verdict; snap: Snapshot }> {
  let snap = first;
  let verdict = evaluate(state, base, snap, failing);
  for (let i = 0; i < 30 && failing && verdict.status !== 'passed' && snap.hits && snap.sinceHit < RETRY_GAP_MS; i++) {
    await new Promise((r) => setTimeout(r, 400));
    snap = await lookAgain();
    verdict = evaluate(state, base, snap, failing);
  }
  return { verdict, snap };
}
