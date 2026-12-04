import { prisma } from "../lib/prisma.js";
import { ConflictError, NotFoundError } from "../lib/errors.js";
import { applyBps, computeRounding } from "../lib/money.js";
import { getSettings } from "./menuService.js";
import { lockSessionAndTable, ordersWithoutPaidBill, unresolvedItems } from "./sessionService.js";

const billDetails = { lineItems: true, payments: true } as const;
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function generateBillNumber(tx: Tx) {
  const rows = await tx.$queryRaw<Array<{ seq: bigint }>>`SELECT nextval('cafe_bill_number_seq') AS seq`;
  const seq = String(rows[0]?.seq ?? 0).padStart(6, "0");
  return `BILL-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${seq}`;
}

async function billItemsServed(tx: Tx, lines: Array<{ orderId: string }>) {
  const servedCount = await tx.orderItem.count({
    where: { orderId: { in: [...new Set(lines.map((line) => line.orderId))] }, status: "SERVED" },
  });
  return servedCount === lines.length;
}

function changedItemsError() {
  return new ConflictError("This bill contains dishes that were cancelled. Ask an administrator to reconcile it.", "BILL_ITEMS_CHANGED");
}

async function collectionIssue(tx: Tx, bill: { sessionId: string; lineItems: Array<{ orderId: string }> }) {
  const unresolved = await tx.orderItem.findFirst({
    where: { order: { sessionId: bill.sessionId }, ...unresolvedItems() },
    select: { id: true },
  });
  if (unresolved) return new ConflictError("Serve or cancel all dishes before recording payment", "UNRESOLVED_ORDERS");
  if (!(await billItemsServed(tx, bill.lineItems))) return changedItemsError();
  return null;
}

// Build an immutable snapshot of the served orders that still need billing.
export async function generateBill(sessionId: string, actor: { id: string }) {
  return prisma.$transaction(async (tx) => {
    await lockSessionAndTable(tx, sessionId);
    const session = await tx.diningSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError("Session not found");
    if (session.status === "CLOSED") throw new ConflictError("This dining session is closed", "SESSION_CLOSED");

    const unresolved = await tx.orderItem.findFirst({
      where: { order: { sessionId }, ...unresolvedItems() },
      select: { id: true },
    });
    if (unresolved) {
      throw new ConflictError("Serve or cancel all dishes before generating the bill", "UNRESOLVED_ORDERS");
    }

    const existingOpen = await tx.bill.findFirst({
      where: { sessionId, status: { in: ["OPEN", "PARTIAL"] } },
      orderBy: { createdAt: "desc" },
      include: billDetails,
    });
    if (existingOpen) {
      if (!(await billItemsServed(tx, existingOpen.lineItems))) throw changedItemsError();
      if (existingOpen.totalMinor !== 0) return existingOpen;
      // Older versions left rounded-to-zero bills open even though no payment was due.
      await tx.bill.updateMany({
        where: { id: existingOpen.id, status: { in: ["OPEN", "PARTIAL"] }, totalMinor: 0 },
        data: { status: "PAID" },
      });
      return tx.bill.findUniqueOrThrow({ where: { id: existingOpen.id }, include: billDetails });
    }

    const items = await tx.orderItem.findMany({
      where: { order: { sessionId, ...ordersWithoutPaidBill() }, status: "SERVED" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (!items.length) {
      const paid = await tx.bill.findFirst({
        where: { sessionId, status: "PAID" },
        orderBy: { createdAt: "desc" },
        include: billDetails,
      });
      if (paid) return paid;
      throw new ConflictError("No billable orders in session", "EMPTY_SESSION");
    }

    const settings = await getSettings(tx);
    const subtotal = items.reduce((sum, item) => sum + item.lineTotalMinor, 0);
    const taxMinor = applyBps(subtotal, settings.taxRateBps);
    const serviceChargeMinor = applyBps(subtotal, settings.serviceChargeBps);
    const preRounding = subtotal + taxMinor + serviceChargeMinor;
    const roundingMinor = computeRounding(preRounding, settings.roundingEnabled);
    const totalMinor = preRounding + roundingMinor;

    const billNumber = await generateBillNumber(tx);
    const bill = await tx.bill.create({
      data: {
        billNumber,
        sessionId,
        tableId: session.tableId,
        status: totalMinor === 0 ? "PAID" : "OPEN",
        subtotalMinor: subtotal,
        taxMinor,
        serviceChargeMinor,
        discountMinor: 0,
        roundingMinor,
        totalMinor,
        currency: settings.currency,
        lineItems: {
          create: items.map(({ orderId, nameSnapshot, quantity, unitPriceMinor, lineTotalMinor }) => ({
            orderId, nameSnapshot, quantity, unitPriceMinor, lineTotalMinor, currency: settings.currency,
          })),
        },
      },
      include: billDetails,
    });

    await tx.diningSession.update({ where: { id: sessionId }, data: { status: "PAYMENT_PENDING" } });
    await tx.cafeTable.update({ where: { id: session.tableId }, data: { status: "PAYMENT_PENDING" } });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: "BILL_GENERATED",
        entityType: "Bill",
        entityId: bill.id,
        metadata: { totalMinor, billNumber },
      },
    });
    return bill;
  });
}

/**
 * Customer-facing bill view. Once the waiter has generated a bill this returns
 * the immutable snapshot; before that it returns a provisional itemised preview
 * computed from the session's non-cancelled items so the customer always knows
 * the amount due.
 */
