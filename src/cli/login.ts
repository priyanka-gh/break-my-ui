import { close, contextOptions, forgetLogin, launch, openContext, openPage, readLogin, saveLogin, Stop } from './browser.ts';

export { forgetLogin };

/** Opens a window to log in. Call save once the person is logged in. */
export async function startLogin(url: string) {
  const { origin } = new URL(url);
  const browser = await launch(false);
  try {
    const context = await openContext(browser, { ...contextOptions(origin, await readLogin(origin)), viewport: null });
    const page = await openPage(context);
    await page.goto(url, { waitUntil: 'commit' }).catch(() => { throw new Stop(`Could not open ${url}. Is your server running?`); });
    const closed = new Promise<void>((done) => { page.once('close', () => done()); browser.once('disconnected', () => done()); });
    return {
      origin,
      /** Resolves when the window is closed. */
      closed,
      async save() {
        for (let attempt = 0; ; attempt++) {
          if (page.isClosed()) throw new Stop('The login was not saved, because the window was closed. Keep it open until you have confirmed.');
          const now = new URL(page.url()).origin;
          if (now !== origin) throw new Stop(`The login was not saved, because the window is on ${now}. Finish logging in until you are back on ${origin}.`);
          try {
            const session = await page.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)!])));
            return await saveLogin(context, origin, session);
          } catch (error) {
            // The page is often still moving on to the next one after logging in.
            if (attempt === 9) throw error;
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      },
      close: () => close(browser),
    };
  } catch (error) {
    await close(browser);
    throw error;
  }
}
