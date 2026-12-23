type Json = unknown;
const isObject = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

const COUNT_KEY = /^(total|count|size|length|total_?(count|items|results)|item_?count)$/i;

/** Empties every list, and zeroes counts that sit beside one. */
export function emptyLists(value: Json): Json {
  if (Array.isArray(value)) return [];
  if (!isObject(value)) return value;
  const hasList = Object.values(value).some(Array.isArray);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, hasList && typeof v === 'number' && COUNT_KEY.test(k) ? 0 : emptyLists(v)]),
  );
}

export function hasItems(value: Json): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return isObject(value) && Object.values(value).some(hasItems);
}

export const LONG_WORD = 'Wolfeschlegelsteinhausenbergerdorff';

export function longVersion(text: string): string {
  let out = `${text} ${LONG_WORD}`;
  while (out.length < 80) out += ` ${text}`;
  return out;
}

export function lengthen(value: Json, keys: Set<string>, key = ''): Json {
  if (typeof value === 'string') return keys.has(key) ? longVersion(value) : value;
  if (Array.isArray(value)) return value.map((v) => lengthen(v, keys, key));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, lengthen(v, keys, k)]));
}

// Changing these would break the app's logic rather than test its layout.
const LOGIC_KEY =
  /(^|_)(id|uuid|key|type|kind|status|state|role|currency|code|slug|url|uri|href|src|image|avatar|icon|colou?r|locale|lang|language|date|time|email|phone|token|sku)$|(Id|Key|Type|Status|State|Role|Code|Slug|Url|Uri|Image|Avatar|Icon|Color|Colour|Locale|Date|Time|At|Email|Phone|Token)$|_at$/;
const LOGIC_VALUE = /^(https?:|\/|data:|#)|^\d{4}-\d{2}-\d{2}|^[0-9a-f-]{16,}$/i;

/** Names of response fields whose text can be seen on the page. */
export function visibleTextKeys(value: Json, pageText: string): string[] {
  const text = pageText.toLowerCase();
  const found = new Set<string>();
  const walk = (v: Json, key: string): void => {
    if (typeof v === 'string') {
      const plain = v.trim();
      if (key && plain.length > 1 && /\p{L}/u.test(plain) && !LOGIC_KEY.test(key) && !LOGIC_VALUE.test(plain) && text.includes(plain.toLowerCase())) found.add(key);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (isObject(v)) Object.entries(v).forEach(([k, x]) => walk(x, k));
  };
  walk(value, '');
  return [...found];
}

/** Replaces every value with its type, so prompts never carry real data. */
export function shapeOf(value: Json, depth = 0): Json {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0], depth + 1)] : [];
  if (isObject(value)) {
    if (depth > 5) return 'object';
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([k, v]) => [k, shapeOf(v, depth + 1)]));
  }
  return typeof value;
}
