import type { Flip, Overflow } from '../shared/types.ts';

/** Invisible, and marks text that has already been lengthened. */
const MARK = '\u2063';
const MAX_NODES = 3000;
const SKIP = 'script, style, noscript, code, pre, textarea, svg, [contenteditable="true"], [translate="no"], .notranslate';
const ACCENTS: Record<string, string> = { a: 'ä', e: 'é', i: 'ï', o: 'ö', u: 'ü', A: 'Ä', E: 'É', I: 'Ï', O: 'Ö', U: 'Ü' };

/** Short labels grow the most in real translations. */
export function translate(text: string): string {
  const plain = text.trim();
  const growth = plain.length <= 10 ? 0.8 : plain.length <= 20 ? 0.6 : plain.length <= 50 ? 0.4 : 0.3;
  const extra = Math.ceil(plain.length * growth);
  // One word becomes one longer word, as in German; a phrase gains words and can wrap.
  const filler = /\s/.test(plain) ? ' ünd nöch mehr' : 'ungenschaften';
  const pad = filler.repeat(Math.ceil(extra / filler.length)).slice(0, extra).trimEnd();
  return text.replace(plain, () => plain.replace(/[aeiouAEIOU]/g, (c) => ACCENTS[c]!) + pad + MARK);
}

type Visible = (el: Element) => boolean;

/** Visible text that belongs to the page itself, not to API data. */
export function pageText(isData: (text: string) => boolean, visible: Visible, ignored: (el: Element) => boolean): Text[] {
  const found: Text[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (found.length < MAX_NODES && walker.nextNode()) {
    const node = walker.currentNode as Text;
    const text = node.data.trim();
    const parent = node.parentElement;
    if (!parent || !/\p{L}{2}/u.test(text) || parent.closest(SKIP) || ignored(parent) || !visible(parent) || isData(text)) continue;
    found.push(node);
  }
  return found;
}

export function lengthenPage(nodes: Text[]) {
  for (const node of nodes) if (!node.data.includes(MARK)) node.data = translate(node.data);
}

const rectOf = (node: Text) => {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
};

/** Finds containers that this text spills out of, or is clipped by. */
export function findOverflow(nodes: Text[], visible: Visible, vertical = false): Map<Element, Overflow['kind']> {
  const found = new Map<Element, Overflow['kind']>();
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!node.isConnected || !parent || !visible(parent)) continue;
    let { left, right, bottom } = rectOf(node);
    let ellipsis = false;
    for (let el: Element | null = parent; el && el !== document.documentElement; el = el.parentElement) {
      const style = getComputedStyle(el);
      const inline = style.display === 'inline' || style.display === 'contents';
      const box = el.getBoundingClientRect();
      // Text kept only for screen readers is squeezed into a tiny box on purpose.
      if (!inline && (box.width <= 2 || box.height <= 2)) break;
      if (style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none') ellipsis = true;
      if (!inline && (right > box.right + 2 || left < box.left - 2)) {
        if (style.overflowX === 'auto' || style.overflowX === 'scroll') break;
        const clipped = style.overflowX === 'hidden' || style.overflowX === 'clip';
        if (!(clipped && ellipsis)) found.set(el, clipped ? 'cut' : 'overflow');
        break;
      }
      if (vertical && !inline && !ellipsis && bottom > box.bottom + 2) {
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') break;
        const clipped = style.overflowY === 'hidden' || style.overflowY === 'clip';
        if (clipped || el.matches('button, a, [role="button"], [role="tab"]')) {
          found.set(el, clipped ? 'cut' : 'overflow');
          break;
        }
      }
      if (style.position === 'absolute' || style.position === 'fixed') break;
      if (!inline) {
        left = Math.min(left, box.left);
        right = Math.max(right, box.right);
      }
    }
  }
  return found;
}

const FLIP_SLACK = 16;
const displayOf = (el: Element) => getComputedStyle(el).display;
const inLine = (node: Node | null): node is ChildNode => node instanceof Text || node instanceof Comment || (node instanceof Element && displayOf(node).startsWith('inline'));

/** Text kept only for screen readers is squeezed into a tiny box on purpose. */
function forScreenReaders(node: Text) {
  for (let el = node.parentElement; el && el !== document.body; el = el.parentElement) {
    if (displayOf(el) === 'inline') continue;
    const { width, height } = el.getBoundingClientRect();
    if (width <= 2 || height <= 2) return true;
  }
  return false;
}

