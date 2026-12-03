import { test, expect, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { createNote, connected, card, workerGate } from './support/sync-faults';
const origin = 'http://localhost:4174';

async function signal(page: Page, message: object) {
  await page.evaluate(message => window.dispatchEvent(new CustomEvent('stow-shell', { detail: message })), message);
}
const activations = (page: Page) => page.evaluate(() => (window as any).shellMessages.filter((m: any) => m.type === 'activate'));
const installs = (page: Page) => page.evaluate(() => (window as any).shellMessages.filter((m: any) => m.type === 'update-apk'));
const updateChecks = (page: Page) => page.evaluate(() => (window as any).shellMessages.filter((m: any) => m.type === 'check-updates').length);
const androidRelease = { version: 2, minSdk: 28, url: '/native/android/stow-2-test.apk', sha256: 'c'.repeat(64) };

test.beforeEach(async ({ context }, info) => {
  await context.addCookies([{ name: 'stow_test_user', value: `shell-${info.testId}`, url: origin }]);
  const verifier = randomBytes(32).toString('hex');
  const pairing = await (await context.request.post(origin + '/native/device/start', { data: { name: 'Browser shell test', challenge: createHash('sha256').update(verifier).digest('hex') } })).json();
  expect((await context.request.post(origin + '/api/devices/approve', { data: { requestId: pairing.requestId, code: pairing.code } })).status()).toBe(200);
  const grant = await (await context.request.post(origin + '/native/device/token', { data: { requestId: pairing.requestId, verifier } })).json();
  await context.addCookies([{ name: 'stow_device', value: grant.token, domain: 'localhost', path: '/native/', httpOnly: true, sameSite: 'Strict' }]);
  await context.addInitScript(account => {
    Object.assign(window, { __STOW_SHELL__: { api: 1, version: 1, release: 'a'.repeat(64), account }, shellMessages: [], StowShell: { postMessage(message: string) { (window as any).shellMessages.push(JSON.parse(message)); } } });
  }, grant.account);
});

test('Android account recovery reloads the cached app offline after pending edits are saved', async ({ page, context }) => {
  // Model WebHost's installed files: serve the same cached bundle on reload,
  // while native API requests fail offline. Firefox's global offline mode blocks
  // even intercepted navigation, which is unlike Android's local file loader.
  const installed = new Map<string, Promise<{ body: Buffer; contentType: string; status: number }>>();
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === origin && !url.pathname.startsWith('/native/')) installed.set(url.href,
      response.body().then(body => ({ body, contentType: response.headers()['content-type'], status: response.status() })));
  });
  await workerGate(page);
  await page.goto(origin); await connected(page); await createNote(page, 'Android recovery');
  await context.setOffline(true);
  await page.evaluate(() => { (window as any).syncWorkerGate.pause = true; });
  await card(page, 'Android recovery').click();
  const field = page.getByRole('textbox', { name: 'Note text', exact: true });
  await field.focus(); await field.fill('Pending edit must survive the real reload.');
  await expect.poll(() => page.evaluate(() => (window as any).syncWorkerGate.held)).toBeGreaterThan(0);
  await page.route('**/native/api/session', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html>Invalid session response</html>' }));
  await context.setOffline(false);
  const reload = page.getByRole('button', { name: 'Reload Stow', exact: true });
  await expect(reload).toBeDisabled();
  await page.evaluate(() => { (window as any).syncWorkerGate.release(); });
  await expect(reload).toBeEnabled();
  // There is no new release to activate, and recovery must not need a network.
  await signal(page, { type: 'updates', pending: null });
  await page.unroute('**/native/api/session');
  await Promise.all(installed.values());
  await page.route(url => url.origin === origin && !url.pathname.startsWith('/native/'), async route => {
    const asset = installed.get(route.request().url());
    expect(asset, `Uncached Android asset: ${route.request().url()}`).toBeDefined();
    await route.fulfill(await asset!);
  });
  await page.route('**/native/api/**', route => route.abort('internetdisconnected'));
  let loads = 0; page.on('load', () => loads++);
  await reload.click();
  await expect.poll(() => loads).toBe(1);
  await expect(card(page, 'Android recovery')).toContainText('Pending edit must survive the real reload.');
  await expect(page.locator('.sync-state')).toHaveAttribute('title', /^Offline/);
  expect(await updateChecks(page)).toBe(0);
});

test('Android compatibility recovery checks for a new bundle rather than reloading obsolete code', async ({ page }) => {
  await page.goto(origin); await connected(page);
  await page.clock.install();
  await page.route('**/native/api/session', route => route.continue({ headers: { ...route.request().headers(), 'x-stow-sync-protocol': '0' } }));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('alert', { name: 'Sync stopped' })).toBeVisible();
  let loads = 0; page.on('load', () => loads++);
  await page.clock.fastForward(6000);
  await expect.poll(() => updateChecks(page)).toBe(1);
  expect(loads).toBe(0);
});

