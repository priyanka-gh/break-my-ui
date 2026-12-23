import { hex, lookalikes, nearSizes, offScale, pixelList, splitList, unapproved, type DesignRules, type Rgb } from '../shared/design.ts';
import type { Findings, Problem } from '../shared/types.ts';
import { drawMarks, type Mark } from './marks.ts';

const MAX_ELEMENTS = 3000;

interface Tools {
  visible: (el: Element) => boolean;
  ignored: (el: Element) => boolean;
}

const canvas = () => {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  return c.getContext('2d', { willReadFrequently: true })!;
};
/** Any CSS colour as red, green and blue. Null if it is see-through or not a colour. */
function reader() {
  const ctx = canvas();
  const known = new Map<string, Rgb | null>();
  return (css: string): Rgb | null => {
    if (!known.has(css)) {
      ctx.clearRect(0, 0, 1, 1);
      if (CSS.supports('color', css)) {
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
      }
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      known.set(css, a! >= 253 ? [r!, g!, b!] : null);
    }
    return known.get(css)!;
  };
}

/** Groups elements by a value, so that a finding can point at them. */
class Tally<T> {
  readonly items = new Map<string, { value: T; uses: number; els: Element[] }>();
  add(value: T, el: Element) {
    const key = String(value);
    const item = this.items.get(key) ?? { value, uses: 0, els: [] };
    item.uses++;
    if (item.els.length < 20) item.els.push(el);
    this.items.set(key, item);
  }
  get used() { return [...this.items.values()]; }
  marks(value: T, label: string): Mark[] { return (this.items.get(String(value))?.els ?? []).map((el) => ({ el, label })); }
}

const parts = ({ visible, ignored }: Tools) =>
  [...document.body.querySelectorAll('*')].filter((el) => !(el instanceof SVGElement) && !ignored(el) && visible(el)).slice(0, MAX_ELEMENTS);
const hasText = (el: Element) => [...el.childNodes].some((n) => n instanceof Text && n.data.trim());
const some = (items: string[]) => items.slice(0, 4).join(', ') + (items.length > 4 ? ` and ${items.length - 4} more` : '');
const px = (n: number) => `${Math.round(n * 100) / 100}px`;
const check = (title: string, detail: string, expected: string): Problem => ({ severity: 'check', title, detail, expected });

export function checkColours(tools: Tools, rules: DesignRules): Findings {
  const read = reader();
  const tally = new Tally<Rgb>();
  const add = (css: string, el: Element) => { const c = read(css); if (c) tally.add(c, el); };
  for (const el of [document.body, ...parts(tools)]) {
    const s = getComputedStyle(el);
    if (hasText(el)) add(s.color, el);
    add(s.backgroundColor, el);
    for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
      // Browsers draw their own borders on plain buttons and fields.
      if (parseFloat(s[`border${side}Width`]) > 0 && !/none|hidden|outset|inset/.test(s[`border${side}Style`])) { add(s[`border${side}Color`], el); break; }
    }
  }
  const approved = splitList(rules.colours).map(read).filter((c): c is Rgb => !!c);
  const off = approved.length ? unapproved(tally.used, approved) : lookalikes(tally.used);
  drawMarks(off.flatMap((o) => tally.marks(o.value, hex(o.value))));
  const pairs = some(off.map((o) => `${hex(o.value)} (${approved.length ? 'closest' : 'like'} ${hex(o.like)})`));
  const found = !off.length ? [] : [approved.length
    ? check('Colours outside your design system', `${off.length} of ${tally.used.length} colours are not on your list: ${pairs}.`, 'Use an approved colour, or add this one to the list.')
    : check('Nearly identical colours', `These look the same as another colour on the page: ${pairs}.`, 'Use one shared colour variable.')];
  return { found, note: approved.length ? 'Every colour is on your list.' : `No accidental duplicates among ${tally.used.length} colours.` };
}

