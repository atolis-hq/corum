const { test, expect } = require('@playwright/test');

const model = 'orders.DomainModel.order';
const url = id => `/#/main/node?id=${encodeURIComponent(id)}`;

test('an operation page is scoped to the operation', async ({ page }) => {
  await page.goto(url(`${model}.operations.place`));
  await expect(page.getByRole('heading', { name: 'place', exact: true })).toBeVisible();
  const crumbs = page.getByTestId('node-breadcrumb');
  await expect(crumbs).toContainText('operations');
  // Only what touches the operation: the endpoint calling it and the event it produces.
  await page.locator('.connections-card .card-head').click();
  const rows = page.getByTestId('edge-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'create-order' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'order-placed' })).toHaveCount(1);
  // The far end of each edge is resolved, so it shows its template.
  await expect(rows.first().locator('.tag').nth(1)).not.toHaveText('?');
  // Siblings and the owner's schemas are not on this page.
  await expect(page.getByText('Mark the order as fully completed')).toHaveCount(0);
  await expect(page.getByText('Structure of the order aggregate')).toHaveCount(0);
  // The breadcrumb leads back to the owner.
  await crumbs.getByRole('link', { name: 'order', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'order', exact: true })).toBeVisible();
});

test('a field page shows the field and its links, not its siblings', async ({ page }) => {
  await page.goto(url(`${model}.schemas.order.fields.customerId`));
  await expect(page.getByRole('heading', { name: 'customerId', exact: true })).toBeVisible();
  const fieldRows = page.locator('.field-row').filter({ hasNot: page.locator('.field-row-head') });
  await expect(fieldRows.filter({ hasText: 'customerId' }).first()).toBeVisible();
  await expect(fieldRows.filter({ hasText: 'totalAmount' })).toHaveCount(0);
});

test('a field that uses an enum from the same model shows that enum', async ({ page }) => {
  await page.goto(url(`${model}.schemas.order.fields.status`));
  await expect(page.getByRole('heading', { name: 'status', exact: true })).toBeVisible();
  await expect(page.locator('.field-row').filter({ hasText: 'order-status' }).first()).toBeVisible();
});

test('a root page keeps the whole cluster and links owned items to their own pages', async ({ page }) => {
  await page.goto(url(model));
  await expect(page.getByRole('heading', { name: 'order', exact: true })).toBeVisible();
  await expect(page.getByTestId('node-breadcrumb')).toHaveCount(0);
  await expect(page.getByText('Mark the order as fully completed')).toBeVisible();
  // Owned items go to their own page rather than an in-page anchor.
  await page.locator('.shared-head').getByRole('link', { name: 'place', exact: true }).click();
  await expect(page).toHaveURL(/operations\.place/);
  await expect(page.getByRole('heading', { name: 'place', exact: true })).toBeVisible();
});
