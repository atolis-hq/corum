const { test, expect } = require('@playwright/test');

test.use({ viewport: { width: 1280, height: 800 } });
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'wait' });
});

const MODEL = 'orders.DomainModel.order';

test('lineage cells are single-line pills and the trays open independently', async ({ page }) => {
  await page.goto(`/#/node?id=${MODEL}`);
  const pills = page.locator('.schema-card .lineage-pill');
  await expect(pills.first()).toBeVisible();
  expect(await pills.count()).toBeGreaterThan(1);
  await expect(page.locator('.schema-card .field-row-head')).toContainText('Lineage');

  // One line regardless of how many links the field has.
  const heights = await pills.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
  for (const height of heights) expect(height).toBeLessThan(40);

  await expect(page.getByTestId('lineage-tray')).toHaveCount(0);
  await pills.nth(0).click();
  await pills.nth(1).click();
  await expect(page.getByTestId('lineage-tray')).toHaveCount(2);
  await expect(pills.nth(0)).toHaveAttribute('aria-expanded', 'true');
  await expect(pills.nth(1)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.lineage-tray .relation-row').first()).toBeVisible();
  await pills.nth(0).click();
  await expect(page.getByTestId('lineage-tray')).toHaveCount(1);
});

test('root pages group calls through several children into one row with a via note', async ({ page }) => {
  const EXTERNAL = 'billing.RestAPI.billingApi';
  let viaNames = [];
  await page.route('**/api/cluster?*', async route => {
    const response = await route.fetch();
    const cluster = await response.json();
    if (cluster.root?.id === MODEL) {
      const children = cluster.descendants.filter((node, index, all) => all.findIndex(other => other.id.split('.').pop() === node.id.split('.').pop()) === index);
      viaNames = children.slice(0, 2).map(child => child.id.split('.').pop());
      for (const child of children.slice(0, 2)) {
        cluster.edges.push({ id: `${child.id}__calls__${EXTERNAL}`, from: child.id, to: EXTERNAL, type: 'calls', state: 'proposed', stability: 'unstable' });
      }
    }
    await route.fulfill({ response, json: cluster });
  });
  await page.goto(`/#/node?id=${MODEL}`);
  const rows = page.getByTestId('edge-row');
  if (await rows.count() === 0) await page.locator('.connections-card .card-head').click();
  const grouped = rows.filter({ hasText: 'billingApi' });
  await expect(grouped).toHaveCount(1);
  await expect(grouped).toContainText('via');
  expect(viaNames).toHaveLength(2);
  for (const name of viaNames) await expect(grouped).toContainText(name);
});

test('connection action icons stay on the row at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`/#/node?id=${MODEL}`);
  const rows = page.getByTestId('edge-row');
  if (await rows.count() === 0) await page.locator('.connections-card .card-head').click();
  const row = rows.first();
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  const actions = await row.locator('.relation-actions').boundingBox();
  expect(actions.x + actions.width).toBeLessThanOrEqual(box.x + box.width + 1);
});
