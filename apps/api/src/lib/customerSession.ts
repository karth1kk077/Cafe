import { createHmac, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { config } from "../config/index.js";
import { UnauthorizedError } from "./errors.js";

/** A guest token authorizes exactly one visit, including its closed receipt. */
export interface CustomerSessionClaim {
  scope: "customer";
  sessionId: string;
  tableId: string;
}

// Staff can recover the same code for a running visit without storing a secret
// on a table or session row that another response might serialize.
export function visitCodeFor(sessionId: string): string {
  const digest = createHmac("sha256", config.JWT_SECRET).update("guest-visit:" + sessionId).digest();
  return String(digest.readUInt32BE(0) % 10_000).padStart(4, "0");
}

export function matchesVisitCode(sessionId: string, code: string): boolean {
  const expected = Buffer.from(visitCodeFor(sessionId));
  const supplied = Buffer.from(code);
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

export function signCustomerSessionToken(sessionId: string, tableId: string): string {
  const claim: CustomerSessionClaim = { scope: "customer", sessionId, tableId };
  return jwt.sign(claim, config.JWT_SECRET, { expiresIn: "6h" });
}

export function verifyCustomerSessionToken(token: string): CustomerSessionClaim {
  const decoded = jwt.verify(token, config.JWT_SECRET) as Partial<CustomerSessionClaim>;
  if (decoded?.scope !== "customer" || typeof decoded.sessionId !== "string" || typeof decoded.tableId !== "string") {
    throw new UnauthorizedError("Invalid session token");
  }
  return { scope: "customer", sessionId: decoded.sessionId, tableId: decoded.tableId };
}

/** Read a customer session token from the `x-session-token` header. */
export function readCustomerSessionToken(header: unknown): string | null {
  if (typeof header === "string" && header.length > 0) return header;
  return null;
}
