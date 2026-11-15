import { test, expect, type Page } from '@playwright/test';

const ORIGIN = 'http://localhost:4174';
const card = (page: Page, title: string) => page.getByRole('article', { name: `Open note: ${title}`, exact: true });
const editor = (page: Page) => page.getByRole('dialog', { name: 'Edit note', exact: true });

test.beforeEach(async ({ page, context }) => {
  await context.addCookies([{ name: 'stow_test_user', value: `motion-${crypto.randomUUID()}@example.test`, url: ORIGIN }]);
  await page.goto(ORIGIN);
  await expect(page.locator('.sync-state')).toHaveAttribute('title', 'Connected');
});

async function createNote(page: Page, title: string, items?: string[]) {
  await page.getByRole('button', { name: items ? 'New checklist' : 'Take a note…', exact: true }).click();
  await editor(page).getByRole('textbox', { name: 'Note title', exact: true }).fill(title);
  if (items) for (const item of items) await editor(page).getByRole('textbox', { name: 'New list item', exact: true }).fill(item);
  else {
    const body = editor(page).getByRole('textbox', { name: 'Note text', exact: true });
    await body.focus(); await body.fill('Read this note, then archive or move it to the trash.');
  }
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card(page, title)).toBeVisible();
}

// Hold real Web Animations mid-flight so correctness assertions don't race a
// 320ms duration. This also proves mutations and undo don't await completion.
async function holdMotion(page: Page) {
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (animation.id.startsWith('stow-')) { animation.pause(); animation.currentTime = Number(animation.effect!.getTiming().duration) * .45; }
      return animation;
    };
  });
}
const activeMotion = (page: Page) => page.evaluate(() => document.getAnimations().filter(animation => animation.id.startsWith('stow-')).map(animation => animation.id));
async function finishMotion(page: Page) {
  await page.evaluate(() => document.getAnimations().filter(animation => animation.id.startsWith('stow-')).forEach(animation => animation.finish()));
  await expect(page.locator('.note-exit-flight, .note-exit-destination')).toHaveCount(0);
}

test('archive commits and syncs during the flight; immediate undo removes the snapshot', async ({ page, context, browser }) => {
  await createNote(page, 'Archive me');
  await holdMotion(page);
  await card(page, 'Archive me').hover();
  await card(page, 'Archive me').getByRole('button', { name: 'Archive note', exact: true }).click();
  await expect(card(page, 'Archive me')).toHaveCount(0);
  const flight = page.locator('.note-exit-flight[data-exit-kind="archive"]');
  await expect(flight).toHaveCount(1);
  await expect(flight).toHaveJSProperty('inert', true);
  await expect(page.locator('.note-motion-layer')).toHaveCSS('pointer-events', 'none');
  await expect(flight.locator('[id], [data-note-id], [data-editing-note], [role]')).toHaveCount(0);
  const remote = await browser.newContext();
  try {
    await remote.addCookies(await context.cookies());
    const other = await remote.newPage();
    await other.goto(ORIGIN);
    await other.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(card(other, 'Archive me')).toBeVisible();
  } finally { await remote.close(); }
  await page.keyboard.press('Control+z');
  await expect(flight).toHaveCount(0);
  await expect(card(page, 'Archive me')).toBeVisible();
  await expect.poll(() => activeMotion(page)).toContain('stow-arrival');
  await finishMotion(page);
  await page.reload();
  await expect(card(page, 'Archive me')).toBeVisible();
});

