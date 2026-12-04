import { matchesVisitCode, visitCodeFor } from "../lib/customerSession.js";
import { prisma } from "../lib/prisma.js";
import { config } from "../config/index.js";
import { ConflictError, NotFoundError, SessionClosedError, UnauthorizedError } from "../lib/errors.js";
import type { SessionStatus } from "@prisma/client";

const ACTIVE_STATUSES: SessionStatus[] = [
  "PENDING",
  "ACTIVE",
  "BILL_REQUESTED",
  "PAYMENT_PENDING",
];

// Legacy customer-opened sessions still use this actor for idle cleanup.
export const SELF_SERVICE_EMAIL = "system+self-service@cafe.local";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// Writers that change both rows acquire the table before the session.
// The table lock still allows order inserts to check their table foreign key.
export async function lockSessionAndTable(tx: Tx, sessionId: string) {
  await tx.$queryRaw`
    SELECT t.id FROM "CafeTable" t
    JOIN "DiningSession" s ON s."tableId" = t.id
    WHERE s.id = ${sessionId}::uuid
    FOR NO KEY UPDATE OF t
  `;
  await tx.$queryRaw`SELECT id FROM "DiningSession" WHERE id = ${sessionId}::uuid FOR UPDATE`;
}

const unsettledItemStatuses = ["QUEUED", "PREPARING", "READY"] as const;

export function unresolvedItems() {
  return { status: { in: [...unsettledItemStatuses] } };
}

export function ordersWithoutPaidBill() {
  return { billItems: { none: { bill: { status: "PAID" as const } } } };
}

export interface Actor {
  id: string;
  role: string;
}

/** Waiter confirmation of a customer-requested PENDING session. */
export async function confirmSession(sessionId: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    await lockSessionAndTable(tx, sessionId);
    const session = await tx.diningSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError("Session not found");
    if (session.status === "CLOSED") throw new ConflictError("Session is closed", "SESSION_CLOSED");
    if (session.status !== "PENDING") return session;

    const updated = await tx.diningSession.update({
      where: { id: sessionId },
      data: { status: "ACTIVE", openedBy: actor.id },
    });
    await tx.cafeTable.update({ where: { id: session.tableId }, data: { status: "OCCUPIED" } });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: "SESSION_CONFIRMED",
        entityType: "DiningSession",
        entityId: session.id,
        metadata: { tableId: session.tableId },
      },
    });
    return updated;
  });
}

export async function openSession(tableId: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CafeTable" WHERE id = ${tableId}::uuid FOR NO KEY UPDATE`;
    const table = await tx.cafeTable.findUnique({ where: { id: tableId } });
    if (!table || !table.isActive) throw new NotFoundError("Table not found");

    const existing = await tx.diningSession.findFirst({
      where: { tableId, status: { in: ACTIVE_STATUSES } },
    });
    if (existing) throw new ConflictError("Table already has an active session", "SESSION_EXISTS");

    const session = await tx.diningSession.create({
      data: { tableId, openedBy: actor.id, status: "ACTIVE" },
    });
    await tx.cafeTable.update({ where: { id: tableId }, data: { status: "OCCUPIED" } });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: "SESSION_OPENED",
        entityType: "DiningSession",
        entityId: session.id,
        metadata: { tableId },
      },
    });
    return session;
  });
}

export async function getStaffVisitCode(sessionId: string) {
  const session = await prisma.diningSession.findUnique({
    where: { id: sessionId, status: "ACTIVE", table: { isActive: true } },
    select: { id: true },
  });
  if (!session) throw new NotFoundError("Active visit not found");
  return visitCodeFor(session.id);
}

export async function joinVisit(tableCode: string, visitCode: string) {
  return prisma.$transaction(async (tx) => {
    const [session] = await tx.$queryRaw<Array<{ id: string; tableId: string; status: "ACTIVE" }>>`
      SELECT s.id, s."tableId", s.status FROM "DiningSession" s
      JOIN "CafeTable" t ON t.id = s."tableId"
      WHERE t."qrToken" = ${tableCode} AND t."isActive" AND s.status = 'ACTIVE'
      FOR SHARE OF s
    `;
    if (!session || !matchesVisitCode(session.id, visitCode)) {
      throw new UnauthorizedError("The visit code does not match an open visit at this table");
    }
    return session;
  });
}

/**
 * Close customer-opened sessions that have had no orders for the configured
 * idle window. A QR peek (or a bot following a link preview) therefore cannot
 * leave a table OCCUPIED indefinitely. Re-checks the session under a row lock
 * so an order that lands mid-sweep is never discarded.
 */
