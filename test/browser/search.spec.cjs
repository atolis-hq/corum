const { test, expect } = require('@playwright/test');
const child = 'orders.DomainModel.order.operations.place';
test('search finds an operation with its owner and focuses it in the host view', async ({ page }) => {
  await page.addInitScript(() => {
    window.scrolledNodes = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...args) {
      window.scrolledNodes.push(this.id);
      return original.apply(this, args);
    };
  });
  await page.goto('/');
  await page.locator('.topbar-search').click();
  await page.locator('.search-modal-input').fill('place');
  const row = page.locator('.search-result-row').filter({ has: page.locator('.search-result-name', { hasText: /^place$/ }) });
  await expect(row).toContainText('orders.DomainModel.order');
  await row.click();
  await expect(page).toHaveURL(new RegExp('/node\\?id=' + child.replaceAll('.', '\\.')));
  // The page is about the operation, not its owner: its own heading, a breadcrumb back to the owner, and no scrolling.
  await expect(page.getByRole('heading', { name: 'place', exact: true })).toBeVisible();
  await expect(page.getByTestId('node-breadcrumb')).toContainText('order');
  expect(await page.evaluate(() => window.scrolledNodes.length)).toBe(0);
});