test('phone editor departure is visual only and cleans up when finished', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Close navigation', exact: true }).click();
  await createNote(page, 'Phone departure');
  await card(page, 'Phone departure').click();
  await editor(page).getByRole('button', { name: 'More note actions', exact: true }).click();
  await holdMotion(page);
  await editor(page).getByRole('button', { name: 'Move to trash', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(card(page, 'Phone departure')).toHaveCount(0);
  await expect(page.locator('.note-exit-flight[data-exit-kind="trash"]')).toHaveCount(1);
  await expect(page.locator('.note-exit-flight .popup-menu')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
  await page.screenshot({ path: test.info().outputPath('phone-trash-flight.png') });
  // A new editor can open immediately while the inert snapshot is on screen.
  await page.getByRole('button', { name: 'Take a note…', exact: true }).click();
  await expect(editor(page)).toBeVisible();
  await finishMotion(page);
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await page.keyboard.press('Control+z');
  await expect(card(page, 'Phone departure')).toBeVisible();
});

test('bulk departure includes only the chosen notes; navigation cancels it', async ({ page }) => {
  for (const title of ['Keep me', 'First', 'Second']) await createNote(page, title);
  for (const title of ['First', 'Second']) {
    await card(page, title).hover();
    await card(page, title).getByRole('button', { name: 'Select note', exact: true }).click();
  }
  await holdMotion(page);
  await page.getByRole('button', { name: 'Trash selected notes', exact: true }).click();
  await expect(page.locator('.note-exit-flight')).toHaveCount(2);
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(card(page, 'Keep me')).toBeVisible();
  await expect.poll(() => activeMotion(page)).toContain('stow-layout');
  const moving = (await card(page, 'Keep me').boundingBox())!;
  await page.mouse.move(moving.x + moving.width / 2, moving.y + 40);
  await page.mouse.down();
  await page.mouse.move(moving.x + moving.width / 2 + 12, moving.y + 40);
  await expect(page.locator('.note-drag-ghost')).toBeVisible();
  expect(await activeMotion(page)).not.toContain('stow-layout');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await page.getByRole('button', { name: 'Trash', exact: true }).click();
  await expect(page.locator('.note-exit-flight, .note-exit-destination')).toHaveCount(0);
  await expect(card(page, 'First')).toBeVisible();
  await expect(card(page, 'Second')).toBeVisible();
  // Cancellation of the confirmation must not show a departure.
  await card(page, 'First').hover();
  await card(page, 'First').getByRole('button', { name: 'Delete forever', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.note-exit-flight')).toHaveCount(0);
  await card(page, 'First').getByRole('button', { name: 'Delete forever', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete forever', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(card(page, 'First')).toHaveCount(0);
  await expect(page.locator('.note-exit-flight[data-exit-kind="trash"]')).toHaveCount(1);
  await finishMotion(page);
});

test('reduced motion skips departures and changing the preference cancels a running flight', async ({ page }) => {
  await createNote(page, 'Quiet archive');
  await createNote(page, 'Cancel motion');
  await holdMotion(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await card(page, 'Quiet archive').hover();
  await card(page, 'Quiet archive').getByRole('button', { name: 'Archive note', exact: true }).click();
  await expect(card(page, 'Quiet archive')).toHaveCount(0);
  await expect(page.locator('.note-exit-flight')).toHaveCount(0);
  expect(await activeMotion(page)).toEqual([]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await card(page, 'Cancel motion').hover();
  await card(page, 'Cancel motion').getByRole('button', { name: 'Move to trash', exact: true }).click();
  await expect(page.locator('.note-exit-flight')).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.note-exit-flight, .note-exit-destination')).toHaveCount(0);
  expect(await activeMotion(page)).toEqual([]);
});

test('departure snapshots keep image pixels after permanent deletion releases the original URL', async ({ page }) => {
  await createNote(page, 'Image departure');
  await card(page, 'Image departure').click();
  await editor(page).locator('input[type=file]').setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4////fwAJ+wP9CNHoHgAAAABJRU5ErkJggg==', 'base64') });
  await expect.poll(() => editor(page).locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  const note = card(page, 'Image departure');
  await expect.poll(() => note.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await note.hover();
  await note.getByRole('button', { name: 'Move to trash', exact: true }).click();
  // Exercise natural completion too: no held animation or manual finishing.
  await expect(note).toHaveCount(0);
  await expect(page.locator('.note-exit-flight, .note-exit-destination')).toHaveCount(0);
  await page.getByRole('button', { name: 'Trash', exact: true }).click();
  await expect.poll(() => note.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await holdMotion(page);
  await note.hover();
  await note.getByRole('button', { name: 'Delete forever', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete forever', exact: true }).click();
  await expect(note).toHaveCount(0);
  await expect.poll(() => page.locator('.note-exit-flight img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await finishMotion(page);
});

test('checklist targets stay still during drag, then rows settle; typing does not animate', async ({ page }) => {
  await createNote(page, 'Moving checklist', ['Alpha', 'Beta', 'Gamma']);
  await card(page, 'Moving checklist').click();
  await holdMotion(page);
  const handle = editor(page).getByRole('button', { name: 'Reorder Alpha', exact: true });
  const last = editor(page).locator('[data-check-row]').last();
  await handle.click({ trial: true });
  const from = (await handle.boundingBox())!, to = (await last.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height - 3, { steps: 8 });
  expect(await activeMotion(page)).toEqual([]);
  const order = () => editor(page).locator('[data-check-row] .item-drag-handle').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
  expect(await order()).toEqual(['Reorder Alpha', 'Reorder Beta', 'Reorder Gamma']);
  await page.mouse.up();
  await expect.poll(order).toEqual(['Reorder Beta', 'Reorder Gamma', 'Reorder Alpha']);
  await expect.poll(() => activeMotion(page)).toContain('stow-layout');
  await page.screenshot({ path: test.info().outputPath('checklist-settling.png') });
  await finishMotion(page);
  await handle.focus(); await page.keyboard.press('ArrowRight');
  await expect.poll(() => activeMotion(page)).toContain('stow-layout');
  // Grab the visibly moving handle. The next gesture must cancel motion before
  // measuring hit targets, and still move the intended item at those targets.
  const moving = (await handle.boundingBox())!;
  await page.mouse.move(moving.x + moving.width / 2, moving.y + moving.height / 2);
  await page.mouse.down();
  expect(await activeMotion(page)).toEqual([]);
  const root = (await editor(page).getByRole('button', { name: 'Reorder Gamma', exact: true }).boundingBox())!;
  const settled = (await handle.boundingBox())!;
  await page.mouse.move(root.x + root.width / 2, settled.y + settled.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(last).not.toHaveAttribute('data-parent-id');
  expect(await order()).toEqual(['Reorder Beta', 'Reorder Gamma', 'Reorder Alpha']);
  await expect.poll(() => activeMotion(page)).toContain('stow-layout');
  await finishMotion(page);
  const text = editor(page).getByRole('textbox', { name: 'List item text', exact: true }).last();
  await text.focus(); await text.fill('Alpha edited');
  expect(await activeMotion(page)).toEqual([]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const grip = editor(page).getByRole('button', { name: 'Reorder Alpha edited', exact: true });
  await grip.focus(); await page.keyboard.press('ArrowRight');
  expect(await activeMotion(page)).toEqual([]);
});
