import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  api,
  formatMoney,
  type OrderResponse,
  type PublicMenuResponse,
  type PublicMenuItem,
  type TableResponse,
} from "../lib/api";
import { SOCKET_EVENTS, getSocket } from "../lib/socket";
import {
  saveSession, loadSession, loadCart, saveCart,
  type PendingCheckout, type StoredCartLine, type StoredSession,
} from "../lib/session";
import { haptic, HAPTIC_SUCCESS } from "../lib/haptics";
import { BistroMenu } from "../components/customer/BistroMenu";
import { ItemSheet } from "../components/customer/ItemSheet";
import { CartSheet } from "../components/customer/CartSheet";
import { Toast, type ToastMessage, type ToastTone } from "../components/customer/Toast";
import { AlertIcon, CoffeeIcon, RefreshIcon } from "../components/ui/Icon";

function newIdempotencyKey() {
  return crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

function MenuSkeleton() {
  return (
    <div className="mx-auto max-w-5xl p-3 sm:p-6" aria-busy="true" aria-live="polite">
      <div className="mb-4 h-6 w-32 animate-pulse rounded bg-neutral-200" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((card) => (
          <div key={card} className="rounded-[26px] border border-neutral-200 bg-white p-3">
            <div className="grid aspect-square animate-pulse place-items-center rounded-2xl bg-neutral-100">
              <CoffeeIcon size={30} className="text-neutral-300" />
            </div>
            <div className="mx-auto mt-3 h-4 w-2/3 animate-pulse rounded bg-neutral-200" />
            <div className="mt-4 h-8 animate-pulse rounded bg-neutral-100" />
          </div>
        ))}
      </div>
      <span className="sr-only">Loading menu…</span>
    </div>
  );
}

function TableProblem({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-cream p-4">
      <div className="card w-full max-w-sm p-6 text-center">
        <div aria-hidden className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-full bg-amber-soft text-amber-ink">
          <AlertIcon size={26} />
        </div>
        <h1 className="display text-xl font-semibold">We couldn’t open this table</h1>
        <p className="mt-2 text-sm text-muted">{message}</p>
        <div className="mt-5 space-y-2">
          <button type="button" className="btn btn-primary w-full" onClick={retry}>
            <RefreshIcon size={16} />
            Try again
          </button>
          <Link to="/" className="btn btn-ghost w-full">
            Go to start
          </Link>
        </div>
        <p className="mt-4 text-xs text-muted">If this keeps happening, please ask a team member for help.</p>
      </div>
    </div>
  );
}

export function CustomerMenu() {
  const { tableCode = "" } = useParams();
  return <TableMenu key={tableCode} tableCode={tableCode} />;
}

