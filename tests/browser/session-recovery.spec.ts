import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect } from '@playwright/test';
import { connected, createNote, card } from './support/sync-faults';

const origin = 'http://localhost:4174';

for (const failure of ['timeout', 'disconnect']) test(`a session body ${failure} keeps the cached account editable and retries sync`, async ({ page, context, browser }, info) => {
  let pending: ServerResponse | undefined;
  const server = createServer((_request, response) => {
    pending = response;
    response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': origin });
    response.write('{"authenticated":');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const faultUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/session`;
  const peer = await browser.newContext();
  try {
    const cookie = { name: 'stow_test_user', value: `session-body-${info.testId}`, url: origin };
    await context.addCookies([cookie]); await peer.addCookies([cookie]);
    await page.addInitScript(faultUrl => {
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
        // Use a real partial HTTP response and the app's real timeout signal.
        if (Reflect.get(window, 'failSessionBody') && url.pathname === '/api/session') return original(faultUrl, { signal: init?.signal });
        return original(input, init);
      };
    }, faultUrl);
    await page.goto(origin); await connected(page); await createNote(page, 'Survives interrupted session');
    const account = await page.evaluate(() => localStorage.getItem('stow-account-v1'));
    const other = await peer.newPage(); await other.goto(origin); await connected(other);
    await expect(card(other, 'Survives interrupted session')).toBeVisible();
    const headers = page.waitForResponse(faultUrl);
    await page.evaluate(() => { Reflect.set(window, 'failSessionBody', true); window.dispatchEvent(new Event('online')); });
    expect((await headers).status()).toBe(200);
    await card(page, 'Survives interrupted session').click();
    const field = page.getByRole('textbox', { name: 'Note text', exact: true });
    await field.focus(); await field.fill('Edited while the session response was incomplete.');
    if (failure === 'disconnect') pending!.destroy();
    await expect(page.locator('.sync-state')).toHaveAttribute('title', /^Offline/, { timeout: 15000 });
    await expect(field).toHaveValue('Edited while the session response was incomplete.');
    await expect(page.getByRole('heading', { name: 'Your account changed', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('stow-account-v1'))).toBe(account);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await context.setOffline(true); await page.reload();
    await expect(card(page, 'Survives interrupted session')).toContainText('Edited while the session response was incomplete.');
    await context.setOffline(false); await connected(page);
    await expect(card(other, 'Survives interrupted session')).toContainText('Edited while the session response was incomplete.');
  } finally {
    await peer.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
