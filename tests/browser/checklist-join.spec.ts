import { test, expect, type Page } from '@playwright/test';

async function openList(page: Page, title: string, items: string[]) {
  await page.goto('/');
  await expect(page.locator('.sync-state')).toHaveAttribute('title', 'Connected');
  await page.getByRole('button', { name: 'New checklist', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit note', exact: true });
  await dialog.getByRole('textbox', { name: 'Note title', exact: true }).fill(title);
  for (const text of items) await dialog.getByRole('textbox', { name: 'New list item', exact: true }).fill(text);
  return dialog;
}

for (const key of ['Delete', 'Backspace']) test(`${key} joins adjacent checklist rows at the caret, in one undoable offline edit`, async ({ page, context }) => {
  const dialog = await openList(page, `${key} joins checklist lines`, ['Alpha😀', ' Beta']);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  const rows = dialog.locator('[data-check-row]');
  const firstId = await rows.first().getAttribute('data-check-row');
  const secondId = await rows.nth(1).getAttribute('data-check-row');
  const field = rows.nth(key === 'Delete' ? 0 : 1).getByRole('textbox');
  await field.focus();
  await field.evaluate((element: HTMLTextAreaElement, key) => {
    const offset = key === 'Delete' ? element.value.length : 0;
    element.setSelectionRange(offset, offset);
  }, key);
  await field.press(key);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-check-row', firstId!);
  const joined = rows.first().getByRole('textbox');
  await expect(joined).toHaveValue('Alpha😀 Beta');
  await expect(joined).toBeFocused();
  await expect.poll(() => joined.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([7, 7]);
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toHaveAttribute('data-check-row', secondId!);
  await expect(joined).toHaveValue('Alpha😀');
  await expect(rows.nth(1).getByRole('textbox')).toHaveText(' Beta');
  await page.keyboard.press('Control+Shift+z');
  await expect(rows).toHaveCount(1);
  await expect(joined).toHaveValue('Alpha😀 Beta');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  const card = page.getByRole('article', { name: `Open note: ${key} joins checklist lines`, exact: true });
  await expect(card.getByRole('checkbox', { name: 'Alpha😀 Beta', exact: true })).toBeVisible();
});

test('joining leaves ordinary deletion, selections, modifiers, IME, and section edges alone', async ({ page }) => {
  const dialog = await openList(page, 'Native deletion', ['Alpha', 'Beta']);
  const rows = dialog.locator('[data-check-row]');
  for (const [index, key, start, end, value] of [
    [0, 'Delete', 2, 5, 'Al'], [1, 'Backspace', 0, 2, 'ta'],
    [0, 'Delete', 2, 2, 'Alha'], [1, 'Backspace', 1, 1, 'eta'],
  ] as const) {
    const field = rows.nth(index).getByRole('textbox');
    await field.focus();
    await field.evaluate((element: HTMLTextAreaElement, range) => element.setSelectionRange(...range), [start, end] as [number, number]);
    await field.press(key);
    await expect(rows).toHaveCount(2);
    await expect(field).toHaveValue(value);
    await page.keyboard.press('Control+z');
    await expect(field).toHaveValue(index === 0 ? 'Alpha' : 'Beta');
  }
  for (const key of ['Delete', 'Backspace']) {
    const field = rows.nth(key === 'Delete' ? 0 : 1).getByRole('textbox');
    await field.focus();
    const prevented = await field.evaluate((element: HTMLTextAreaElement, key) => {
      const offset = key === 'Delete' ? element.value.length : 0;
      element.setSelectionRange(offset, offset);
      return ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing'].map(modifier => {
        const event = new KeyboardEvent('keydown', { key, [modifier]: true, bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      });
    }, key);
    expect(prevented).toEqual([false, false, false, false, false]);
    await expect(rows).toHaveCount(2);
  }
  for (const [index, key, offset] of [[0, 'Backspace', 0], [1, 'Delete', 4]] as const) {
    const field = rows.nth(index).getByRole('textbox');
    await field.focus();
    await field.evaluate((element: HTMLTextAreaElement, offset) => element.setSelectionRange(offset, offset), offset);
    await field.press(key);
    await expect(rows).toHaveCount(2);
    await expect(field).toHaveValue(index === 0 ? 'Alpha' : 'Beta');
  }
});

test('joining skips folded completed children and stays inside the expanded completed section', async ({ page }) => {
  const dialog = await openList(page, 'Join visible rows', ['Parent', 'Done one', 'Done two', 'Next']);
  const row = (text: string) => dialog.locator('[data-check-row]').filter({ has: page.getByRole('button', { name: `Reorder ${text}`, exact: true }) });
  for (const text of ['Done one', 'Done two']) {
    await row(text).getByRole('textbox').focus();
    await page.keyboard.press('Tab');
  }
  for (const text of ['Done one', 'Done two']) await row(text).getByRole('checkbox').click();
  const first = row('Parent').getByRole('textbox');
  await first.focus(); await first.press('End'); await first.press('Delete');
  await expect(row('ParentNext').getByRole('textbox')).toHaveValue('ParentNext');
  await expect(dialog.getByRole('list', { name: 'Completed checklist items', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: '2 completed items', exact: true }).click();
  const checked = row('Done one').getByRole('textbox');
  await checked.focus(); await checked.press('Home'); await checked.press('Backspace');
  await expect(checked).toHaveValue('Done one');
  await checked.press('End'); await checked.press('Delete');
  await expect(row('Done oneDone two').getByRole('textbox')).toHaveValue('Done oneDone two');
  await expect(row('Done oneDone two')).toHaveClass(/is-child/);
  await expect(row('Done oneDone two').getByRole('checkbox')).toBeChecked();
  await expect(dialog.getByRole('button', { name: '1 completed item', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(row('ParentNext')).toBeVisible();
});
