/**
 * Persist the session-scoped customer credential per table. Storing both the
 * token and the session id lets the menu and order-tracking screens share the
 * same authorization, and lets the tracking screen keep working (read-only)
 * after the session has been closed. A saved QR page that belongs to a closed
 * session is rejected by the server with a 409 SESSION_CLOSED.
 */
export interface StoredSession {
  token: string;
  sessionId: string;
}

const KEY = (tableCode: string) => `cafe_session:${tableCode}`;
const CART_KEY = (tableCode: string) => `cafe_cart:${tableCode}`;

export interface StoredCartLine {
  key: string;
  menuItemId: string;
  name: string;
  variantId?: string;
  variantName?: string;
  addonIds: string[];
  addonNames: string[];
  unitPriceMinor: number;
  quantity: number;
  specialInstructions?: string;
}

export interface PendingCheckout {
  session: StoredSession;
  payload: {
    idempotencyKey: string;
    items: Array<Pick<StoredCartLine, "menuItemId" | "variantId" | "addonIds" | "quantity" | "specialInstructions"> & {
      expectedUnitPriceMinor?: number;
    }>;
  };
}

export interface StoredCart {
  lines: StoredCartLine[];
  checkout?: PendingCheckout;
}

export function saveCart(tableCode: string, cart: StoredCart): boolean {
  try {
    if (cart.lines.length) localStorage.setItem(CART_KEY(tableCode), JSON.stringify(cart));
    else localStorage.removeItem(CART_KEY(tableCode));
    return true;
  } catch {
    return false;
  }
}

export function loadCart(tableCode: string): StoredCart {
  try {
    const raw = localStorage.getItem(CART_KEY(tableCode));
    if (!raw) return { lines: [] };
    const parsed = JSON.parse(raw) as StoredCart | StoredCartLine[];
    if (Array.isArray(parsed)) return { lines: parsed };
    if (Array.isArray(parsed?.lines)) return parsed;
  } catch {
    /* storage unavailable */
  }
  return { lines: [] };
}

export function saveSession(tableCode: string, session: StoredSession | null): void {
  try {
    if (session) {
      const previous = loadSession(tableCode);
      if (previous) localStorage.setItem(KEY(previous.sessionId), JSON.stringify(previous));
      localStorage.setItem(KEY(tableCode), JSON.stringify(session));
      localStorage.setItem(KEY(session.sessionId), JSON.stringify(session));
    }
    else localStorage.removeItem(KEY(tableCode));
  } catch {
    /* storage unavailable */
  }
}

export function loadSession(tableCode: string): StoredSession | null {
  try {
    const raw = localStorage.getItem(KEY(tableCode));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (!parsed?.token || !parsed?.sessionId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearSession(tableCode: string): void {
  saveSession(tableCode, null);
}
