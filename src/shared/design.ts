export type Rgb = [number, number, number];

/** Approved values, as typed by the developer. Empty means "work it out". */
export interface DesignRules {
  colours: string;
  spacing: string;
  fonts: string;
  sizes: string;
}
export const NO_RULES: DesignRules = { colours: '', spacing: '', fonts: '', sizes: '' };

/** Splits on commas and new lines, but not inside brackets, so rgb(1, 2, 3) stays whole. */
export const splitList = (text: string) => text.split(/[,\n](?![^(]*\))/).map((x) => x.trim()).filter(Boolean);
export const pixelList = (text: string) => splitList(text).map((x) => (/rem$/.test(x) ? parseFloat(x) * 16 : parseFloat(x))).filter((n) => Number.isFinite(n));

export const hex = (c: Rgb) => '#' + c.map((n) => n.toString(16).padStart(2, '0')).join('');

function oklab([r, g, b]: Rgb): Rgb {
  const [R, G, B] = [r, g, b].map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }) as Rgb;
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** How different two colours look. About 0.02 is the smallest difference most people notice. */
export function distance(a: Rgb, b: Rgb): number {
  const [x, y] = [oklab(a), oklab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** Below what people can see, and still clear of pale tints that are set apart on purpose. */
const SAME_LOOK = 0.01;

export interface Used<T> {
  value: T;
  uses: number;
}

/** Colours that look the same as a more common one. */
export function lookalikes(colours: Used<Rgb>[]): { value: Rgb; like: Rgb }[] {
  const kept: Rgb[] = [];
  const found: { value: Rgb; like: Rgb }[] = [];
  for (const { value } of [...colours].sort((a, b) => b.uses - a.uses)) {
    const like = kept.find((k) => distance(k, value) < SAME_LOOK);
    if (like) found.push({ value, like });
    else kept.push(value);
  }
  return found;
}

/** Colours outside an approved list, each with its closest approved one. */
export function unapproved(colours: Used<Rgb>[], approved: Rgb[]): { value: Rgb; like: Rgb }[] {
  return colours.filter(({ value }) => !approved.some((a) => distance(a, value) < 0.002))
    .map(({ value }) => ({ value, like: approved.reduce((best, a) => (distance(a, value) < distance(best, value) ? a : best)) }));
}

/** Spacing that breaks a scale the rest of the page follows. Null means there is no clear scale. */
export function offScale(values: Used<number>[]): number[] | null {
  const total = values.reduce((n, v) => n + v.uses, 0);
  const odd = values.filter((v) => v.value % 2 !== 0 && v.value !== 1);
  if (!total || odd.reduce((n, v) => n + v.uses, 0) > total * 0.25) return null;
  return odd.map((v) => v.value);
}

/** Font sizes less than a pixel apart, which nobody chooses on purpose. */
export function nearSizes(sizes: Used<number>[]): { value: number; like: number }[] {
  const kept: number[] = [];
  const found: { value: number; like: number }[] = [];
  for (const { value } of [...sizes].sort((a, b) => b.uses - a.uses)) {
    const like = kept.find((k) => Math.abs(k - value) < 1);
    if (like !== undefined) found.push({ value, like });
    else kept.push(value);
  }
  return found;
}
