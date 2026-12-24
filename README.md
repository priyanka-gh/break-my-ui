# BreakMyUI

A Chrome extension that shows how a page breaks when its data is empty, failing, slow or very long, when the user is logged out or lacks permission, when its language changes, or when its forms are used in unexpected ways.

## Try it

```sh
npm install
npm run build
npm run demo
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `dist` folder.
3. Open http://localhost:4173/orders, a page with planted bugs.
4. Click the BreakMyUI toolbar icon **on that page**. Chrome only allows screenshots after this click.
5. Click **Break this page**.

http://localhost:4173/fixed is the same page with the bugs fixed. It should report 0 problems.

## What it checks

| Mode | Checks |
| --- | --- |
| Data | Empty, Error, Slow, Long text, Logged out, No permission |
| Language | Longer translation, Right to left, Other language |
| Access | Keyboard, Labels |
| Input (off by default) | Empty form, Unusual text, Double submit |
| Design (off by default) | Colours, Spacing, Type |

Language checks work on any page, even one with no API calls. Names and other API data are left as they are.

Design compares the page with your approved values if you enter them. Without them it looks only for likely mistakes, such as two greys that look the same. It checks padding and gaps, but not margins.

Input fills in up to 3 visible forms and presses their submit buttons. From the first keystroke, everything that would send data is blocked: `fetch`, `XMLHttpRequest`, `sendBeacon`, WebSocket messages and ordinary form submissions, including calls you have allowed for the other modes. GET requests still go out.

**Scenarios.** Open "Your scenarios" to edit a call's response, status and delay yourself. "Get ideas from AI" copies a prompt with the call's field names and types, and turns the pasted reply into scenarios. BreakMyUI sends nothing to an AI service itself. Scenarios are saved in your browser and run with the Data checks.

**Playwright tests.** "Save as Playwright tests" turns a report's Data checks into a test file. Problems fail until they are fixed, and anything marked "Check this" is exported as `test.fixme`. A scenario's response is written into the file, so check it for real data before you commit it.

## How it works

| Part | Job |
| --- | --- |
| `src/page/main.ts` | Runs before the app. Wraps `fetch` and `XMLHttpRequest`, changes GET responses, watches the page |
| `src/page/databases.ts` | Gives the app temporary copies of its IndexedDB databases during a test |
| `src/page/language.ts` | Lengthens the page's text, flips it to right to left, asks for another language |
| `src/page/access.ts` | Walks the page by keyboard and checks names for screen readers |
| `src/shared/scenarios.ts` | Checks hand-written responses, writes the AI prompt and reads the reply |
| `src/shared/playwright.ts` | Writes the Playwright test file |
| `src/page/design.ts` | Compares colours, spacing and type |
| `src/page/forms.ts` | Fills in and submits forms |
| `src/background.ts` | Loads the normal page, then each state in turn, and takes screenshots |
| `src/shared/evaluate.ts` | The rules that decide what counts as a problem |
| `src/shared/mutate.ts` | Makes the empty and long-text responses |
| `src/panel/` | The side panel |

Writes (POST, PUT, PATCH, DELETE) made with `fetch`, `XMLHttpRequest` or `sendBeacon` are blocked while test data is on. In Data and Language modes, ordinary HTML form submissions and WebSockets are not.

When a page makes several calls, Empty, Error, Slow and No permission are tested one call at a time (up to 5), so one failure cannot hide another.

The page's `localStorage` and `sessionStorage` are copied before a test and put back before every state and on Reset, so fake data does not stay in your app. That copy is held in memory only.

IndexedDB works differently: during a test the app uses temporary copies of its databases, and the real ones are only read. The copies are deleted on Reset. Databases with more than 20,000 records are not copied, so the app starts with them empty and the report says so.

Reports are kept until the tab or browser closes. Nothing is sent anywhere.

## Limits

- Data fetched on the server, and GraphQL over POST, are not supported.
- Only calls made while the page loads are tested, not ones that follow a click.
- Web workers and service workers still use the real IndexedDB. The Cache API is not covered.
- Logged out and No permission test only what the page shows, not whether the backend enforces access.
- Requests made inside web workers or iframes are not seen.
- Other language works only if the app follows the browser's language. Apps that read it from the URL or an account are skipped.
- Input tests only forms that are visible when the page loads, not ones in a dialog. Forms inside web components or iframes are not found.
- Requests sent by web workers or service workers are not blocked.
- Failed calls are watched for up to 5 seconds after the last retry. An app that waits longer before it shows an error is reported as showing none.
- Access finds common keyboard and label problems. It is not a full accessibility audit: it does not check contrast, headings or live announcements, and it cannot see inside iframes or web components.
- If a page freezes, the run stops after 75 seconds and the page cannot be reset. Close the tab and open it again. The app's own saved data may still hold test data.
- Longer translation does not change placeholders, or text drawn in images or SVG.
- "Check this" means the rules were unsure. Expect some false alarms on real apps.

## Tests

`npm test` runs the type check, unit tests and browser tests. The first time, run `npx playwright install chromium`.
