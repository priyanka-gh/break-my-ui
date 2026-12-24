import type { Findings, Problem } from '../shared/types.ts';
import { drawMarks, type Mark } from './marks.ts';

const MAX_STOPS = 150;
const FOCUSABLE = 'a[href], area[href], button, input, select, textarea, summary, audio[controls], video[controls], [contenteditable=""], [contenteditable="true"], [tabindex]';
const TEXT_FIELD = 'textarea, [contenteditable], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="image"], [type="range"], [type="color"], [type="file"])';
const FOCUS_CLASS = 'breakmyui-focus';

/** How long scripts get to react to focus. */
const REACT_MS = 120;
const MAX_SLOW_LOOKS = 40;

interface Tools {
  visible: (el: Element) => boolean;
  ignored: (el: Element) => boolean;
  describe: (el: Element) => string;
}

const clickTargets = new WeakSet<EventTarget>();

/** Must run before the app, so that its click handlers can be seen. */
export function watchClicks() {
  const real = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type: string, ...rest: any[]) {
    if (type === 'click') clickTargets.add(this);
    return (real as any).call(this, type, ...rest);
  };
}

function handlesClick(el: Element) {
  if (clickTargets.has(el) || el.hasAttribute('onclick')) return true;
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  return !!key && typeof (el as any)[key]?.onClick === 'function';
}

const canFocus = (el: Element) => el.matches(FOCUSABLE) && !el.matches(':disabled') && !el.closest('[inert]') && (el as HTMLElement).tabIndex >= 0;

/** Elements in the order the Tab key reaches them. */
function tabStops({ visible, ignored }: Tools): HTMLElement[] {
  const radios = new Set<string>();
  const stops = [...document.body.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if (!canFocus(el) || ignored(el) || el.closest('[data-radix-focus-guard]')) return false;
    if (!visible(el) && !el.checkVisibility({ visibilityProperty: true })) return false;
    if (el instanceof HTMLInputElement && el.type === 'hidden') return false;
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
      // Tab reaches a group of radio buttons once; arrow keys do the rest.
      const group = `${el.form?.id ?? ''} ${el.name}`;
      if (radios.has(group)) return false;
      radios.add(group);
    }
    return true;
  });
  const first = stops.filter((el) => el.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex);
  return [...first, ...stops.filter((el) => el.tabIndex === 0)].slice(0, MAX_STOPS);
}

/**
 * Focus styles only apply while the window has the keyboard, which it may not
 * during a run. So copy every focus rule to a class that can be set by hand.
 */
function copyFocusRules(): boolean {
  let complete = true;
  const visit = (parent: CSSStyleSheet | CSSGroupingRule | CSSStyleRule) => {
    for (let i = parent.cssRules.length - 1; i >= 0; i--) {
      const rule = parent.cssRules[i]!;
      if (rule instanceof CSSStyleRule && /:focus/.test(rule.selectorText)) {
        const copy = rule.selectorText.replace(/:focus-within/g, `:is(.${FOCUS_CLASS}, :has(.${FOCUS_CLASS}))`).replace(/:focus(-visible)?(?![\w-])/g, `.${FOCUS_CLASS}`);
        try {
          parent.insertRule(rule.cssText.replace(rule.selectorText, () => copy), i + 1);
        } catch {
          complete = false;
        }
      }
      if ('cssRules' in rule) visit(rule as CSSGroupingRule);
    }
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    try {
      visit(sheet);
    } catch {
      complete = false; // From another site, so its rules cannot be read.
    }
  }
  const style = document.createElement('style');
  // The browser's own focus ring, weaker than anything the app says.
  style.textContent = `@layer breakmyui { .${FOCUS_CLASS} { outline: 2px solid Highlight; } } *, ::before, ::after { transition: none !important; animation: none !important; }`;
  document.head.prepend(style);
  return complete;
}

const LOOK = ['boxShadow', 'borderTopColor', 'borderBottomColor', 'borderTopWidth', 'borderBottomWidth', 'backgroundColor', 'backgroundImage', 'color', 'textDecorationLine', 'transform', 'opacity', 'filter', 'content', 'width', 'height'] as const;
const invisible = (colour: string) => colour === 'transparent' || /rgba\(.*, 0\)$/.test(colour) || /\/ 0\)$/.test(colour);

function lookOf(el: Element): string {
  const read = (pseudo?: string) => {
    const s = getComputedStyle(el, pseudo);
    const outline = s.outlineStyle === 'none' || parseFloat(s.outlineWidth) === 0 || invisible(s.outlineColor) ? '' : `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`;
    return [outline, ...LOOK.map((p) => {
      if (p !== 'boxShadow') return s[p];
      // Utility frameworks leave fully transparent shadows behind.
      const colours = s.boxShadow.match(/(rgba?|oklch|oklab|color|lab|lch|hsla?)\([^)]*\)/g) ?? [];
      return colours.every(invisible) ? '' : s.boxShadow;
    })].join('|');
  };
  return read() + read('::before') + read('::after');
}

