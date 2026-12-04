import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { MenuHeader, type MenuStatus } from "../components/customer/MenuHeader";
import { CategoryTabs } from "../components/customer/CategoryTabs";
import { MenuItemCard } from "../components/customer/MenuItemCard";
import { ItemSheet } from "../components/customer/ItemSheet";
import { CartBar } from "../components/customer/CartBar";
import { CartSheet } from "../components/customer/CartSheet";
import { Toast, type ToastMessage, type ToastTone } from "../components/customer/Toast";
import { AlertIcon, CoffeeIcon, MenuBookIcon, RefreshIcon } from "../components/ui/Icon";

function newIdempotencyKey() {
  return crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

function MenuSkeleton() {
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4" aria-busy="true" aria-live="polite">
      <div className="h-8 w-32 animate-pulse rounded bg-line" />
      <div className="h-11 animate-pulse rounded-control bg-line" />
      {[0, 1, 2].map((row) => (
        <div key={row} className="card flex gap-3 p-3">
          <div className="grid h-[5.5rem] w-[5.5rem] shrink-0 animate-pulse place-items-center rounded-control bg-cream-deep">
            <CoffeeIcon size={26} className="text-line-strong" />
          </div>
          <div className="flex-1 space-y-2 py-1">
            <div className="h-4 w-2/3 animate-pulse rounded bg-line" />
            <div className="h-3 w-full animate-pulse rounded bg-line" />
            <div className="h-8 w-20 animate-pulse rounded-control bg-line" />
          </div>
        </div>
      ))}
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
  const [menuSearch, setMenuSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState<PublicMenuItem | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  function showToast(text: string, tone: ToastTone = "success") {
    setToast({ id: Date.now(), text, tone });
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

  const categories = useMemo(() => menu?.categories ?? [], [menu]);
  const canOrder = tableInfo?.canOrder ?? false;
  const orderable = tableInfo?.orderable ?? false;
  const canBrowseOrder = canOrder || orderable;
  const sessionStatus = tableInfo?.session?.status;

  // Scroll-spy: the chip for the section whose heading passed under the sticky
  // header wins. Runs on scroll and whenever filtering changes the layout.
  const updateActiveCategory = useCallback(() => {
    if (!categories.length) return;
    const threshold = 210;
    let current: string | null = null;
    for (const category of categories) {
      const section = sectionRefs.current[category.id];
      if (section && section.getBoundingClientRect().top <= threshold) current = category.id;
    }
    const next = current ?? categories[0]?.id ?? null;
    setActiveCategory((previous) => (previous === next ? previous : next));
  }, [categories]);

  useEffect(() => {
    // Measure after layout so the first chip matches what is actually on screen.
    const frame = window.requestAnimationFrame(updateActiveCategory);
    window.addEventListener("scroll", updateActiveCategory, { passive: true });
    window.addEventListener("resize", updateActiveCategory);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", updateActiveCategory);
      window.removeEventListener("resize", updateActiveCategory);
    };
  }, [updateActiveCategory]);

  const filtered = useMemo(() => {
    const query = menuSearch.trim().toLowerCase();
    if (!query) return categories;
    return categories
      .map((category) => ({
        ...category,
        items: category.items.filter(
          (item) =>
            item.name.toLowerCase().includes(query) || item.description?.toLowerCase().includes(query)
        ),
      }))
      .filter((category) => category.items.length > 0);
  }, [categories, menuSearch]);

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
    showToast(`${line.name} added`, "success");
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

  function selectCategory(id: string) {
    setActiveCategory(id);
    sectionRefs.current[id]?.scrollIntoView({ behavior: "smooth", block: "start" });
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

  const tableStatus = ((): MenuStatus | null => {
    if (!tableInfo) return null;
    if (sessionStatus === "PENDING") {
      return {
        tone: "warn",
        message: "Your table is waiting for a team member to confirm. Browse and build your order in the meantime.",
      } satisfies MenuStatus;
    }
    if (sessionStatus === "BILL_REQUESTED" || sessionStatus === "PAYMENT_PENDING") {
      return {
        tone: "warn",
        message: "Ordering is paused while your bill is settled. Ask a team member if you would like to add something.",
      } satisfies MenuStatus;
    }
    if (!orderable) {
      return {
        tone: "warn",
        message: "This table isn’t taking orders right now. Please ask a team member for help.",
      } satisfies MenuStatus;
    }
    if (!canOrder) {
      return {
        tone: "info",
        message: "Browse freely — your table opens automatically when you place your first order.",
      } satisfies MenuStatus;
    }
    return null;
  })();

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
    <div className="min-h-screen bg-cream pb-32">
      <div className="sticky top-0 z-20">
        <MenuHeader
          cafeName={menu?.settings.cafeName ?? "Smart Café"}
          tableNumber={tableInfo?.table.number ?? "…"}
          search={menuSearch}
          onSearchChange={setMenuSearch}
          status={tableStatus}
          ordersHref={`/t/${tableCode}/orders`}
        />
        <CategoryTabs categories={filtered} activeId={activeCategory} onSelect={selectCategory} />
      </div>

      <main className="mx-auto max-w-2xl space-y-6 p-3 pt-4">
        {menuError && (
          <div className="card p-4 text-sm" role="alert">
            <div className="flex items-start gap-2">
              <AlertIcon size={17} className="mt-0.5 shrink-0 text-danger" />
              <div>
                <p className="font-semibold">The menu didn’t load.</p>
                <p className="mt-1 text-muted">{menuError.message}</p>
              </div>
            </div>
            <button type="button" className="btn btn-ghost mt-3" onClick={() => refetchMenu()}>
              <RefreshIcon size={15} />
              Try again
            </button>
          </div>
        )}

        {!menu && !menuError && <MenuSkeleton />}

        {filtered.map((category) => (
          <section
            key={category.id}
            id={`menu-${category.id}`}
            ref={(element) => {
              sectionRefs.current[category.id] = element;
            }}
            className="scroll-mt-52"
            aria-labelledby={`menu-heading-${category.id}`}
          >
            <h2
              id={`menu-heading-${category.id}`}
              className="section-label mb-2 px-1"
            >
              {category.name}
            </h2>
            <div className="grid gap-3">
              {category.items.map((item) => (
                <MenuItemCard key={item.id} item={item} onAdd={addSimpleItem} onCustomize={setCustomizing} cartLocked={cartLocked} />
              ))}
            </div>
          </section>
        ))}

        {menu && !filtered.length && (
          <div className="card p-8 text-center">
            <span className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-full bg-cream-deep text-copper/70">
              <MenuBookIcon size={26} />
            </span>
            <p className="display text-lg font-semibold">
              {menuSearch.trim() ? "Nothing matched that search" : "The menu is being updated"}
            </p>
            <p className="mt-1 text-sm text-muted">
              {menuSearch.trim() ? "Try a shorter word, or clear the search to see everything." : "Please ask a team member for help."}
            </p>
            {menuSearch.trim() && (
              <button type="button" className="btn btn-ghost mt-4" onClick={() => setMenuSearch("")}>
                Clear search
              </button>
            )}
          </div>
        )}
      </main>

      {!cartOpen && <CartBar itemCount={itemCount} subtotalMinor={subtotal} onOpen={() => setCartOpen(true)} />}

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
      />

      <ItemSheet
        key={customizing?.id ?? "closed"}
        item={customizing}
        open={!!customizing}
        onClose={() => setCustomizing(null)}
        onAdd={addLine}
      />

      <Toast toast={toast} onDismiss={() => setToast(null)} className="bottom-24" />

      {itemCount > 0 && (
        <span className="sr-only" aria-live="polite">
          {itemCount} {itemCount === 1 ? "item" : "items"} in your order, subtotal {formatMoney(subtotal)}.
        </span>
      )}
    </div>
  );
}