export async function getSessionBillView(sessionId: string) {
  const [session, settings] = await Promise.all([
    prisma.diningSession.findUnique({
      where: { id: sessionId },
      include: {
        orders: { where: ordersWithoutPaidBill(), include: { items: { where: { status: { not: "CANCELLED" } } } } },
        bills: {
          where: { status: { not: "VOID" } },
          orderBy: { createdAt: "desc" },
          take: 1,
          include: {
            lineItems: true,
            payments: { select: { id: true, amountMinor: true, method: true, status: true, createdAt: true } },
          },
        },
      },
    }),
    getSettings(),
  ]);
  if (!session) throw new NotFoundError("Session not found");

  const bill = session.bills[0] ?? null;
  if (bill && (bill.status !== "PAID" || !session.orders.some((order) => order.items.length))) {
    const paidMinor = bill.payments
      .filter((p) => p.status === "COMPLETED")
      .reduce((sum, p) => sum + p.amountMinor, 0);
    const dueMinor = Math.max(0, bill.totalMinor - paidMinor);
    const canPayWithUpi = settings.upiId && bill.currency === "INR" && dueMinor > 0
      && (bill.status === "OPEN" || bill.status === "PARTIAL") && !(await collectionIssue(prisma, bill));
    return {
      bill,
      paidMinor,
      dueMinor,
      isPreview: false,
      settings: { cafeName: settings.cafeName, currency: bill.currency, upiId: canPayWithUpi ? settings.upiId : null },
    };
  }

  let subtotal = 0;
  const lineItems: Array<{
    id: string;
    nameSnapshot: string;
    quantity: number;
    unitPriceMinor: number;
    lineTotalMinor: number;
  }> = [];
  for (const order of session.orders) {
    for (const item of order.items) {
      subtotal += item.lineTotalMinor;
      lineItems.push({
        id: item.id,
        nameSnapshot: item.nameSnapshot,
        quantity: item.quantity,
        unitPriceMinor: item.unitPriceMinor,
        lineTotalMinor: item.lineTotalMinor,
      });
    }
  }
  const taxMinor = applyBps(subtotal, settings.taxRateBps);
  const serviceChargeMinor = applyBps(subtotal, settings.serviceChargeBps);
  const preRounding = subtotal + taxMinor + serviceChargeMinor;
  const roundingMinor = computeRounding(preRounding, settings.roundingEnabled);
  const totalMinor = preRounding + roundingMinor;

  return {
    bill: {
      id: null,
      billNumber: null,
      status: "PREVIEW",
      subtotalMinor: subtotal,
      taxMinor,
      serviceChargeMinor,
      discountMinor: 0,
      roundingMinor,
      totalMinor,
      currency: settings.currency,
      createdAt: new Date(),
      lineItems,
      payments: [],
    },
    paidMinor: 0,
    dueMinor: totalMinor,
    isPreview: true,
    settings: { cafeName: settings.cafeName, currency: settings.currency, upiId: null },
  };
}

export async function recordPayment(
  input: { billId: string; idempotencyKey: string; amountMinor: number; method: "CASH" | "OTHER"; reference?: string },
  actor: { id: string }
) {
  return prisma.$transaction(async (tx) => {
    // Lock the bill row to serialize concurrent payments.
    await tx.$queryRaw`SELECT id FROM "Bill" WHERE id = ${input.billId}::uuid FOR UPDATE`;
    const fresh = await tx.bill.findUnique({ where: { id: input.billId }, include: billDetails });
    if (!fresh) throw new NotFoundError("Bill not found");
    const previous = fresh.payments.find((p) => p.idempotencyKey === input.idempotencyKey);
    if (previous) {
      if (previous.amountMinor !== input.amountMinor || previous.method !== input.method || previous.reference !== (input.reference ?? null)) {
        throw new ConflictError("This payment key was already used with different payment details", "IDEMPOTENCY_CONFLICT");
      }
      return { payment: previous, bill: fresh, replayed: true };
    }
    if (fresh.status === "PAID") throw new ConflictError("Bill already paid", "ALREADY_PAID");
    if (fresh.status === "VOID") throw new ConflictError("Bill is void", "BILL_VOID");

    const issue = await collectionIssue(tx, fresh);
    if (issue) throw issue;

    const paidSoFar = fresh.payments
      .filter((p) => p.status === "COMPLETED")
      .reduce((a, p) => a + p.amountMinor, 0);

    if (paidSoFar + input.amountMinor > fresh.totalMinor) {
      throw new ConflictError("Payment exceeds bill total", "OVERPAYMENT");
    }

    const payment = await tx.payment.create({
      data: {
        billId: input.billId,
        idempotencyKey: input.idempotencyKey,
        amountMinor: input.amountMinor,
        method: input.method,
        reference: input.reference ?? null,
        status: "COMPLETED",
        recordedBy: actor.id,
      },
    });

    const newPaid = paidSoFar + input.amountMinor;
    const newStatus = newPaid >= fresh.totalMinor ? "PAID" : "PARTIAL";
    const bill = await tx.bill.update({ where: { id: input.billId }, data: { status: newStatus }, include: billDetails });

    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: "PAYMENT_RECORDED",
        entityType: "Payment",
        entityId: payment.id,
        metadata: { billId: input.billId, amountMinor: input.amountMinor, method: input.method },
      },
    });

    return { payment, bill, replayed: false };
  });
}