function showsFocus(el: HTMLElement): boolean {
  // Custom checkboxes and cards often show focus on a neighbour or a wrapper.
  const watched = [el, el.parentElement, el.parentElement?.parentElement, el.nextElementSibling, el.firstElementChild].filter((x): x is Element => !!x);
  const before = watched.map(lookOf);
  el.classList.add(FOCUS_CLASS);
  const changed = watched.some((x, i) => lookOf(x) !== before[i]);
  el.classList.remove(FOCUS_CLASS);
  return changed;
}

/**
 * Some libraries draw focus with a script instead of CSS, a moment later. This
 * is slow, so elements of the same kind in the same kind of place share a result.
 */
async function drawnByScript(els: HTMLElement[], describe: Tools['describe']): Promise<Set<Element>> {
  const shown = new Set<Element>();
  const kinds = new Map<string, HTMLElement[]>();
  for (const el of els) {
    const kind = describe(el) + (el.parentElement ? describe(el.parentElement) : '');
    kinds.set(kind, [...(kinds.get(kind) ?? []), el]);
  }
  const wait = () => new Promise((r) => setTimeout(r, REACT_MS));
  const real = Element.prototype.matches;
  let current: Element | null = null;
  // Scripts ask this, and it is false while another window has the keyboard.
  Element.prototype.matches = function (this: Element, selector: string) {
    return this === current && /^:focus(-visible)?$/.test(selector.trim()) ? true : real.call(this, selector);
  } as typeof real;
  try {
    for (const group of [...kinds.values()].slice(0, MAX_SLOW_LOOKS)) {
      const el = group[0]!;
      if (!el.isConnected) continue;
      const state = () => el.className + el.innerHTML + el.style.cssText + lookOf(el);
      const before = state();
      current = el;
      el.focus({ preventScroll: true });
      if (!document.hasFocus()) for (const type of ['focus', 'focusin']) el.dispatchEvent(new FocusEvent(type, { bubbles: type === 'focusin' }));
      await wait();
      if (state() !== before) group.forEach((x) => shown.add(x));
      current = null;
      el.blur();
      if (!document.hasFocus()) for (const type of ['blur', 'focusout']) el.dispatchEvent(new FocusEvent(type, { bubbles: type === 'focusout' }));
    }
  } finally {
    Element.prototype.matches = real;
  }
  return shown;
}

const list = (els: Element[], describe: Tools['describe']) => {
  const names = [...new Set(els.map(describe))];
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
};
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function checkKeyboard(tools: Tools): Promise<Findings> {
  const { visible, ignored, describe } = tools;
  const found: Problem[] = [];
  const stops = tabStops(tools);
  const complete = copyFocusRules();

  const stuck: Element[] = [];
  const hidden: Element[] = [];
  let unseen: HTMLElement[] = [];
  for (const el of stops) {
    if (!el.isConnected) continue;
    if (el.closest('[aria-hidden="true"]')) hidden.push(el);
    el.focus({ preventScroll: true });
    if (document.activeElement === el) {
      const tab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true, composed: true });
      el.dispatchEvent(tab);
      if (tab.defaultPrevented && document.activeElement === el) stuck.push(el);
    }
    // Compare from an unfocused start, or a real focus style would look like no change.
    (document.activeElement as HTMLElement | null)?.blur?.();
    // The text cursor already shows which field is active.
    if (!el.matches(TEXT_FIELD) && !showsFocus(el)) unseen.push(el);
  }

  (document.activeElement as HTMLElement | null)?.blur?.();
  if (unseen.length) {
    const shown = await drawnByScript(unseen, describe);
    unseen = unseen.filter((el) => !shown.has(el));
  }

  const mouseOnly = [...document.body.querySelectorAll('*')].filter((el) =>
    !(el instanceof SVGElement) && handlesClick(el) && !el.matches(FOCUSABLE) && getComputedStyle(el).cursor === 'pointer' && visible(el) && !ignored(el)
    && !el.querySelector(FOCUSABLE) && !el.parentElement?.closest('a[href], button, label, summary, [tabindex]') && !el.matches('label'));
  const jumpy = stops.filter((el) => el.tabIndex > 0);

  if (stuck.length) found.push({ severity: 'problem', title: 'Keyboard gets stuck', detail: `Tab does not leave ${list(stuck, describe)}.`, expected: 'Let the Tab key move on, or offer another key and say so.' });
  if (mouseOnly.length) found.push({ severity: 'problem', title: 'Works only with a mouse', detail: `${count(mouseOnly.length, 'clickable part')} cannot be reached with the keyboard: ${list(mouseOnly, describe)}.`, expected: 'Use a button or a link.' });
  if (unseen.length) found.push({ severity: complete ? 'problem' : 'check', title: 'Focus cannot be seen', detail: `${count(unseen.length, 'control')} of ${stops.length} look the same when focused: ${list(unseen, describe)}.`, expected: 'Add a visible :focus-visible style.' });
  if (hidden.length) found.push({ severity: 'problem', title: 'Focus goes to hidden content', detail: `${list(hidden, describe)} can be focused, but is hidden from screen readers.`, expected: 'Use inert, or remove it from the Tab order.' });
  if (jumpy.length) found.push({ severity: 'check', title: 'Tab order is forced', detail: `${list(jumpy, describe)} uses a positive tabindex, so Tab jumps there first.`, expected: 'Put elements in the right order in the page and remove tabindex.' });

  const bad = new Set<Element>([...stuck, ...unseen, ...hidden]);
  const marks: Mark[] = stops.filter((el) => el.isConnected).map((el, i) => ({ el, label: String(i + 1), bad: bad.has(el) }));
  drawMarks([...marks, ...mouseOnly.map((el) => ({ el, label: 'mouse only', bad: true, apart: true }))], true);
  if (!stops.length && !mouseOnly.length) return { found, skip: true, note: 'The page has nothing to interact with.' };
  return { found, note: `All ${count(stops.length, 'stop')} could be reached and seen.` };
}