export async function closeIdleCustomerSessions(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - config.CUSTOMER_SESSION_IDLE_TIMEOUT_MS);
  const systemUser = await prisma.user.findUnique({
    where: { email: SELF_SERVICE_EMAIL },
    select: { id: true },
  });
  if (!systemUser) return 0;

  const candidates = await prisma.diningSession.findMany({
    where: {
      status: "ACTIVE",
      openedBy: systemUser.id,
      openedAt: { lt: cutoff },
      orders: { none: {} },
    },
    select: { id: true, tableId: true },
  });

  let closed = 0;
  for (const candidate of candidates) {
    const didClose = await prisma.$transaction(async (tx) => {
      await lockSessionAndTable(tx, candidate.id);
      const session = await tx.diningSession.findUnique({ where: { id: candidate.id } });
      if (!session || session.status !== "ACTIVE") return false;
      if (new Date(session.openedAt) >= cutoff) return false;
      const orderCount = await tx.order.count({ where: { sessionId: candidate.id } });
      if (orderCount > 0) return false;

      await tx.diningSession.update({
        where: { id: candidate.id },
        data: { status: "CLOSED", closedAt: now },
      });
      await tx.cafeTable.update({ where: { id: candidate.tableId }, data: { status: "AVAILABLE" } });
      await tx.auditLog.create({
        data: {
          actorId: systemUser.id,
          action: "SESSION_AUTO_CLOSED",
          entityType: "DiningSession",
          entityId: candidate.id,
          metadata: { tableId: candidate.tableId, reason: "idle_no_orders" },
        },
      });
      return true;
    });
    if (didClose) closed += 1;
  }
  return closed;
}

export async function requestBill(sessionId: string) {
  return prisma.$transaction(async (tx) => {
    await lockSessionAndTable(tx, sessionId);
    const session = await tx.diningSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError("Session not found");
    if (session.status === "CLOSED") throw new SessionClosedError();
    if (session.status === "BILL_REQUESTED" || session.status === "PAYMENT_PENDING") return session;
    const updated = await tx.diningSession.update({
      where: { id: sessionId },
      data: { status: "BILL_REQUESTED" },
    });
    await tx.cafeTable.update({ where: { id: session.tableId }, data: { status: "BILL_REQUESTED" } });
    return updated;
  });
}

export async function closeSession(sessionId: string, actor: Actor, reason?: string) {
  return prisma.$transaction(async (tx) => {
    await lockSessionAndTable(tx, sessionId);
    const session = await tx.diningSession.findUnique({
      where: { id: sessionId },
      include: { bills: true },
    });
    if (!session) throw new NotFoundError("Session not found");
    if (session.status === "CLOSED") throw new ConflictError("Session already closed");

    const unpaidBill = session.bills.find((b) => b.status !== "PAID" && b.status !== "VOID");
    if (unpaidBill) {
      throw new ConflictError(
        "Cannot close session while an unpaid bill exists",
        "UNPAID_BALANCE"
      );
    }

    const activeItems = await tx.orderItem.count({
      where: { order: { sessionId }, ...unresolvedItems() },
    });
    if (activeItems > 0) {
      throw new ConflictError(
        "Cannot close session with unresolved orders",
        "UNRESOLVED_ORDERS"
      );
    }

    const unbilledOrder = await tx.order.findFirst({
      where: { sessionId, ...ordersWithoutPaidBill(), items: { some: { status: "SERVED" } } },
      select: { id: true },
    });
    if (unbilledOrder) {
      throw new ConflictError("Generate and settle the bill before closing the session", "UNBILLED_ORDERS");
    }

    const updated = await tx.diningSession.update({
      where: { id: sessionId },
      data: { status: "CLOSED", closedAt: new Date(), closedBy: actor.id },
    });
    await tx.cafeTable.update({ where: { id: session.tableId }, data: { status: "AVAILABLE" } });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: "SESSION_CLOSED",
        entityType: "DiningSession",
        entityId: sessionId,
        metadata: { reason: reason ?? null },
      },
    });
    return updated;
  });
}

export async function reopenSession(sessionId: string, actor: Actor, reason: string) {
  return prisma.$transaction(async (tx) => {
    await lockSessionAndTable(tx, sessionId);
    const session = await tx.diningSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError("Session not found");
    if (session.status !== "CLOSED") throw new ConflictError("Only a closed session can be reopened");

    const otherActive = await tx.diningSession.findFirst({
      where: { tableId: session.tableId, status: { in: ACTIVE_STATUSES }, id: { not: sessionId } },
    });
    if (otherActive) throw new ConflictError("Table already has an active session", "SESSION_EXISTS");

    const updated = await tx.diningSession.update({
      where: { id: sessionId },
      data: { status: "ACTIVE", closedAt: null, closedBy: null },
    });
    await tx.cafeTable.update({ where: { id: session.tableId }, data: { status: "OCCUPIED" } });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: "SESSION_REOPENED",
        entityType: "DiningSession",
        entityId: sessionId,
        metadata: { reason },
      },
    });
    return updated;
  });
}

export async function getSessionDetail(sessionId: string) {
  const session = await prisma.diningSession.findUnique({
    where: { id: sessionId },
    include: {
      table: true,
      orders: {
        orderBy: { createdAt: "desc" },
        include: { items: { include: { addons: true } } },
      },
      bills: { include: { payments: true, lineItems: true } },
      assistance: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!session) throw new NotFoundError("Session not found");
  return session;
}
