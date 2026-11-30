const { test, expect } = require('@playwright/test');

for (const theme of ['light', 'dark']) {
  test(`nested pack schemas, lineage and connections at phone width in ${theme}`, async ({ page }) => {
    await page.addInitScript(theme => localStorage.setItem('corum:theme', theme), theme);
    const root = 'orders.APIEndpoint.GetOrder';
    const ids = ['OrderItem', 'OrderLine', 'Money'].map(name => `orders.CustomType.${name}`);
    const node = (id, template, properties = {}, parentId) => ({ id, template, properties, parentId, state: 'agreed', stability: 'stable' });
    await page.route('**/api/templates?*', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: [...await response.json(), { name: 'CustomType', extends: 'Schema' }] });
    });
    await page.route('**/api/edge-types*', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: [...await response.json(), { name: 'custom-link', category: 'lineage', flow: 'reverse', labels: { outgoing: 'calculated from', incoming: 'calculates' } }, { name: 'writes', category: 'semantic' }] });
    });
    let requestedExpansion = false;
    await page.route('**/api/cluster?*', async route => {
      const url = new URL(route.request().url());
      requestedExpansion = url.searchParams.get('expand') === 'types' && url.searchParams.get('includeCategories') === 'semantic,lineage';
      const includedNodes = ids.flatMap((id, index) => [node(id, 'CustomType'), node(`${id}.fields.${index < 2 ? 'nested' : 'amount'}`, 'Field', index < 2 ? { $ref: { nodeId: ids[index + 1], display: ids[index + 1] } } : { type: 'number' }, id)]);
      includedNodes.push(node('orders.DomainEvent.saved', 'DomainEvent'));
      await route.fulfill({ json: {
        root: node(root, 'APIEndpoint'), descendants: [], includedNodes,
        edges: [
          { id: 'write', from: root, to: 'orders.DomainEvent.saved', type: 'writes', state: 'agreed' },
          { id: 'lineage', from: `${ids[2]}.fields.amount`, to: 'orders.Schema.Input.fields.original', type: 'custom-link', state: 'agreed' },
        ], expansion: { truncated: false },
      } });
    });
    await page.goto(`/#/main/node?id=${root}&view=explorer`);
    const amount = page.locator('.schema-card .field-row').filter({ has: page.locator('.name', { hasText: 'amount' }) }).first();
    await expect(amount).toBeVisible();
    expect(requestedExpansion).toBe(true);
    const pill = amount.locator('.lineage-pill');
    await pill.click();
    await expect(page.locator('.lineage-tray').first()).toContainText('calculated from');
    await page.locator('.connections-card .card-head').click();
    await expect(page.getByTestId('edge-row').filter({ hasText: 'writes' })).toContainText('saved');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.unrouteAll({ behavior: 'wait' });
  });
}
