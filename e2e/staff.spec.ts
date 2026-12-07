import "dotenv/config";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";
import { once } from "node:events";

const prisma = new PrismaClient();
const password = "Password123!";

interface Fixture {
  suffix: string;
  tableId: string;
  tableToken: string;
  tableNumber: string;
  categoryId: string;
  menuItemId: string;
  itemName: string;
}

async function staffToken(email: string): Promise<string> {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is required for E2E staff tokens");
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    secret,
    { expiresIn: "12h", jwtid: randomUUID() }
  );
}

async function createFixture(): Promise<Fixture> {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const itemName = `E2E Staff dish ${suffix}`;
  const category = await prisma.menuCategory.create({
    data: { name: `E2E Staff category ${suffix}`, sortOrder: 998 },
  });
  const item = await prisma.menuItem.create({
    data: { categoryId: category.id, name: itemName, priceMinor: 25000, isAvailable: true },
  });
  const token = `e2e-staff-${suffix}`;
  const table = await prisma.cafeTable.create({
    data: { number: `S${suffix}`, qrToken: token, seats: 2 },
  });
  return {
    suffix,
    tableId: table.id,
    tableToken: token,
    tableNumber: table.number,
    categoryId: category.id,
    menuItemId: item.id,
    itemName,
  };
}

async function deleteFixture(fixture: Fixture): Promise<void> {
  const sessions = await prisma.diningSession.findMany({
    where: { tableId: fixture.tableId },
    select: { id: true },
  });
  const sessionIds = sessions.map((session) => session.id);
  const orders = await prisma.order.findMany({
    where: { tableId: fixture.tableId },
    select: { id: true },
  });
  const orderIds = orders.map((order) => order.id);
  const bills = await prisma.bill.findMany({
    where: { tableId: fixture.tableId },
    select: { id: true },
  });
  const billIds = bills.map((bill) => bill.id);
  await prisma.payment.deleteMany({ where: { billId: { in: billIds } } });
  await prisma.billLineItem.deleteMany({ where: { billId: { in: billIds } } });
  await prisma.bill.deleteMany({ where: { tableId: fixture.tableId } });
  await prisma.orderItemEvent.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderItemAddon.deleteMany({ where: { orderItem: { orderId: { in: orderIds } } } });
  await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { tableId: fixture.tableId } });
  await prisma.idempotencyKey.deleteMany({ where: { sessionId: { in: sessionIds } } });
  await prisma.assistanceRequest.deleteMany({ where: { tableId: fixture.tableId } });
  await prisma.diningSession.deleteMany({ where: { tableId: fixture.tableId } });
  await prisma.auditLog.deleteMany({
    where: {
      entityId: {
        in: [fixture.tableId, fixture.categoryId, fixture.menuItemId, ...sessionIds, ...orderIds, ...billIds],
      },
    },
  });
  await prisma.cafeTable.delete({ where: { id: fixture.tableId } });
  await prisma.menuItem.delete({ where: { id: fixture.menuItemId } });
  await prisma.menuCategory.delete({ where: { id: fixture.categoryId } });
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function customerToken(request: APIRequestContext, fixture: Fixture): Promise<string> {
  const session = await prisma.diningSession.findFirstOrThrow({ where: { tableId: fixture.tableId, status: "ACTIVE" } });
  const access = await request.get("/api/staff/sessions/" + session.id + "/visit-code", {
    headers: { Authorization: "Bearer " + await staffToken("admin@cafe.local") },
  });
  expect(access.ok()).toBeTruthy();
  const joined = await request.post("/api/public/tables/" + fixture.tableToken + "/session", { data: await access.json() });
  expect(joined.ok()).toBeTruthy();
  return (await joined.json()).sessionToken as string;
}

async function placeOrder(request: APIRequestContext, fixture: Fixture, sessionToken: string): Promise<void> {
  const response = await request.post("/api/public/orders", {
    headers: { "x-session-token": sessionToken },
    data: {
      idempotencyKey: `e2e-staff-${fixture.suffix}`,
      items: [{ menuItemId: fixture.menuItemId, quantity: 1, expectedUnitPriceMinor: 25000 }],
    },
  });
  expect(response.ok()).toBeTruthy();
}

async function orderedItemId(fixture: Fixture): Promise<string> {
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order: { tableId: fixture.tableId } } });
  return item.id;
}

test.afterAll(async () => {
  await prisma.$disconnect();
});