test('a fresh Android installation reports foreground presence before any background worker runs', async ({ page, context }) => {
  await page.clock.install();
  await page.goto(origin); await connected(page);
  const account = await page.evaluate(() => window.__STOW_SHELL__!.account);
  const reports = async () => {
    const response = await context.request.get(origin + '/native/api/diagnostics/background', { headers: { 'X-Stow-Vault': account.vaultId } });
    expect(response.status()).toBe(200);
    return (await response.json()).devices;
  };
  await expect.poll(async () => (await reports()).length).toBe(1);
  const first = (await reports())[0];
  expect(first.lastForegroundAt).toBeGreaterThan(0);
  expect(first.lastBackgroundAt).toBeNull();
  expect(first.lastUploadBuild).toMatch(/^[a-f0-9]{40}$/);
  expect(first.events.length).toBeGreaterThan(0);
  for (const event of first.events) {
    expect(event).toMatchObject({ kind: 'registration', availability: 'native', standalone: true, build: first.lastUploadBuild });
  }
  // Foreground presence must not invent a worker wake or a successful refresh.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sync diagnostics', exact: true }).click();
  await expect(page.getByText('Background refresh: no attempts recorded on this device.', { exact: true })).toBeVisible();
  const heartbeat = page.waitForResponse(response => response.url().endsWith('/native/api/diagnostics/background') && response.request().method() === 'POST');
  await page.clock.fastForward(5 * 60 * 1000 + 1000);
  const response = await heartbeat;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({ deviceId: first.deviceId, source: 'foreground', events: [] });
  const after = (await reports())[0];
  expect(after.lastBackgroundAt).toBeNull();
  expect(after.events).toEqual(first.events);
});

test('Android Settings shows an unpublished release explicitly and diagnostics still blocks restarts', async ({ page }) => {
  let checks = 0;
  await page.route('**/native/api/release', route => { checks++; return route.fulfill({ json: { android: null } }); });
  await page.goto(origin); await connected(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Connected Android devices', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Get Android app', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'No Android app release published', exact: true })).toBeDisabled();
  expect(checks).toBe(1);
  await page.getByRole('button', { name: 'Sync diagnostics', exact: true }).click();
  await signal(page, { type: 'updates', pending: 'b'.repeat(64) });
  await signal(page, { type: 'hidden' });
  expect(await activations(page)).toEqual([]);
  await expect(page.getByRole('button', { name: 'Restart', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Close sync diagnostics', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
});

test('returning to the Android foreground checks for web updates and coalesces rapid app switching', async ({ page }) => {
  const now = Date.now();
  await page.clock.setFixedTime(now);
  await page.goto(origin); await connected(page);
  expect(await updateChecks(page)).toBe(0); // Cold launch already checks in native code.
  await signal(page, { type: 'hidden' });
  expect(await updateChecks(page)).toBe(0);
  await signal(page, { type: 'visible' });
  await expect.poll(() => updateChecks(page)).toBe(1);
  for (let index = 0; index < 3; index++) {
    await signal(page, { type: 'hidden' }); await signal(page, { type: 'visible' });
  }
  await page.clock.setFixedTime(now + 5 * 60_000 - 1);
  await signal(page, { type: 'visible' });
  expect(await updateChecks(page)).toBe(1);
  await page.clock.setFixedTime(now + 5 * 60_000);
  await signal(page, { type: 'hidden' }); await signal(page, { type: 'visible' });
  await expect.poll(() => updateChecks(page)).toBe(2);
  // Clock corrections must not suppress future checks indefinitely.
  await page.clock.setFixedTime(now - 60_000);
  await signal(page, { type: 'visible' });
  await expect.poll(() => updateChecks(page)).toBe(3);
  expect(await activations(page)).toEqual([]);
});

test('an unanswered foreground update check leaves notes editable offline and a late update never restarts an edit', async ({ page, context }) => {
  const now = Date.now();
  await page.clock.setFixedTime(now);
  await page.goto(origin); await connected(page); await createNote(page, 'Cached flight plan');
  await signal(page, { type: 'hidden' }); await signal(page, { type: 'visible' });
  await expect.poll(() => updateChecks(page)).toBe(1);
  // The native downloader deliberately sends no completion/status reply yet.
  await card(page, 'Cached flight plan').click();
  const body = page.getByRole('textbox', { name: 'Note text', exact: true });
  await body.focus(); await body.fill('Typing while the release server is slow');
  await expect(body).toBeFocused();
  await expect(page.locator('.shell-update')).toHaveCount(0);
  await context.setOffline(true);
  await page.clock.setFixedTime(now + 5 * 60_000);
  await signal(page, { type: 'hidden' }); await signal(page, { type: 'visible' });
  await expect.poll(() => updateChecks(page)).toBe(2);
  await body.fill('Offline edits survive a failed update check');
  await expect(body).toBeFocused();
  expect(await activations(page)).toEqual([]);
  await context.setOffline(false);
  await signal(page, { type: 'updates', pending: 'b'.repeat(64) });
  await expect(page.getByRole('button', { name: 'Restart', exact: true })).toBeDisabled();
  await expect(body).toBeFocused();
  await expect(body).toHaveValue('Offline edits survive a failed update check');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card(page, 'Cached flight plan')).toContainText('Offline edits survive a failed update check');
  await expect(page.getByRole('button', { name: 'Restart', exact: true })).toBeEnabled();
  expect(await activations(page)).toEqual([]);
});