/**
 * Each box on the way from <body> to the text, with the box around it.
 * English words in one line keep their order even on a right-to-left page,
 * so everything in a line is compared as one piece.
 */
function pairsToCompare(nodes: Text[]) {
  const pairs = new Map<Element | Range, { outer: Element; part: Element | Range; owner: Element }>();
  const lines = new Map<Node, Range>();
  const lineOf = (node: ChildNode) => {
    let [first, last] = [node, node];
    while (inLine(first.previousSibling)) first = first.previousSibling;
    while (inLine(last.nextSibling)) last = last.nextSibling;
    let line = lines.get(first);
    if (!line) {
      line = document.createRange();
      line.setStartBefore(first);
      line.setEndAfter(last);
      lines.set(first, line);
    }
    return line;
  };
  for (const node of nodes) {
    for (let at: Text | Element = node; at !== document.body; at = at.parentElement!) {
      const parent: Element = at.parentElement!;
      const together = inLine(at);
      if (together ? displayOf(parent) === 'inline' : !(at as Element).getBoundingClientRect().width) continue;
      let outer = parent;
      while (outer !== document.body && (displayOf(outer) === 'inline' || !outer.getBoundingClientRect().width)) outer = outer.parentElement!;
      const part = together ? lineOf(at) : (at as Element);
      if (!pairs.has(part)) pairs.set(part, { outer, part, owner: together ? parent : (at as Element) });
    }
  }
  return [...pairs.values()];
}

/** Sets the page to right to left and compares where text ends up with a mirror image. */
export async function flipPage(nodes: Text[], describe: (el: Element) => string, wait: (ms: number) => Promise<void>): Promise<Flip | null> {
  const flip: Flip = { already: false, stayed: [], offscreen: [] };
  if (getComputedStyle(document.documentElement).direction === 'rtl' || getComputedStyle(document.body).direction === 'rtl') return { ...flip, already: true };
  const width = document.documentElement.clientWidth;
  const onScreen = (r: DOMRect) => r.width > 0 && r.right > 0 && r.left < width;
  const before = nodes.map((node) => ({ node, rect: rectOf(node) })).filter(({ node, rect }) => onScreen(rect) && !node.parentElement!.closest('[dir="ltr"]') && !forScreenReaders(node));
  if (!before.length) return null;
  const boxOf = (part: Element | Range) => part.getBoundingClientRect();
  const pairs = pairsToCompare(before.map(({ node }) => node));
  const was = new Map<Element | Range, DOMRect>();
  for (const part of new Set(pairs.flatMap((p) => [p.outer, p.part]))) was.set(part, boxOf(part));

  document.documentElement.dir = 'rtl';
  await wait(500);

  const offscreen = new Set<string>();
  for (const { node } of before) {
    const now = rectOf(node);
    if (node.isConnected && now.width > 0 && !onScreen(now)) offscreen.add(describe(node.parentElement!));
  }
  // Compare each part with its container, so one fixed sidebar does not blame everything beside it.
  const near = (a: number, b: number) => Math.abs(a - b) <= FLIP_SLACK;
  const stayed = new Set<Element>();
  for (const { outer, part, owner } of pairs) {
    if (!owner.isConnected) continue;
    const [o, p] = [was.get(outer)!, was.get(part)!];
    const [o2, p2] = [boxOf(outer), boxOf(part)];
    if (!p2.width) continue;
    if (!near(p.left - o.left, o2.right - p2.right) && !near(o.right - p.right, p2.left - o2.left)) stayed.add(owner);
  }
  return { already: false, stayed: [...new Set([...stayed].map(describe))], offscreen: [...offscreen].slice(0, 3) };
}

/** Makes the browser ask for a language the page is not already in. */
export function askForOtherLanguage() {
  const next = /^de/i.test(navigator.language) ? 'fr' : 'de';
  Object.defineProperty(navigator, 'language', { configurable: true, get: () => next });
  Object.defineProperty(navigator, 'languages', { configurable: true, get: () => Object.freeze([next]) });
  // i18next, the most common library, remembers the last language. Restored after the test.
  for (const store of [localStorage, sessionStorage]) if (store.getItem('i18nextLng')) store.setItem('i18nextLng', next);
}
