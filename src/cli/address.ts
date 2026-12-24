import { Stop } from './browser.ts';

export function address(text: string | undefined) {
  text = text?.trim();
  if (!text) throw new Stop('Which page? For example: localhost:3000/orders');
  const local = /^(localhost|127\.|\[::1\]|[^/]*:\d+)/.test(text);
  const full = /^https?:\/\//i.test(text) ? text : `${local ? 'http' : 'https'}://${text}`;
  if ((/^\w+:\/\//.test(text) && !/^https?:/i.test(text)) || !URL.canParse(full)) throw new Stop(`This is not a web address: ${text}`);
  return new URL(full).href;
}