test('Android Settings checks the published version on each opening and installs through the native barrier', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let published = { ...androidRelease, version: 1 };
  await page.route('**/native/api/release', route => route.fulfill({ json: { android: published } }));
  await page.goto(origin); await connected(page); await createNote(page, 'Keep my notes');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Android app is up-to-date', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  published = androidRelease;
  await page.getByRole('searchbox').fill('Keep');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const update = page.getByRole('button', { name: 'Get updated Android app', exact: true });
  await expect(update).toBeEnabled();
  const bounds = (await update.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await update.click();
  await expect(page.locator('.settings-menu')).toHaveCount(0);
  await expect(page.getByText('Checking Android update…', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).shellMessages.some((m: any) => m.type === 'check-updates'))).toBe(true);
  await signal(page, { type: 'updates', android: { ...androidRelease, sha256: 'd'.repeat(64) } });
  expect(await installs(page)).toEqual([]); // Cached metadata cannot select another APK.
  await signal(page, { type: 'updates', android: androidRelease });
  await expect.poll(() => installs(page)).toEqual([{ type: 'update-apk', automatic: false }]);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(`stow-shell-view:${window.__STOW_SHELL__!.account.vaultId}`)!));
  expect(saved.search).toBe('Keep');
  await expect(card(page, 'Keep my notes')).toBeVisible();
});

