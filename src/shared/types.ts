import type { DesignRules } from './design.ts';

export type StateId = 'scenario' | 'empty' | 'error' | 'slow' | 'long' | 'loggedout' | 'forbidden' | 'translated' | 'rtl' | 'language' | 'emptyform' | 'odd' | 'double' | 'keyboard' | 'names' | 'colours' | 'spacing' | 'type';

export type ModeId = 'data' | 'language' | 'access' | 'input' | 'design';
export const MODES: { id: ModeId; name: string }[] = [{ id: 'data', name: 'Data' }, { id: 'language', name: 'Language' }, { id: 'access', name: 'Access' }, { id: 'input', name: 'Input' }, { id: 'design', name: 'Design' }];

export const STATES: { id: StateId; mode: ModeId; name: string; change: string }[] = [
  { id: 'empty', mode: 'data', name: 'Empty', change: 'Every list in the response was empty' },
  { id: 'error', mode: 'data', name: 'Error', change: 'The call returned a 500 error' },
  { id: 'slow', mode: 'data', name: 'Slow', change: 'The response was held back for 5 seconds' },
  { id: 'long', mode: 'data', name: 'Long text', change: 'Displayed names and labels were about 80 characters long' },
  { id: 'loggedout', mode: 'data', name: 'Logged out', change: 'Every call returned 401, as if the session had expired' },
  { id: 'forbidden', mode: 'data', name: 'No permission', change: 'The call returned 403, as if the user lacked access' },
  { id: 'scenario', mode: 'data', name: 'Scenario', change: 'The call returned a response you wrote' },
  { id: 'translated', mode: 'language', name: 'Longer translation', change: 'Interface text was made 30% to 80% longer, as many translations are' },
  { id: 'rtl', mode: 'language', name: 'Right to left', change: 'The page was set to right to left, as for Arabic or Hebrew' },
  { id: 'language', mode: 'language', name: 'Other language', change: 'The browser asked for the page in another language' },
  { id: 'keyboard', mode: 'access', name: 'Keyboard', change: 'The page was used with the Tab key only' },
  { id: 'names', mode: 'access', name: 'Labels', change: 'Every control and image was read as a screen reader would read it' },
  { id: 'emptyform', mode: 'input', name: 'Empty form', change: 'Each form was submitted with nothing filled in' },
  { id: 'odd', mode: 'input', name: 'Unusual text', change: 'Forms were filled with emoji, Arabic, HTML, very long words and extreme dates and numbers' },
  { id: 'double', mode: 'input', name: 'Double submit', change: 'Each form was filled in normally and its button was clicked twice' },
  { id: 'colours', mode: 'design', name: 'Colours', change: 'Text, background and border colours were compared' },
  { id: 'spacing', mode: 'design', name: 'Spacing', change: 'Padding and gaps were compared' },
  { id: 'type', mode: 'design', name: 'Type', change: 'Fonts and text sizes were compared' },
];

/** States that work by making calls fail. */
export const FAILURES: Partial<Record<StateId, { status: number; text: string }>> = {
  error: { status: 500, text: 'Internal Server Error' },
  loggedout: { status: 401, text: 'Unauthorized' },
  forbidden: { status: 403, text: 'Forbidden' },
};

export const stateInfo = (id: StateId) => STATES.find((s) => s.id === id)!;

export const CONFIG_KEY = '__breakmyui';
/** Holds the token of a finished test whose database copies can be deleted. */
export const DROP_KEY = '__breakmyui_drop';

/** A response written by the developer, for one call on one page. */
export interface Scenario {
  id: string;
  name: string;
  path: string;
  call: string;
  status: number;
  /** In seconds. */
  delay: number;
  /** JSON text. */
  body: string;
}

/** Written to the tab's sessionStorage so the page script can read it before the app starts. */
export interface PageConfig {
  /** Starts with the time it was made. */
  token: string;
  state: StateId | 'baseline';
  /** Calls to change, as origin + pathname. */
  targets: string[];
  /** Response fields whose text is visible on the page. */
  longKeys: string[];
  /** Write calls the developer has allowed, as "POST origin/path". */
  allowWrites: string[];
  /** Loading indicators on the normal page, so permanent ones are ignored. */
  baseIndicators: number;
  design: DesignRules;
  scenario?: Scenario;
  /** The browser session exists only for this test, so there is nothing to protect or reset. */
  isolated?: boolean;
}

