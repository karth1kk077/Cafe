import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const suffix = Date.now().toString(36);
const tableNumber = `E2E-${suffix}`;
const itemName = `E2E Espresso ${suffix}`;
const adminEmail = `e2e-admin-${suffix}@test.local`;

let tableId: string;
let tableToken: string;
let categoryId: string;
let menuItemId: string;
let staffUserId: string;

test.beforeAll(async () => {
  const category = await prisma.menuCategory.create({
    data: { name: `E2E Category ${suffix}`, sortOrder: 999 },
  });
  categoryId = category.id;
  const item = await prisma.menuItem.create({
    data: {
      categoryId: category.id,
      name: itemName,
      description: "Created by the Playwright happy-path test",
      priceMinor: 12000,
      isAvailable: true,
    },
  });
  menuItemId = item.id;

  const token = `e2e-${suffix}-${Math.random().toString(36).slice(2)}`;
  const table = await prisma.cafeTable.create({
    data: { number: tableNumber, qrToken: token, seats: 2 },
  });
  tableId = table.id;
  tableToken = token;

  const bcrypt = (await import("bcryptjs")).default;
  const staff = await prisma.user.create({
    data: {
      email: adminEmail,
      name: "E2E Admin",
      role: "ADMIN",
      passwordHash: await bcrypt.hash("Password123!", 12),
    },
  });
  staffUserId = staff.id;
});

test.afterAll(async () => {
  try {
    const sessions = await prisma.diningSession.findMany({
      where: { tableId },
      select: { id: true },
    });
    const sessionIds = sessions.map((s) => s.id);
    const bills = await prisma.bill.findMany({ where: { tableId }, select: { id: true } });
    const billIds = bills.map((b) => b.id);
    await prisma.payment.deleteMany({ where: { billId: { in: billIds } } });
    await prisma.billLineItem.deleteMany({ where: { billId: { in: billIds } } });
    await prisma.bill.deleteMany({ where: { tableId } });
    const orders = await prisma.order.findMany({ where: { tableId }, select: { id: true } });
    const orderIds = orders.map((o) => o.id);
    await prisma.orderItemEvent.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderItemAddon.deleteMany({ where: { orderItem: { orderId: { in: orderIds } } } });
    await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { tableId } });
    await prisma.idempotencyKey.deleteMany({ where: { sessionId: { in: sessionIds } } });
    await prisma.assistanceRequest.deleteMany({ where: { tableId } });
    await prisma.diningSession.deleteMany({ where: { tableId } });
    await prisma.user.delete({ where: { id: staffUserId } });
    await prisma.cafeTable.delete({ where: { id: tableId } });
    await prisma.menuItem.delete({ where: { id: menuItemId } });
    await prisma.menuCategory.delete({ where: { id: categoryId } });
  } finally {
    await prisma.$disconnect();
  }
});