test('Android Settings never calls a failed release check up-to-date and can retry', async ({ page }) => {
  await page.route('**/native/api/release', route => route.abort());
  await page.goto(origin); await connected(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Check for Android updates', exact: true });
  await expect(retry).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Android app is up-to-date', exact: true })).toHaveCount(0);
  await page.route('**/native/api/release', route => route.fulfill({ json: { android: { ...androidRelease, version: 1 } } }));
  await retry.click();
  await expect(page.getByRole('button', { name: 'Android app is up-to-date', exact: true })).toBeDisabled();
});

test('editing while the native release check is pending cancels installation', async ({ page }) => {
  await page.route('**/native/api/release', route => route.fulfill({ json: { android: androidRelease } }));
  await page.goto(origin); await connected(page); await createNote(page, 'Before install');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Get updated Android app', exact: true }).click();
  await expect(page.getByText('Checking Android update…', { exact: true })).toBeVisible();
  await card(page, 'Before install').click();
  const body = page.getByRole('textbox', { name: 'Note text', exact: true }); await body.focus(); await body.fill('Keep typing');
  await signal(page, { type: 'updates', android: androidRelease });
  await expect(page.getByText('Checking Android update…', { exact: true })).toHaveCount(0);
  expect(await installs(page)).toEqual([]);
  await expect(body).toHaveValue('Keep typing');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Get updated Android app', exact: true }).click();
  await expect.poll(() => installs(page)).toEqual([{ type: 'update-apk', automatic: false }]);
});

test('updates wait for editor, composition, pointer, selection and modal to finish; restart saves and restores the filtered view', async ({ page, context }) => {
  await page.goto(origin); await connected(page); await createNote(page, 'Flight plan');
  await signal(page, { type: 'updates', pending: 'b'.repeat(64) });
  await card(page, 'Flight plan').click();
  await signal(page, { type: 'hidden' }); expect(await activations(page)).toEqual([]);
  await expect(page.getByRole('button', { name: 'Restart', exact: true })).toBeDisabled();
  const body = page.getByRole('textbox', { name: 'Note text', exact: true }); await body.focus();
  await context.setOffline(true); await body.fill('Offline edits survive installing new JavaScript');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await signal(page, { type: 'hidden' }); expect(await activations(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await card(page, 'Flight plan').getByRole('button', { name: 'Select note', exact: true }).click();
  await signal(page, { type: 'hidden' }); expect(await activations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await page.locator('body').dispatchEvent('dragstart');
  await signal(page, { type: 'hidden' }); expect(await activations(page)).toEqual([]);
  await page.locator('body').dispatchEvent('dragend');
  await page.locator('body').dispatchEvent('compositionstart');
  await signal(page, { type: 'hidden' }); expect(await activations(page)).toEqual([]);
  await page.locator('body').dispatchEvent('compositionend');
  await page.locator('body').dispatchEvent('pointerdown', { pointerId: 41 });
  await signal(page, { type: 'hidden' }); expect(await activations(page)).toEqual([]);
  await page.locator('body').dispatchEvent('pointercancel', { pointerId: 41 });
  await page.getByRole('searchbox').fill('Flight');
  await page.getByRole('button', { name: 'Restart', exact: true }).click();
  await expect.poll(() => activations(page)).toEqual([{ type: 'activate', automatic: false }]);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(`stow-shell-view:${(window as any).__STOW_SHELL__.account.vaultId}`)!));
  expect(saved.search).toBe('Flight');
  // This browser harness has no native asset interceptor; reconnect only to load
  // the bundle. Force the account request to fail to prove IDB restoration.
  await context.setOffline(false); await page.route('**/native/api/session', route => route.abort());
  await page.reload();
  await expect(page.getByRole('searchbox')).toHaveValue('Flight');
  await expect(card(page, 'Flight plan')).toContainText('Offline edits survive installing new JavaScript');
  await expect.poll(() => page.evaluate(() => localStorage.getItem(`stow-shell-view:${(window as any).__STOW_SHELL__.account.vaultId}`))).toBeNull();
});

test('a safely hidden view requests activation; a shell update uses the same edit barrier', async ({ page }) => {
  await page.goto(origin); await connected(page); await createNote(page, 'Trip');
  await signal(page, { type: 'updates', android: { version: 2, minSdk: 28 }, pending: 'b'.repeat(64) });
  await card(page, 'Trip').click();
  await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeDisabled();
  await signal(page, { type: 'hidden' }); expect(await activations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await signal(page, { type: 'hidden' });
  await expect.poll(() => activations(page)).toEqual([{ type: 'activate', automatic: true }]);
});

test('activation restores the visible note and scroll position after the new page lays out', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 700 });
  await page.goto(origin); await connected(page);
  for (let index = 0; index < 12; index++) await createNote(page, `Scroll note ${index}`, 'A long paragraph. '.repeat(30));
  await signal(page, { type: 'updates', pending: 'b'.repeat(64) });
  await page.evaluate(() => window.scrollTo(0, 1300));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(1300);
  await signal(page, { type: 'hidden' });
  await expect.poll(() => activations(page)).toEqual([{ type: 'activate', automatic: true }]);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(`stow-shell-view:${window.__STOW_SHELL__!.account.vaultId}`)!));
  expect(saved.anchor).toBeTruthy();
  await page.reload();
  await expect.poll(() => page.evaluate(() => localStorage.getItem(`stow-shell-view:${window.__STOW_SHELL__!.account.vaultId}`))).toBeNull();
  const anchor = page.locator(`[data-note-id="${saved.anchor.id}"]`);
  expect(Math.abs((await anchor.boundingBox())!.y - saved.anchor.offset)).toBeLessThan(2);
});

test('browser pairing shows the account, requires the displayed code, and can revoke a device', async ({ page, context }) => {
  const verifier = randomBytes(32).toString('hex');
  const pairing = await (await context.request.post(origin + '/native/device/start', { data: { name: 'New tablet', challenge: createHash('sha256').update(verifier).digest('hex') } })).json();
  await page.goto(origin + pairing.approvalPath);
  await expect(page.getByRole('heading', { name: 'Connect Android Stow' })).toBeVisible();
  await page.getByLabel('Pairing code').fill('WRONG'); await page.getByRole('button', { name: 'Connect device' }).click();
  await expect(page.getByRole('alert')).toContainText('does not match');
  await page.getByLabel('Pairing code').fill(pairing.code); await page.getByRole('button', { name: 'Connect device' }).click();
  await expect(page.getByText('Device connected. Return to the Android app.')).toBeVisible();
  const grant = await (await context.request.post(origin + '/native/device/token', { data: { requestId: pairing.requestId, verifier } })).json();
  await page.goto(origin + '/device.html');
  await page.getByRole('button', { name: 'Revoke New tablet' }).click();
  await expect(page.getByRole('button', { name: 'Revoke New tablet' })).toHaveCount(0);
  expect((await context.request.get(origin + '/native/api/session', { headers: { Authorization: `StowDevice ${grant.token}` } })).status()).toBe(401);
});
