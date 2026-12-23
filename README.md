# BreakMyUI

A Chrome extension that shows how a page breaks when its data is empty, failing, slow or very long.

## Try it

```sh
npm install
npm run build
npm run demo
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `dist` folder.
3. Open http://localhost:4173/orders, a page with four planted bugs.
4. Click the BreakMyUI toolbar icon **on that page**. Chrome only allows screenshots after this click.
5. Click **Break this page**.

http://localhost:4173/fixed is the same page with the bugs fixed. It should report 0 problems.

## How it works

| Part | Job |
| --- | --- |
| `src/page/main.ts` | Runs before the app. Wraps `fetch` and `XMLHttpRequest`, changes GET responses, watches the page |
| `src/background.ts` | Loads the normal page, then each state in turn, and takes screenshots |
| `src/shared/evaluate.ts` | The rules that decide what counts as a problem |
| `src/shared/mutate.ts` | Makes the empty and long-text responses |
| `src/panel/` | The side panel |

Writes (POST, PUT, PATCH, DELETE) made with `fetch`, `XMLHttpRequest` or `sendBeacon` are blocked while test data is on. Ordinary HTML form submissions and WebSockets are not.

When a page makes several calls, Empty, Error and Slow are tested one call at a time (up to 5), so one failure cannot hide another.

The page's `localStorage` and `sessionStorage` are copied before a test and put back before every state and on Reset, so fake data does not stay in your app. The copy is held in memory only.

Reports are kept until the tab or browser closes. Nothing is sent anywhere.

## Limits

- Data fetched on the server, and GraphQL over POST, are not supported.
- Only calls made while the page loads are tested, not ones that follow a click.
- Fake data that an app saves in IndexedDB is not cleaned up.
- Requests made inside web workers or iframes are not seen.
- "Check this" means the rules were unsure. Expect some false alarms on real apps.

## Tests

`npm test` runs the type check, unit tests and browser tests. The first time, run `npx playwright install chromium`.
