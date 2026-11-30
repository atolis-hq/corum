const { test, expect } = require('@playwright/test');
const model = 'orders.DomainModel.order';
const source = 'orders-service:src/modules/orders/src/Orders/Infrastructure/Clients/IInventoryApiClient.cs#IInventoryApiClient';
async function mockProvenance(page, enabled = true) {
  await page.route('**/api/cluster?*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    if (enabled) {
      Object.assign(data.root, { sources: [source, 'another:opaque#source'], extractedFrom: 'specs/orders.yaml', derivedBy: 'extractor:fieldflow', derivation: 'determined' });
      for (const node of data.descendants ?? []) node.sources = ['child:own#symbol'];
    }
    await route.fulfill({ response, json: data });
  });
}
for (const width of [375, 1280]) {
  for (const theme of ['light', 'dark']) {
    test(`provenance wraps at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 812 });
      await page.addInitScript(theme => localStorage.setItem('corum:theme', theme), theme);
      await mockProvenance(page);
      await page.goto(`/#/main/node?id=${model}`);
      const footer = page.getByRole('contentinfo', { name: 'Provenance' });
      await expect(footer).toHaveCount(1);
      await expect(footer).toContainText(source);
      await expect(footer).toContainText('extractor:fieldflow (determined)');
      await expect(page.locator('.meta-strip')).not.toContainText('Sources');
      await expect(footer.getByText(source, { exact: true })).toHaveCount(1);
      expect(await footer.locator('.provenance-value').evaluateAll(nodes => nodes.every(n => n.scrollWidth <= n.clientWidth))).toBe(true);
      await expect(footer.locator('a')).toHaveCount(0);
    });
  }
}
test('owned nodes show their sources and root import details', async ({ page }) => {
  await mockProvenance(page);
  await page.goto(`/#/main/node?id=${model}.operations.place`);
  const footer = page.getByRole('contentinfo', { name: 'Provenance' });
  await expect(footer).toContainText('child:own#symbol');
  await expect(footer).toContainText('specs/orders.yaml');
  await expect(footer).not.toContainText(source);
});
test('hand authored nodes have no footer', async ({ page }) => {
  await page.goto(`/#/main/node?id=${model}`);
  await expect(page.getByRole('heading', { name: 'order', exact: true })).toBeVisible();
  await expect(page.locator('.provenance-footer')).toHaveCount(0);
});
