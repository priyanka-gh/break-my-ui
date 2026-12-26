import assert from 'node:assert/strict';
import test from 'node:test';
import { distance, lookalikes, nearSizes, offScale, pixelList, splitList } from '../src/shared/design.ts';
import { checkDraft, readIdeas } from '../src/shared/scenarios.ts';
import { evaluate, isLoadingLine, skipReason } from '../src/shared/evaluate.ts';
import { emptyLists, lengthen, longVersion, shapeOf, visibleTextKeys } from '../src/shared/mutate.ts';
import { translate } from '../src/page/language.ts';
import { fixPrompt } from '../src/shared/prompt.ts';
import type { Run, Snapshot } from '../src/shared/types.ts';

const key = 'http://localhost/api/orders';
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  path: '/orders', lines: ['Orders', '5 orders', 'Asha Rao'], uiLines: ['Orders', 'Add order', 'Sign out'], flip: null, forms: 0, formResults: [], typedHtmlRan: false, findings: null, widest: '', sinceHit: 0, indicators: 0, alertVisible: false, scrollsSideways: false,
  overflow: [], errors: [], calls: [{ key, method: 'GET', status: 200, hasItems: true, shape: {} }], longKeys: ['customer'], blocked: [], hits: 1, ...over,
});

test('emptyLists clears nested lists and the counts beside them', () => {
  assert.deepEqual(emptyLists({ data: { orders: [1, 2], total: 2, page: 1 } }), { data: { orders: [], total: 0, page: 1 } });
  assert.deepEqual(emptyLists([1]), []);
});

test('long text changes only the chosen fields', () => {
  const out = lengthen([{ customer: 'Asha', status: 'New' }], new Set(['customer'])) as any;
  assert.ok(out[0].customer.length >= 80);
  assert.equal(out[0].status, 'New');
  assert.ok(longVersion('A').startsWith('A '));
});

test('visibleTextKeys skips logic fields and text not on the page', () => {
  const body = [{ customer: 'Asha Rao', status: 'New', note: 'hidden', placedAt: '2026-12-01', url: '/x' }];
  assert.deepEqual(visibleTextKeys(body, 'asha rao New 2026-12-01 /x'), ['customer']);
});

test('error state: blank, silent, hidden, stuck and handled pages', () => {
  const run = (over: Partial<Snapshot>) => evaluate('error', snap(), snap(over));
  assert.equal(run({ lines: [] }).problems[0]!.title, 'Page goes blank');
  assert.equal(run({ lines: ['Orders'] }).problems[0]!.title, 'No error message');
  assert.equal(run({ lines: ['Orders', 'No orders yet'] }).status, 'check');
  assert.equal(run({ lines: ['Orders', 'Loading…'], indicators: 1 }).problems[0]!.title, 'Loading never stops');
  assert.equal(run({ lines: ['Orders', 'Something went wrong'] }).status, 'passed');
});

test('empty state: a changed number is not a message', () => {
  assert.equal(evaluate('empty', snap(), snap({ lines: ['Orders', '0 orders'] })).status, 'problem');
  assert.equal(evaluate('empty', snap(), snap({ lines: ['Orders', 'No orders yet'] })).status, 'passed');
});

test('slow state ignores loading indicators that are always there', () => {
  assert.equal(evaluate('slow', snap({ indicators: 1 }), snap({ indicators: 1, lines: ['Orders'] })).status, 'problem');
  assert.equal(evaluate('slow', snap(), snap({ indicators: 1 })).status, 'passed');
});

test('errors already on the normal page are not reported', () => {
  const handled = { lines: ['Orders', 'Request failed, try again'] };
  assert.equal(evaluate('error', snap({ errors: ['old'] }), snap({ ...handled, errors: ['old'] })).status, 'passed');
  assert.equal(evaluate('error', snap(), snap({ ...handled, errors: ['new'] })).problems[0]!.title, 'Uncaught error');
});

test('states that cannot apply are skipped', () => {
  const base = snap({ longKeys: [], calls: [{ key, method: 'GET', status: 200, hasItems: false, shape: {} }] });
  assert.ok(skipReason('empty', base, [key]));
  assert.ok(skipReason('long', base, [key]));
  assert.equal(skipReason('error', base, [key]), null);
});

test('the fix prompt carries field types, not values', () => {
  const shape = shapeOf({ orders: [{ customer: 'Asha Rao', total: 48 }] });
  const run = { path: '/orders', targets: [key], calls: [{ key, method: 'GET', status: 200, hasItems: true, shape }] } as unknown as Run;
  const prompt = fixPrompt(run, { id: 'x', targets: [key], ...evaluate('error', snap(), snap({ lines: [] })) });
  assert.match(prompt, /"customer": "string"/);
  assert.doesNotMatch(prompt, /Asha/);
});

test('only short status lines count as loading', () => {
  for (const line of ['Loading…', 'Loading orders...', 'Background Updating...', 'Please wait']) assert.ok(isLoadingLine(line), line);
  for (const line of ['You will see them in a loading state the first time you visit', 'Loading dock deliveries are scheduled for next Tuesday', 'Orders']) assert.ok(!isLoadingLine(line), line);
});

test('raw error output is a problem, even inside an alert', () => {
  const dump = '{"message":"Request failed with status code 500","name":"AxiosError","stack":"AxiosError: at settle"}';
  assert.equal(evaluate('error', snap(), snap({ lines: [dump], alertVisible: true })).problems[0]!.title, 'Raw error details shown');
});

test('a page that still looks normal is judged gently', () => {
  assert.equal(evaluate('slow', snap(), snap()).status, 'passed');
  assert.equal(evaluate('error', snap(), snap()).problems[0]!.title, 'Failure not mentioned');
});