test("customer scans QR, orders in one tap, and tracks the order at 360px", async ({ page, request, browser }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/t/${tableToken}`);

  const menu = page.frameLocator('iframe[title="Café food ordering menu"]');
  await expect(menu.getByRole("heading", { name: "MENU", exact: true })).toBeVisible();
  await expect(menu.getByText("9:41", { exact: true })).toHaveCount(0);
  await expect(menu.locator("footer")).toHaveCount(0);
  await expect(menu.getByRole("button", { name: "Orders & bill" })).toHaveCount(0);
  const initialTable = await request.get("/api/public/tables/" + tableToken);
  expect(await initialTable.json()).toEqual({ table: { number: tableNumber } });

  // The imported menu keeps the design's first card, photo and category order.
  await expect(menu.locator("#food-grid article").first().getByRole("heading")).toHaveText("Spanish Latte");
  await expect(menu.locator("#food-grid article").first().locator("img")).toHaveAttribute("src", "/menu-photos/spanish-latte.jpg");
  const wheel = menu.getByRole("group", { name: "Menu categories" });
  await wheel.getByRole("button", { name: "All", exact: true, pressed: true }).first().press("ArrowRight");
  await expect(wheel.getByRole("button", { name: "Snacks", exact: true, pressed: true }).first()).toBeFocused();
  await expect(menu.getByRole("heading", { name: itemName })).toBeHidden();
  await wheel.getByRole("button", { name: "Snacks", exact: true, pressed: true }).first().press("ArrowLeft");
  await expect(menu.getByRole("heading", { name: itemName })).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);

  // One-tap add for a dish with no variants or add-ons.
  await menu.getByRole("button", { name: "Add Spanish Latte to order", exact: true }).click();
  await menu.getByRole("button", { name: `Add ${itemName} to order` }).click();
  const reviewOrder = menu.getByRole("button", { name: "Review order, 2 items" });
  await expect(reviewOrder).toBeVisible();

  // Cart survives a reload (phone browsers suspend tabs aggressively).
  await page.reload();
  await expect(reviewOrder).toBeVisible();

  await reviewOrder.click();
  await expect(page.getByRole("dialog", { name: "Your order" })).toBeVisible();

  const login = await request.post("/api/auth/login", { data: { email: adminEmail, password: "Password123!" } });
  expect(login.ok()).toBeTruthy();
  const headers = { Authorization: "Bearer " + (await login.json()).token };
  const opened = await request.post("/api/staff/tables/" + tableId + "/sessions", { headers });
  expect(opened.ok()).toBeTruthy();
  const openedSession = (await opened.json()).session;
  const access = await request.get("/api/staff/sessions/" + openedSession.id + "/visit-code", { headers });
  expect(access.ok()).toBeTruthy();
  const { visitCode } = await access.json();
  expect(visitCode).toMatch(/^\d{4}$/);
  const visitInput = page.getByLabel("Visit code from your waiter");
  await expect(visitInput).toHaveAttribute("inputmode", "numeric");
  await visitInput.focus();
  // Desktop Chromium does not open a software keyboard. Simulate its viewport resize.
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, value: 430 });
    viewport.dispatchEvent(new Event("resize"));
  });
  const sheet = page.getByRole("dialog", { name: "Your order" });
  await expect.poll(async () => (await sheet.boundingBox())!.height).toBeLessThanOrEqual(430);
  await visitInput.pressSequentially(visitCode);
  await expect(visitInput).toBeFocused();
  await expect(visitInput).toHaveValue(visitCode);
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
  await page.getByRole("button", { name: "Join visit" }).click();
  await expect(page.getByRole("button", { name: /Place order/i })).toBeEnabled();

  // Confirm the updated menu price before submitting the order.
  await prisma.menuItem.update({ where: { id: menuItemId }, data: { priceMinor: 13000 } });
  await page.getByRole("button", { name: /Place order/i }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Review the updated cart");
  await expect(page.getByRole("dialog").getByText("₹130.00", { exact: true })).toBeVisible();
  expect(await prisma.order.count({ where: { tableId } })).toBe(0);

  // Commit the order, then simulate losing the response.
  await page.route("**/api/public/orders", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await page.getByRole("button", { name: /Place order/i }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();

  await page.reload();
  await expect(menu.getByRole("button", { name: "Add Spanish Latte to order", exact: true })).toBeDisabled();
  await reviewOrder.click();
  await page.getByRole("button", { name: /Retry order/i }).click();
  await expect(page.getByText(/Order placed/i)).toBeVisible({ timeout: 15_000 });

  // The order is attached to the waiter-opened visit.
  const session = await prisma.diningSession.findFirstOrThrow({
    where: { tableId, status: "ACTIVE" },
    include: { orders: { include: { items: { include: { menuItem: true } } } } },
  });
  expect(session.orders).toHaveLength(1);
  expect(session.orders[0].items.map((item) => item.menuItem.name)).toEqual(
    expect.arrayContaining(["Spanish Latte", itemName])
  );

  const join = await request.post("/api/public/tables/" + tableToken + "/session", { data: { visitCode } });
  expect(join.ok()).toBeTruthy();
  expect((await join.json()).session.id).toBe(session.id);

  const secondDevice = await browser.newContext();
  const secondPage = await secondDevice.newPage();
  await secondPage.goto(`/t/${tableToken}`);
  await expect(secondPage.frameLocator('iframe[title="Café food ordering menu"]')
    .getByRole("heading", { name: "MENU", exact: true })).toBeVisible();
  await secondDevice.close();

  // Tracking screen shows the live stepper and the running bill.
  await expect(menu.locator("#menu-koi canvas")).toHaveCount(8);
  await menu.getByRole("button", { name: "Review order", exact: true }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Track orders" }).click();
  await expect(page).toHaveURL(new RegExp(`/t/${tableToken}/orders`));
  await expect(page.getByRole("heading", { name: "Your order" })).toBeVisible();
  await expect(page.getByText(itemName).first()).toBeVisible();
  await expect(page.getByText("Ordered", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Running total" })).toBeVisible();
  await expect(page.locator(".tracking-koi canvas")).toHaveCount(8);
  const koiToggle = page.getByRole("button", { name: "Animate koi" });
  await expect(koiToggle).toHaveAttribute("aria-pressed", "true");
  await koiToggle.click();
  await expect(koiToggle).toHaveAttribute("aria-pressed", "false");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(koiToggle).toBeHidden();

  // Staff status changes reach the customer over the socket and announce once.
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order: { tableId }, menuItemId } });

  for (const status of ["PREPARING", "READY"]) {
    const res = await request.patch(`/api/staff/order-items/${item.id}/status`, {
      data: { status },
      headers,
    });
    expect(res.ok()).toBeTruthy();
  }
  await expect(page.getByText(`${itemName} is ready`)).toBeVisible({ timeout: 15_000 });

  const served = await request.patch(`/api/staff/order-items/${item.id}/status`, {
    data: { status: "SERVED" },
    headers,
  });
  expect(served.ok()).toBeTruthy();
  await expect(page.getByText(`${itemName} was served`)).toBeVisible({ timeout: 15_000 });

  const ordersOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(ordersOverflow).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: /Request bill/i }).click();
  await expect(page.getByText(/Bill requested\. A team member will be with you/i)).toBeVisible({ timeout: 15_000 });

  // A bad QR gets a friendly recovery screen, not a blank page.
  const invalidPage = await browser.newPage();
  await invalidPage.goto("/t/definitely-not-a-table");
  await expect(invalidPage.getByRole("heading", { name: /open this table/i })).toBeVisible();
  await invalidPage.close();
});