function TableMenu({ tableCode }: { tableCode: string }) {
  const queryClient = useQueryClient();
  const [{ lines: cart, checkout }, setStoredCart] = useState(() => loadCart(tableCode));
  const [customizing, setCustomizing] = useState<PublicMenuItem | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);

  function showToast(text: string, tone: ToastTone = "success", kind?: ToastMessage["kind"]) {
    setToast((previous) => ({ id: (previous?.id ?? 0) + 1, text, tone, kind }));
  }

  const {
    data: menu,
    error: menuError,
    refetch: refetchMenu,
  } = useQuery<PublicMenuResponse>({
    queryKey: ["menu"],
    queryFn: () => api.get("/public/menu"),
  });

  const {
    data: tableInfo,
    error: tableError,
    isLoading: tableLoading,
    refetch: refetchTable,
  } = useQuery<TableResponse>({
    queryKey: ["table", tableCode],
    queryFn: () => api.get(`/public/tables/${tableCode}`),
    // Legacy PENDING sessions still flip to ACTIVE after a waiter confirms.
    refetchInterval: (query) => (query.state.data?.session?.status === "PENDING" ? 5000 : false),
  });

  // Keep the session token for the tracking screen. Never erase a stored token
  // just because the table has no active session — that token still authorises
  // read-only access to a recently closed bill.
  const sessionToken = tableInfo?.sessionToken;
  const trackedSessionId = tableInfo?.session?.id;
  useEffect(() => {
    if (!sessionToken || !trackedSessionId) return;
    saveSession(tableCode, { token: sessionToken, sessionId: trackedSessionId });
  }, [sessionToken, trackedSessionId, tableCode]);

  useEffect(() => {
    const token = tableInfo?.sessionToken ?? loadSession(tableCode)?.token ?? undefined;
    const socket = getSocket(token);
    const refreshTable = () => queryClient.invalidateQueries({ queryKey: ["table", tableCode] });
    const refreshMenu = () => queryClient.invalidateQueries({ queryKey: ["menu"] });
    socket.on(SOCKET_EVENTS.ORDER_UPDATED, refreshTable);
    socket.on(SOCKET_EVENTS.ITEM_STATUS, refreshTable);
    socket.on(SOCKET_EVENTS.SESSION_CLOSED, refreshTable);
    socket.on(SOCKET_EVENTS.SESSION_REOPENED, refreshTable);
    socket.on(SOCKET_EVENTS.MENU_UPDATED, refreshMenu);
    return () => {
      socket.off(SOCKET_EVENTS.ORDER_UPDATED, refreshTable);
      socket.off(SOCKET_EVENTS.ITEM_STATUS, refreshTable);
      socket.off(SOCKET_EVENTS.SESSION_CLOSED, refreshTable);
      socket.off(SOCKET_EVENTS.SESSION_REOPENED, refreshTable);
      socket.off(SOCKET_EVENTS.MENU_UPDATED, refreshMenu);
    };
  }, [tableInfo?.sessionToken, tableCode, queryClient]);

  const canOrder = tableInfo?.canOrder ?? false;
  const orderable = tableInfo?.orderable ?? false;
  const canBrowseOrder = canOrder || orderable;
  const sessionStatus = tableInfo?.session?.status;

  const itemCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  const subtotal = cart.reduce((sum, line) => sum + line.unitPriceMinor * line.quantity, 0);

  function editCart(lines: StoredCartLine[]) {
    if (cartLocked) return false;
    const saved = loadCart(tableCode);
    if (saved.checkout) {
      setStoredCart(saved);
      setCartOpen(true);
      return false;
    }
    const next = { lines };
    saveCart(tableCode, next);
    setStoredCart(next);
    return true;
  }

  function addLine(line: StoredCartLine) {
    const lines = cart.some((entry) => entry.key === line.key)
      ? cart.map((entry) => entry.key === line.key ? { ...entry, quantity: entry.quantity + line.quantity } : entry)
      : [...cart, line];
    if (!editCart(lines)) return;
    haptic();
    showToast(`${line.name} added`, "success", "item-added");
  }

  function addSimpleItem(item: PublicMenuItem) {
    addLine({
      key: item.id,
      menuItemId: item.id,
      name: item.name,
      addonIds: [],
      addonNames: [],
      unitPriceMinor: item.priceMinor,
      quantity: 1,
    });
  }

  function changeQuantity(key: string, delta: number) {
    const lines = cart
      .map((line) => (line.key === key ? { ...line, quantity: line.quantity + delta } : line))
      .filter((line) => line.quantity > 0);
    if (editCart(lines)) haptic(8);
  }

  /**
   * Open or join the table's session at the moment of the first order. A second
   * phone at the same table receives the same session and token.
   */
  async function ensureSession(): Promise<StoredSession> {
    if (sessionToken && trackedSessionId) return { token: sessionToken, sessionId: trackedSessionId };
    const fresh = await api.post<TableResponse>(`/public/tables/${tableCode}/session`, {});
    queryClient.setQueryData(["table", tableCode], fresh);
    if (fresh.sessionToken && fresh.session) {
      const session = { token: fresh.sessionToken, sessionId: fresh.session.id };
      saveSession(tableCode, session);
      return session;
    }
    throw new Error(
      fresh.session?.status === "BILL_REQUESTED" || fresh.session?.status === "PAYMENT_PENDING"
        ? "The bill has been requested for this table. Please ask a team member if you would like to order more."
        : "Ordering is currently unavailable for this table. Please ask a team member for help."
    );
  }

  function finishCheckout(attempt: PendingCheckout, lines: StoredCartLine[]) {
    const next = { lines };
    if (loadCart(tableCode).checkout?.payload.idempotencyKey === attempt.payload.idempotencyKey) {
      saveCart(tableCode, next);
    }
    setStoredCart(next);
  }

  async function submitCheckout(attempt: PendingCheckout): Promise<void> {
    try {
      const response = await api.post<OrderResponse>("/public/orders", attempt.payload, attempt.session.token);
      if (!response?.order?.id) throw new Error("The order could not be confirmed. Please retry.");
    } catch (error) {
      const { status, code } = error as Error & { status?: number; code?: string };
      // The API checks for a committed order before rejecting its session or items.
      // Network failures, throttling and server errors leave the outcome unknown.
      if (code && (status === 404 || status === 422 || (status === 409 && code !== "DUPLICATE"))) {
        finishCheckout(attempt, cart);
      }
      throw error;
    }
  }

  const orderMutation = useMutation({
    mutationFn: async () => {
      let attempt = checkout;
      if (!attempt) {
        const session = await ensureSession();
        const saved = loadCart(tableCode);
        if (saved.checkout) {
          setStoredCart(saved);
          throw new Error("An order is awaiting confirmation. Review it and retry.");
        }
        attempt = {
          session,
          payload: {
            idempotencyKey: newIdempotencyKey(),
            items: cart.map(({ menuItemId, variantId, addonIds, quantity, specialInstructions }) => ({
              menuItemId, variantId, addonIds, quantity, specialInstructions,
            })),
          },
        };
        const pending = { lines: cart, checkout: attempt };
        if (!saveCart(tableCode, pending)) {
          throw new Error("This browser could not save your checkout. Please ask a team member for help.");
        }
        setStoredCart(pending);
      }

      try {
        await submitCheckout(attempt);
      } catch (error) {
        if ((error as Error & { status?: number }).status !== 401) throw error;
        const fresh = await api.get<TableResponse>(`/public/tables/${tableCode}`);
        queryClient.setQueryData(["table", tableCode], fresh);
        if (!fresh.sessionToken || fresh.session?.id !== attempt.session.sessionId) {
          finishCheckout(attempt, []);
          throw new Error("We could not confirm the previous visit’s order. Please check with a team member.");
        }
        const renewed = { ...attempt, session: { ...attempt.session, token: fresh.sessionToken } };
        const pending = { lines: cart, checkout: renewed };
        if (loadCart(tableCode).checkout?.payload.idempotencyKey === attempt.payload.idempotencyKey) {
          saveCart(tableCode, pending);
        }
        setStoredCart(pending);
        await submitCheckout(renewed);
      }
      finishCheckout(attempt, []);
    },
    onSuccess: () => {
      setOrderError(null);
      setCartOpen(false);
      haptic(HAPTIC_SUCCESS);
      showToast("Order placed — the kitchen has it.", "success");
      queryClient.invalidateQueries({ queryKey: ["table", tableCode] });
      queryClient.invalidateQueries({ queryKey: ["session-orders"] });
    },
    onError: (error: Error) => {
      setOrderError(error.message);
      if ((error as Error & { status?: number }).status === 401 || (error as Error & { status?: number }).status === 409) {
        queryClient.invalidateQueries({ queryKey: ["table", tableCode] });
      }
    },
  });
  const cartLocked = !!checkout || orderMutation.isPending;

  function placeOrder() {
    if (!cart.length || orderMutation.isPending) return;
    setOrderError(null);
    orderMutation.mutate();
  }

  const tableStatus = sessionStatus === "PENDING"
    ? "Your table is waiting for a team member to confirm."
    : canBrowseOrder ? null : "This table isn’t taking orders right now. Please ask a team member for help.";

  if (tableLoading) return <MenuSkeleton />;

  if (tableError) {
    const status = (tableError as Error & { status?: number }).status;
    return (
      <TableProblem
        message={
          status === 404
            ? "This QR code doesn’t match a table. Please scan the code on your table again."
            : tableError.message
        }
        retry={() => refetchTable()}
      />
    );
  }

  return (
    <div className="h-dvh bg-white pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
      <div className="relative mx-auto h-full w-full max-w-[480px]" inert={cartOpen || !!customizing}>
        <div className="sr-only">
          <span>Table {tableInfo?.table.number}</span>
          {tableStatus && <span role="status">{tableStatus}</span>}
        </div>
        <BistroMenu
          menu={menu}
          itemCount={itemCount}
          cartLocked={cartLocked}
          onAddItem={(item) => {
            if (item.variants.length || item.addons.length) setCustomizing(item);
            else addSimpleItem(item);
          }}
          onOpenCart={() => setCartOpen(true)}
        />
        {menuError && (
          <div className="card absolute inset-x-4 bottom-20 p-4 text-sm" role="alert">
            <p className="font-semibold">The menu didn’t load.</p>
            <p className="mt-1 text-muted">{menuError.message}</p>
            <button type="button" className="btn btn-ghost mt-3" onClick={() => refetchMenu()}>
              <RefreshIcon size={15} />
              Try again
            </button>
          </div>
        )}
      </div>

      <CartSheet
        open={cartOpen}
        lines={cart}
        subtotalMinor={subtotal}
        onClose={() => setCartOpen(false)}
        onQuantity={changeQuantity}
        onPlaceOrder={placeOrder}
        placing={orderMutation.isPending}
        awaitingConfirmation={!!checkout}
        error={orderError}
        canOrder={canBrowseOrder || !!checkout}
        ordersPath={trackedSessionId || loadSession(tableCode) ? `/t/${tableCode}/orders` : undefined}
      />

      <ItemSheet
        key={customizing?.id ?? "closed"}
        item={customizing}
        open={!!customizing}
        onClose={() => setCustomizing(null)}
        onAdd={addLine}
      />

      <Toast toast={toast} onDismiss={dismissToast} className="bottom-24" />

      {itemCount > 0 && (
        <span className="sr-only" aria-live="polite">
          {itemCount} {itemCount === 1 ? "item" : "items"} in your order, subtotal {formatMoney(subtotal)}.
        </span>
      )}
    </div>
  );
}