export function checkSpacing(tools: Tools, rules: DesignRules): Findings {
  const tally = new Tally<number>();
  for (const el of parts(tools)) {
    const s = getComputedStyle(el);
    // Unstyled controls carry the browser's own padding.
    if (el.matches('button, input, select, textarea, option') && s.appearance !== 'none' && parseFloat(s.paddingTop) <= 2) continue;
    for (const v of new Set([s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft, s.rowGap, s.columnGap].map(parseFloat))) if (v > 0) tally.add(v, el);
  }
  if (!tally.used.length) return { found: [], skip: true, note: 'The page uses no padding or gaps.' };
  const approved = pixelList(rules.spacing);
  const off = approved.length ? tally.used.map((u) => u.value).filter((v) => !approved.some((a) => Math.abs(a - v) < 0.1)) : offScale(tally.used);
  if (!off) return { found: [], skip: true, note: 'This page has no clear spacing scale. Add your approved spacing to check it.' };
  drawMarks(off.flatMap((v) => tally.marks(v, px(v))));
  const values = some(off.sort((a, b) => a - b).map((v) => `${px(v)} (used ${tally.items.get(String(v))!.uses}×)`));
  return {
    found: off.length ? [check('Spacing off the scale', `${approved.length ? 'Not on your list' : 'Most spacing is even, except'}: ${values}.`, 'Use a value from your spacing scale.')] : [],
    note: 'Padding and gaps follow one scale.',
  };
}

export function checkType(tools: Tools, rules: DesignRules): Findings {
  const families = new Tally<string>();
  const sizes = new Tally<number>();
  for (const el of parts(tools)) {
    if (!hasText(el) || el.closest('code, pre, kbd, samp')) continue;
    const s = getComputedStyle(el);
    families.add(s.fontFamily.split(',')[0]!.replace(/["']/g, '').trim(), el);
    sizes.add(parseFloat(s.fontSize), el);
  }
  if (!sizes.used.length) return { found: [], skip: true, note: 'The page has no text.' };
  const found: Problem[] = [];
  const marks: Mark[] = [];

  const fonts = splitList(rules.fonts).map((f) => f.replace(/["']/g, '').toLowerCase());
  const byUse = families.used.sort((a, b) => b.uses - a.uses).map((f) => f.value);
  const strange = fonts.length ? byUse.filter((f) => !fonts.includes(f.toLowerCase())) : byUse.length > 3 ? byUse.slice(3) : [];
  if (strange.length) {
    found.push(fonts.length
      ? check('Fonts outside your design system', `Not on your list: ${some(strange)}.`, 'Use an approved font.')
      : check('Many fonts', `The page uses ${byUse.length} fonts: ${some(byUse)}.`, 'Most designs need one or two.'));
    marks.push(...strange.flatMap((f) => families.marks(f, f)));
  }
  const approved = pixelList(rules.sizes);
  const near = approved.length
    ? sizes.used.map((u) => u.value).filter((v) => !approved.some((a) => Math.abs(a - v) < 0.1)).map((value) => ({ value, like: null }))
    : nearSizes(sizes.used);
  if (near.length) {
    found.push(approved.length
      ? check('Text sizes outside your design system', `Not on your list: ${some(near.map((n) => px(n.value)))}.`, 'Use an approved text size.')
      : check('Nearly identical text sizes', `${some(near.map((n) => `${px(n.value)} (close to ${px(n.like!)})`))}.`, 'Use one size for both.'));
    marks.push(...near.flatMap((n) => sizes.marks(n.value, px(n.value))));
  }
  drawMarks(marks);
  return { found, note: `${byUse.length === 1 ? 'One font' : `${byUse.length} fonts`} and ${sizes.used.length} text ${sizes.used.length === 1 ? 'size' : 'sizes'}, with no near duplicates.` };
}

/** Colours the page defines as CSS variables, for filling in the approved list. */
export function colourVariables(): string[] {
  const names = new Set<string>();
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && /(^|[\s,]):root|(^|[\s,])html|:host/.test(rule.selectorText)) for (const p of rule.style) if (p.startsWith('--')) names.add(p);
      if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    try {
      visit(sheet.cssRules);
    } catch {
      // From another site, so its rules cannot be read.
    }
  }
  const read = reader();
  const style = getComputedStyle(document.documentElement);
  const found = new Set<string>();
  for (const name of names) {
    const value = style.getPropertyValue(name).trim();
    // Some libraries store only the numbers, as in "222 47% 11%".
    const colour = read(value) ?? (/^[\d.]+(deg)? [\d.]+% [\d.]+%$/.test(value) ? read(`hsl(${value})`) : null);
    if (colour) found.add(hex(colour));
  }
  return [...found];
}