test('logged out accepts a redirect; other states question it', () => {
  assert.equal(evaluate('loggedout', snap(), snap({ path: '/login', hits: 0 })).status, 'passed');
  assert.equal(evaluate('error', snap(), snap({ path: '/login', hits: 0 })).status, 'check');
});

test('access messages count only for the state they fit', () => {
  const page = { lines: ['Orders', 'Only admins may view this'] };
  assert.equal(evaluate('forbidden', snap(), snap(page)).status, 'passed');
  assert.equal(evaluate('error', snap(), snap(page)).status, 'check');
  assert.equal(evaluate('loggedout', snap(), snap({ lines: ['Orders', 'Your session has ended'] })).status, 'passed');
});

test('translated text grows and keeps its spacing', () => {
  assert.ok(translate('Save').length >= 7);
  assert.ok(!translate('Settings').includes(' '));
  assert.ok(translate(' Save changes ').startsWith(' S') && translate(' Save changes ').endsWith(' '));
});

test('untranslated text is found only when the page changed language', () => {
  assert.equal(evaluate('language', snap(), snap()).status, 'skipped');
  assert.equal(evaluate('language', snap(), snap({ uiLines: ['Bestellungen', 'Neu', 'Sign out'] })).status, 'check');
  assert.equal(evaluate('language', snap(), snap({ uiLines: ['Bestellungen', 'Neu', 'Abmelden'] })).status, 'passed');
});

test('form results are judged by what was sent and explained', () => {
  const form = { form: '<form>', sent: false, native: false, repeated: [], explained: false };
  const run = (state: 'emptyform' | 'double', over: object) => evaluate(state, snap(), snap({ formResults: [{ ...form, ...over }] }));
  assert.equal(run('emptyform', {}).status, 'problem');
  assert.equal(run('emptyform', { explained: true }).status, 'passed');
  assert.equal(run('emptyform', { sent: true }).status, 'check');
  assert.equal(run('double', { sent: true, repeated: ['POST http://localhost/api'] }).status, 'problem');
  assert.equal(run('double', { sent: true }).status, 'passed');
  assert.equal(run('double', {}).status, 'skipped');
});

test('design lists accept the ways people write them', () => {
  assert.deepEqual(splitList('#fff, rgb(1, 2, 3)\nred'), ['#fff', 'rgb(1, 2, 3)', 'red']);
  assert.deepEqual(pixelList('4px, 1.5rem, 8'), [4, 24, 8]);
});

test('only colours people cannot tell apart are duplicates', () => {
  assert.equal(lookalikes([{ value: [119, 119, 119], uses: 9 }, { value: [120, 120, 120], uses: 1 }]).length, 1);
  // A pale tint beside white is a normal design choice.
  assert.equal(lookalikes([{ value: [255, 255, 255], uses: 9 }, { value: [248, 250, 252], uses: 3 }]).length, 0);
  assert.equal(distance([10, 20, 30], [10, 20, 30]), 0);
});

test('spacing and sizes flag only strays', () => {
  assert.deepEqual(offScale([{ value: 16, uses: 9 }, { value: 13, uses: 1 }]), [13]);
  assert.equal(offScale([{ value: 15, uses: 5 }, { value: 13, uses: 5 }]), null);
  assert.deepEqual(nearSizes([{ value: 14, uses: 9 }, { value: 14.4, uses: 1 }, { value: 16, uses: 2 }]), [{ value: 14.4, like: 14 }]);
});

test('AI replies are read with or without text around them', () => {
  const item = { name: 'One', status: 200, delay: 0, body: { a: [1] } };
  assert.equal(readIdeas(JSON.stringify([item])).length, 1);
  assert.equal(readIdeas(`Sure [here]:\n\`\`\`json\n${JSON.stringify([item, { ...item, name: 'Two' }])}\n\`\`\`\nMore [notes].`).length, 2);
  // Unsupported ones are dropped, the rest are kept.
  assert.equal(readIdeas(JSON.stringify([item, { ...item, status: 999 }])).length, 1);
  assert.throws(() => readIdeas('I cannot help with that.'), /No scenarios/);
});

test('drafts are checked before they are saved', () => {
  const good = { name: 'A', status: 200, delay: 0, body: '{}' };
  assert.equal(checkDraft(good), '');
  assert.match(checkDraft({ ...good, body: '{' }), /not valid JSON/);
  assert.match(checkDraft({ ...good, delay: 60 }), /delay/);
  assert.match(checkDraft({ ...good, delay: NaN }), /delay/);
  assert.match(checkDraft({ ...good, name: ' ' }), /name/);
});

test('short messages and other loading words are understood', () => {
  assert.ok(isLoadingLine('Popular tags are downloading...'));
  assert.ok(!isLoadingLine('Downloading music is legal in some countries'));
});

test('knows other ways of asking someone to wait', () => {
  for (const line of ['Getting things ready…', 'Preparing your dashboard...', 'Just a moment', 'Hang on…']) assert.ok(isLoadingLine(line), line);
  for (const line of ['King…', 'Getting started', 'Running shoes', 'A moment in history is a very long title that goes on']) assert.ok(!isLoadingLine(line), line);
});

test('does not say a check went well when it found a problem', () => {
  const slow = evaluate('slow', snap({ indicators: 1 }), snap({ indicators: 1, lines: ['Orders'] }));
  assert.equal(slow.status, 'problem');
  assert.equal(slow.note, '');
  assert.equal(evaluate('slow', snap(), snap({ indicators: 1 })).note, 'A loading indicator appeared.');
});
