import type { Call, Scenario } from './types.ts';

/** Longer waits would outlast the time a page is given to settle. */
export const MAX_DELAY = 8;
export const STATUSES = [200, 400, 401, 403, 404, 409, 422, 429, 500, 503];

const path = (key: string) => new URL(key).pathname;

/** Carries field names and types only, so it is safe to paste into any assistant. */
export function ideasPrompt(call: Call, page: string): string {
  return [
    `I am testing how the web page ${page} copes with unusual responses from GET ${path(call.key)}.`,
    'A normal response has these fields and types:',
    '```json', JSON.stringify(call.shape, null, 2), '```',
    '',
    'Suggest 6 realistic responses that could break this page. Use the field names to work out what the data means. Think about missing or null fields, one item or very many, odd dates and numbers, statuses the page may not know, and values that contradict each other. Skip empty lists, plain 500 errors and very long text, which are already tested.',
    '',
    'Reply with only a JSON array. Each item must look like this:',
    '```json', '[{ "name": "Price is negative", "status": 200, "delay": 0, "body": { } }]', '```',
    `"name" is at most 40 characters. "status" is one of ${STATUSES.join(', ')}. "delay" is in seconds, 0 to ${MAX_DELAY}. "body" is the complete response, in valid JSON with made-up data and at most 30 list items.`,
  ].join('\n');
}

export type Draft = Pick<Scenario, 'name' | 'status' | 'delay' | 'body'>;

export function checkDraft(d: Draft): string {
  if (!d.name.trim()) return 'Give this scenario a name.';
  if (!STATUSES.includes(d.status)) return `Status ${d.status} is not supported.`;
  if (!(d.delay >= 0 && d.delay <= MAX_DELAY)) return `The delay must be 0 to ${MAX_DELAY} seconds.`;
  try {
    JSON.parse(d.body);
  } catch (error) {
    return `The response is not valid JSON. ${error instanceof Error ? error.message : ''}`.trim();
  }
  return '';
}

/** Reads an assistant's reply, which may have text or code fences around the JSON. */
export function readIdeas(reply: string): Draft[] {
  let list: unknown;
  // Text before the JSON may contain brackets too, so try each one.
  for (let from = reply.indexOf('['); from >= 0 && !Array.isArray(list); from = reply.indexOf('[', from + 1)) {
    for (let to = reply.lastIndexOf(']'); to > from; to = reply.lastIndexOf(']', to - 1)) {
      try {
        const value: unknown = JSON.parse(reply.slice(from, to + 1));
        if (Array.isArray(value) && value.some((x) => x && typeof x === 'object' && 'body' in x)) list = value;
        break;
      } catch {
        if (reply.length > 200_000 || to - from < 2) break;
      }
    }
  }
  if (!Array.isArray(list)) throw new Error('No scenarios were found. Paste the whole reply, including the square brackets.');
  const good = list.slice(0, 20).map((x) => ({
    name: String(x?.name ?? '').trim().slice(0, 60),
    status: Number(x?.status ?? 200),
    delay: Number(x?.delay ?? 0),
    body: JSON.stringify(x?.body ?? null, null, 2),
  })).filter((d) => !checkDraft(d));
  if (!good.length) throw new Error('None of the scenarios could be used. Ask for the format in the prompt again.');
  return good;
}