test.describe("staff surfaces", () => {
  let fixture: Fixture;

  test.beforeEach(async () => {
    fixture = await createFixture();
  });

  test.afterEach(async () => {
    await deleteFixture(fixture);
  });

  test("kitchen advances one dish from queued to ready", async ({ page, request }) => {
    test.setTimeout(90_000);
    const admin = await staffToken("admin@cafe.local");
    const opened = await request.post(`/api/staff/tables/${fixture.tableId}/sessions`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    expect(opened.ok()).toBeTruthy();
    await placeOrder(request, fixture, await customerToken(request, fixture));

    await signIn(page, "chef@cafe.local");
    await expect(page).toHaveURL(/\/kitchen$/);
    const card = page.locator(".card").filter({ hasText: `Table ${fixture.tableNumber}` });
    await expect(card).toBeVisible();
    await expect(card.getByText(fixture.itemName)).toBeVisible();
    await page.getByRole("button", { name: "All active" }).click();

    await card.getByRole("button", { name: "Start preparing" }).click();
    await expect(card.getByRole("button", { name: "Mark ready" })).toBeVisible();
    await card.getByRole("button", { name: "Mark ready" }).click();
    await expect(card.getByText("Waiting for pickup")).toBeVisible();
    await expect(card.getByRole("button", { name: "Start preparing" })).toHaveCount(0);

    await expect
      .poll(async () => (await prisma.orderItem.findUniqueOrThrow({ where: { id: await orderedItemId(fixture) } })).status)
      .toBe("READY");
  });

  test("waiter opens a visit, shares its code, serves a dish, and closes a paid session", async ({ page, request }) => {
    test.setTimeout(120_000);

    // A phone opening the Wi-Fi address over HTTP has no crypto.randomUUID().
    await page.addInitScript(() => {
      Object.defineProperty(window.crypto, "randomUUID", { value: undefined });
    });
    await signIn(page, "waiter@cafe.local");
    await expect(page).toHaveURL(/\/waiter$/);
    const tableCard = page.locator("button.card").filter({ hasText: `Table ${fixture.tableNumber}` });
    await tableCard.click();
    const sheet = page.getByRole("dialog", { name: `Table ${fixture.tableNumber}` });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Open session", exact: true }).click();
    await expect(sheet.getByText("Guest visit code")).toBeVisible();
    const sessionId = (await prisma.diningSession.findFirstOrThrow({ where: { tableId: fixture.tableId, status: "ACTIVE" } })).id;
    await expect
      .poll(async () => (await prisma.diningSession.findUniqueOrThrow({ where: { id: sessionId } })).status)
      .toBe("ACTIVE");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    await placeOrder(request, fixture, await customerToken(request, fixture));
    const chef = await staffToken("chef@cafe.local");
    const itemId = await orderedItemId(fixture);
    for (const status of ["PREPARING", "READY"]) {
      const changed = await request.patch(`/api/staff/order-items/${itemId}/status`, {
        headers: { Authorization: `Bearer ${chef}` },
        data: { status },
      });
      expect(changed.ok()).toBeTruthy();
    }

    await page.getByRole("button", { name: "Refresh dashboard" }).click();
    const readyCard = page.locator(".card").filter({ hasText: fixture.itemName });
    await expect(readyCard).toBeVisible();
    await readyCard.getByRole("button", { name: "Served" }).click();
    await expect
      .poll(async () => (await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } })).status)
      .toBe("SERVED");

    await tableCard.click();
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Generate bill" }).click();
    const bill = sheet.locator(".card").filter({ has: page.getByText("Bill", { exact: true }) });
    await expect(bill.getByText("Total", { exact: true })).toBeVisible();
    await expect(bill.getByText(fixture.itemName)).toBeVisible();

    await sheet.getByRole("button", { name: "Close session" }).click();
    await expect(sheet.getByRole("alert")).toContainText("Cannot close session while an unpaid bill exists");
    await page.route("**/api/staff/payments", async (route) => {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    }, { times: 1 });
    await sheet.getByRole("button", { name: "Cash", exact: true }).click();
    await expect(page.getByRole("button", { name: "Retry payment" })).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Retry payment" }).click();
    await expect(page.getByRole("button", { name: "Retry payment" })).toHaveCount(0);
    await tableCard.click();
    expect(await prisma.payment.count({ where: { bill: { sessionId } } })).toBe(1);
    await expect(bill).toBeHidden();
    await expect(sheet).toBeVisible();
    await expect
      .poll(async () => (await prisma.bill.findFirstOrThrow({ where: { tableId: fixture.tableId } })).status)
      .toBe("PAID");

    await sheet.getByRole("button", { name: "Close session" }).click();
    await expect(sheet).toBeHidden();
    await expect
      .poll(async () => (await prisma.diningSession.findUniqueOrThrow({ where: { id: sessionId } })).status)
      .toBe("CLOSED");
  });

  test("sign-out disconnects the current staff session and preserves a second session", async ({ request, baseURL }) => {
    const [token, peerToken] = await Promise.all([staffToken("waiter@cafe.local"), staffToken("waiter@cafe.local")]);
    const first = io(baseURL!, { auth: { token }, autoConnect: false, reconnection: false });
    const peer = io(baseURL!, { auth: { token: peerToken }, autoConnect: false, reconnection: false });
    const deadline = AbortSignal.timeout(10000);
    try {
      const connect = Promise.all([once(first, "connect", { signal: deadline }), once(peer, "connect", { signal: deadline })]);
      first.connect();
      peer.connect();
      await connect;
      const disconnected = once(first, "disconnect", { signal: deadline });
      const signedOut = await request.post("/api/auth/logout", { headers: { Authorization: "Bearer " + token } });
      expect(signedOut.ok()).toBeTruthy();
      await disconnected;
      expect(peer.connected).toBe(true);
      expect((await request.get("/api/auth/me", { headers: { Authorization: "Bearer " + token } })).status()).toBe(401);
      const opened = once(peer, "session.opened", { signal: deadline });
      const visit = await request.post("/api/staff/tables/" + fixture.tableId + "/sessions", {
        headers: { Authorization: "Bearer " + peerToken },
      });
      expect(visit.status()).toBe(201);
      expect((await opened)[0]).toMatchObject({ sessionId: (await visit.json()).session.id });
    } finally {
      first.disconnect();
      peer.disconnect();
    }
  });

  test("deactivating a staff account disconnects its active socket", async ({ request, baseURL }) => {
    const admin = await staffToken("admin@cafe.local");
    const headers = { Authorization: "Bearer " + admin };
    const email = "e2e-revoked-" + fixture.suffix + "@test.local";
    const created = await request.post("/api/staff/admin/users", {
      headers, data: { email, name: "Temporary waiter", role: "WAITER", password },
    });
    expect(created.status()).toBe(201);
    const { user } = await created.json();
    const staff = io(baseURL!, { auth: { token: await staffToken(email) }, autoConnect: false, reconnection: false });
    const signal = AbortSignal.timeout(10000);
    try {
      const connected = once(staff, "connect", { signal });
      staff.connect();
      await connected;
      const disconnected = once(staff, "disconnect", { signal });
      const updated = await request.patch("/api/staff/admin/users/" + user.id, { headers, data: { isActive: false } });
      expect(updated.status()).toBe(200);
      await disconnected;
    } finally {
      staff.disconnect();
      await prisma.auditLog.deleteMany({ where: { entityType: "User", entityId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  test("admin marks a dish 86 and saves café settings", async ({ page }) => {
    test.setTimeout(90_000);
    const original = await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } });
    try {
      await signIn(page, "admin@cafe.local");
      await expect(page).toHaveURL(/\/admin$/);
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      const row = page.getByText(fixture.itemName, { exact: true }).locator("xpath=../..");
      await row.getByRole("button", { name: "86 this item" }).click();
      await expect(row.getByRole("button", { name: "Make available" })).toBeVisible();
      await expect
        .poll(async () => (await prisma.menuItem.findUniqueOrThrow({ where: { id: fixture.menuItemId } })).isAvailable)
        .toBe(false);

      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const cafeName = `E2E Café ${fixture.suffix}`;
      await page.getByLabel("Café name").fill(cafeName);
      await page.getByLabel("Tax in basis points").fill("550");
      await page.getByRole("button", { name: "Save settings" }).click();
      await expect(page.getByText(/Tax: 5\.5%/)).toBeVisible();
      await expect
        .poll(async () => (await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } })).taxRateBps)
        .toBe(550);
      const saved = await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } });
      expect(saved.cafeName).toBe(cafeName);
    } finally {
      await prisma.settings.update({
        where: { id: "singleton" },
        data: {
          cafeName: original.cafeName,
          currency: original.currency,
          taxRateBps: original.taxRateBps,
          serviceChargeBps: original.serviceChargeBps,
          roundingEnabled: original.roundingEnabled,
          upiId: original.upiId,
        },
      });
    }
  });

  test("waiter is denied the admin console", async ({ page, request }) => {
    test.setTimeout(60_000);
    await signIn(page, "waiter@cafe.local");
    const token = await page.evaluate(() => localStorage.getItem("cafe_token"));
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();

    const response = await request.get("/api/staff/admin/settings", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status()).toBe(403);
  });

  test("waiter resolves an assistance request from the dashboard", async ({ page, request }) => {
    test.setTimeout(90_000);
    const admin = await staffToken("admin@cafe.local");
    const opened = await request.post(`/api/staff/tables/${fixture.tableId}/sessions`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    expect(opened.ok()).toBeTruthy();
    const sessionId = ((await opened.json()).session as { id: string }).id;
    const message = `Need help ${fixture.suffix}`;
    const help = await request.post(`/api/public/sessions/${sessionId}/assistance`, {
      headers: { "x-session-token": await customerToken(request, fixture) },
      data: { message },
    });
    expect(help.ok()).toBeTruthy();
    const requestId = ((await help.json()).request as { id: string }).id;

    await signIn(page, "waiter@cafe.local");
    const banner = page.getByText(`Assistance — Table ${fixture.tableNumber}`).locator("../..");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(message);
    await banner.getByRole("button", { name: "Resolve" }).click();
    await expect(banner).toBeHidden();
    await expect
      .poll(async () => (await prisma.assistanceRequest.findUniqueOrThrow({ where: { id: requestId } })).status)
      .toBe("RESOLVED");
  });

  test("admin filters the audit log by action and actor", async ({ page, request }) => {
    test.setTimeout(90_000);
    const admin = await staffToken("admin@cafe.local");
    const waiter = await staffToken("waiter@cafe.local");
    const tempEmail = `e2e-audit-${fixture.suffix}@test.local`;
    let tempUserId: string | undefined;
    try {
      const created = await request.post("/api/staff/admin/users", {
        headers: { Authorization: `Bearer ${admin}` },
        data: { name: "E2E Audit", email: tempEmail, password, role: "WAITER" },
      });
      expect(created.ok()).toBeTruthy();
      tempUserId = ((await created.json()).user as { id: string }).id;
      const tempUserToken = await staffToken(tempEmail);
      const openedByTempUser = await request.post(`/api/staff/tables/${fixture.tableId}/sessions`, {
        headers: { Authorization: `Bearer ${tempUserToken}` },
      });
      expect(openedByTempUser.ok()).toBeTruthy();
      const tempSessionId = ((await openedByTempUser.json()).session as { id: string }).id;
      const closedByTempUser = await request.post(`/api/staff/sessions/${tempSessionId}/close`, {
        headers: { Authorization: `Bearer ${tempUserToken}` },
        data: {},
      });
      expect(closedByTempUser.ok()).toBeTruthy();
      const opened = await request.post(`/api/staff/tables/${fixture.tableId}/sessions`, {
        headers: { Authorization: `Bearer ${waiter}` },
      });
      expect(opened.ok()).toBeTruthy();

      await signIn(page, "admin@cafe.local");
      await page.getByRole("button", { name: "Audit", exact: true }).click();
      const tempRow = page
        .getByText("SESSION_OPENED", { exact: true })
        .locator("..")
        .filter({ hasText: tempEmail })
        .first();
      await expect(tempRow).toContainText("SESSION_OPENED");

      await page.getByLabel("Filter by action").fill("USER_CREATED");
      await expect(tempRow).toBeHidden();
      await expect(page.getByText("USER_CREATED", { exact: true }).first()).toBeVisible();

      await page.getByLabel("Filter by action").fill("");
      await page.getByLabel("Filter by actor").fill("waiter@cafe.local");
      await expect(tempRow).toBeHidden();
      await expect(page.getByText("SESSION_OPENED", { exact: true }).first()).toBeVisible();

      await page.getByLabel("Filter by actor").fill("");
      await page.getByLabel("Filter by action").fill("NO_SUCH_ACTION");
      await expect(page.getByText(/no matching activity/i)).toBeVisible();
    } finally {
      if (tempUserId) {
        await prisma.auditLog.deleteMany({
          where: { OR: [{ entityId: tempUserId }, { actorId: tempUserId }] },
        });
        await prisma.diningSession.updateMany({ where: { openedBy: tempUserId }, data: { openedBy: null } });
        await prisma.user.delete({ where: { id: tempUserId } });
      }
    }
  });
});
