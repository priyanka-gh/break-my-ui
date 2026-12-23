import { LONG_WORD } from '../shared/mutate.ts';
import type { FormResult, StateId } from '../shared/types.ts';

const MAX_FORMS = 3;
const SUBMIT = 'button[type="submit"], button:not([type]), input[type="submit"], input[type="image"]';
/** Harmless, and easy to find if the page turns typed text into HTML. */
const TYPED_HTML = '<b data-breakmyui>bold</b>';
const ODD_TEXT = `👩‍👩‍👧‍👦 مرحبا O'Brien "quoted" ${TYPED_HTML} ${LONG_WORD}${LONG_WORD}${LONG_WORD}`;

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Visible = (el: Element) => boolean;

const fieldsOf = (form: HTMLFormElement, visible: Visible) =>
  ([...form.elements] as Field[]).filter((f) => f.matches('input, textarea, select') && !f.disabled && !(f as HTMLInputElement).readOnly
    && !/^(hidden|submit|button|reset|image|file)$/.test(f.type) && visible(f));
const submitOf = (form: HTMLFormElement, visible: Visible) =>
  ([...form.elements] as HTMLElement[]).find((el) => el.matches(SUBMIT) && visible(el)) ?? null;

export function findForms(visible: Visible, ignored: (el: Element) => boolean): HTMLFormElement[] {
  return [...document.forms].filter((f) => !ignored(f) && fieldsOf(f, visible).length > 0 && submitOf(f, visible)).slice(0, MAX_FORMS);
}

/** Sets a value the way typing does, so that React and similar libraries notice. */
function type(field: Field, value: string) {
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const max = (field as HTMLInputElement).maxLength;
  const typed = max > 0 ? value.slice(0, max) : value;
  field.focus();
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, typed);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  field.blur();
}

function normalValue(field: HTMLInputElement | HTMLTextAreaElement): string {
  const min = (field as HTMLInputElement).min;
  switch (field.type) {
    case 'email': return 'test@example.com';
    case 'tel': return '5550100123';
    case 'url': return 'https://example.com';
    case 'password': return 'Test-password-123';
    case 'number': case 'range': return min || '1';
    case 'date': return min || '2026-01-15';
    case 'datetime-local': return min || '2026-01-15T10:00';
    case 'month': return min || '2026-01';
    case 'week': return min || '2026-W03';
    case 'time': return min || '10:00';
    case 'color': return '#336699';
    default: return 'Test entry'.padEnd(Math.max(0, field.minLength), ' text');
  }
}

function oddValue(field: HTMLInputElement | HTMLTextAreaElement): string {
  switch (field.type) {
    case 'number': return '-999999999';
    case 'date': return '9999-12-31';
    case 'datetime-local': return '9999-12-31T23:59';
    case 'text': case 'search': case 'textarea': return ODD_TEXT;
    default: return normalValue(field);
  }
}

function fill(form: HTMLFormElement, state: StateId, visible: Visible) {
  const radios = new Set<string>();
  for (const field of fieldsOf(form, visible)) {
    if (field instanceof HTMLSelectElement) {
      const option = [...field.options].find((o) => o.value && !o.disabled);
      if (state !== 'emptyform' && option) type(field, option.value);
    } else if (field.type === 'checkbox' || field.type === 'radio') {
      const box = field as HTMLInputElement;
      if (state === 'emptyform') {
        if (box.type === 'checkbox' && box.checked) box.click();
      } else if (!box.checked && (box.type === 'checkbox' || !radios.has(box.name))) box.click();
      radios.add(box.name);
    } else if (state === 'emptyform') {
      if (field.value && !/^(range|color)$/.test(field.type)) type(field, '');
    } else type(field, state === 'odd' ? oddValue(field) : normalValue(field));
  }
}

interface Tools {
  visible: Visible;
  ignored: (el: Element) => boolean;
  describe: (el: Element) => string;
  lines: () => string[];
  wait: (ms: number) => Promise<void>;
  /** Everything the page has tried to send so far. */
  sent: { key: string; native: boolean }[];
  /** Messages shown with alert(). */
  alerts: string[];
}

export async function useForms(state: StateId, tools: Tools): Promise<FormResult[]> {
  const { visible, wait, sent } = tools;
  const results: FormResult[] = [];
  for (const form of findForms(visible, tools.ignored)) {
    if (!form.isConnected) continue;
    fill(form, state, visible);
    await wait(200);
    const button = submitOf(form, visible);
    if (!button) continue;
    const from = sent.length;
    const alertsBefore = tools.alerts.length;
    const known = new Set(tools.lines());
    const marked = form.querySelectorAll('[aria-invalid="true"]').length;
    const browserStops = !form.noValidate && !form.checkValidity();
    button.click();
    if (state === 'double') {
      // About as fast as a person double-clicks, which gives the app time to react.
      await wait(100);
      if (button.isConnected) button.click();
    }
    await wait(900);
    const mine = sent.slice(from);
    const counts = new Map<string, number>();
    for (const s of mine) if (!s.native) counts.set(s.key, (counts.get(s.key) ?? 0) + 1);
    results.push({
      form: tools.describe(form),
      sent: mine.length > 0,
      native: mine.length > 0 && mine.every((s) => s.native),
      repeated: [...counts].filter(([, n]) => n > 1).map(([key]) => key),
      explained: browserStops || tools.alerts.length > alertsBefore || tools.lines().some((l) => !known.has(l)) || form.querySelectorAll('[aria-invalid="true"]').length > marked,
    });
  }
  return results;
}

export const typedHtmlRan = () => !!document.querySelector('b[data-breakmyui]');