export interface Call {
  key: string;
  method: string;
  status: number;
  hasItems: boolean;
  /** Field names and types only, never values. */
  shape: unknown;
}

export interface Overflow {
  kind: 'overflow' | 'cut';
  element: string;
}

/** What happened when the page was set to right to left. */
export interface Flip {
  /** The page was right to left to begin with. */
  already: boolean;
  /** Parts that kept their left-to-right position inside their container. */
  stayed: string[];
  offscreen: string[];
}

/** For checks that inspect the page as it is. */
export interface Findings {
  found: Problem[];
  note: string;
  skip?: boolean;
}

/** What one form did when it was submitted. */
export interface FormResult {
  form: string;
  sent: boolean;
  /** Sent by loading a new page rather than by a script. */
  native: boolean;
  /** Calls made more than once. */
  repeated: string[];
  /** Something on the page changed to tell the user what happened. */
  explained: boolean;
}

export interface Snapshot {
  path: string;
  lines: string[];
  /** Lines that are the page's own text rather than API data. */
  uiLines: string[];
  flip: Flip | null;
  /** Forms that can be tested. */
  forms: number;
  formResults: FormResult[];
  typedHtmlRan: boolean;
  findings: Findings | null;
  indicators: number;
  alertVisible: boolean;
  scrollsSideways: boolean;
  /** The element that sticks out furthest, when the page scrolls sideways. */
  widest: string;
  /** Milliseconds since a target call was last changed. */
  sinceHit: number;
  overflow: Overflow[];
  errors: string[];
  calls: Call[];
  longKeys: string[];
  blocked: string[];
  /** Number of target calls that were changed. */
  hits: number;
}

export interface Problem {
  /** "check" means the rules could not be sure. */
  severity: 'problem' | 'check';
  title: string;
  detail: string;
  expected: string;
}

export interface StateResult {
  /** Unique within a run. */
  id: string;
  state: StateId;
  /** Set for scenarios, which have names of their own. */
  name?: string;
  scenario?: Scenario;
  /** The calls that were changed. */
  targets: string[];
  status: 'passed' | 'problem' | 'check' | 'skipped';
  problems: Problem[];
  errors: string[];
  note: string;
  screenshot?: string;
}

export interface Run {
  status: 'running' | 'done' | 'stopped' | 'failed' | 'nocalls';
  origin: string;
  path: string;
  /** The full address. */
  url: string;
  step: number;
  total: number;
  current: string;
  message: string;
  baselineShot?: string;
  screenshotsMissing: boolean;
  calls: Call[];
  targets: string[];
  longKeys: string[];
  baseIndicators: number;
  results: StateResult[];
  blocked: string[];
}

export type Message =
  | { type: 'run'; tabId: number; modes: ModeId[]; targets?: string[] }
  | { type: 'stop'; tabId: number }
  | { type: 'apply'; tabId: number; state: StateId; targets: string[]; longKeys: string[]; baseIndicators: number; scenario?: Scenario }
  | { type: 'reset'; tabId: number }
  | { type: 'register'; pattern: string };

/** The app's own browser storage, kept so that fake data never outlives a test. */
export interface SavedStorage {
  origin: string;
  /** The page being tested, because a test may redirect away from it. */
  url: string;
  local: Record<string, string>;
  session: Record<string, string>;
}

/** The part of an address that says which page it is. Some apps keep that after a #. */
export const routeOf = (url: { pathname: string; hash: string }) => url.pathname + (/^#!?\//.test(url.hash) ? url.hash.split('?')[0] : '');

export const runKey = (tabId: number) => `run:${tabId}`;
export const savedKey = (tabId: number) => `saved:${tabId}`;
export const scenariosKey = (origin: string) => `scenarios:${origin}`;
export const designKey = (origin: string) => `design:${origin}`;
export const allowKey = (origin: string) => `allow:${origin}`;