const textOf = (id: string) => document.getElementById(id)?.textContent?.trim() ?? '';

function nameOf(el: Element): string {
  const labelled = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(textOf).join(' ');
  if (labelled) return labelled;
  const direct = el.getAttribute('aria-label')?.trim() || el.getAttribute('title')?.trim();
  if (direct) return direct;
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
    const label = [...(el.labels ?? [])].map((l) => l.textContent?.trim() ?? '').join(' ').trim();
    if (label) return label;
    if (el instanceof HTMLInputElement) {
      if (/^(submit|reset)$/.test(el.type)) return el.value || el.type;
      if (el.type === 'button') return el.value;
      if (el.type === 'image') return el.alt;
    }
    return (el as HTMLInputElement).placeholder?.trim() ?? '';
  }
  // Text hidden from screen readers does not count as a name.
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll('[aria-hidden="true"], style, script').forEach((x) => x.remove());
  const inner = [...copy.querySelectorAll('img[alt], [aria-label], svg title')].map((x) => x.getAttribute('alt') || x.getAttribute('aria-label') || x.textContent).join(' ');
  return `${copy.textContent ?? ''} ${inner}`.trim();
}

export function checkNames({ visible, ignored, describe }: Tools): Findings {
  const all = (selector: string) => [...document.body.querySelectorAll(selector)].filter((el) => visible(el) && !ignored(el) && !el.closest('[aria-hidden="true"]'));
  const controls = all('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"]');
  const images = all('img, [role="img"]');
  const nameless = controls.filter((el) => !nameOf(el));
  const undescribed = images.filter((el) => !el.hasAttribute('alt') && !nameOf(el) && !/^(presentation|none)$/.test(el.getAttribute('role') ?? ''));
  const onlyHint = controls.filter((el) => el.matches('input, textarea') && !nameless.includes(el) && nameOf(el) === (el as HTMLInputElement).placeholder?.trim());

  const found: Problem[] = [];
  if (nameless.length) found.push({ severity: 'problem', title: 'Controls have no name', detail: `A screen reader cannot say what these do: ${list(nameless, describe)}.`, expected: 'Add visible text, a label or an aria-label.' });
  if (undescribed.length) found.push({ severity: 'problem', title: 'Images have no description', detail: `${count(undescribed.length, 'image')} without alt text: ${list(undescribed, describe)}.`, expected: 'Describe the image in alt, or use alt="" if it is only decoration.' });
  if (onlyHint.length) found.push({ severity: 'check', title: 'Placeholder used as a label', detail: `The only name of ${list(onlyHint, describe)} disappears when someone types.`, expected: 'Add a visible label.' });
  drawMarks([...nameless.map((el) => ({ el, label: 'no name', bad: true })), ...undescribed.map((el) => ({ el, label: 'no description', bad: true })), ...onlyHint.map((el) => ({ el, label: 'placeholder only' }))]);
  if (!controls.length && !images.length) return { found, skip: true, note: 'The page has no controls or images.' };
  return { found, note: 'Every control and image has a name.' };
}
