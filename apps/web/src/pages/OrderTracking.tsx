import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  api,
  type VisitResponse,
  type SessionOrdersResponse,
  type CustomerBillResponse,
  type OrderItemStatus,
} from "../lib/api";
import { SOCKET_EVENTS, getSocket } from "../lib/socket";
import { loadSession } from "../lib/session";
import { tableLabel } from "../lib/tableLabels";
import { haptic, HAPTIC_SUCCESS } from "../lib/haptics";
import { BillCard } from "../components/customer/BillCard";
import { OrderCard } from "../components/customer/OrderCard";
import { Toast, type ToastMessage, type ToastTone } from "../components/customer/Toast";
import {
  AlertIcon,
  ClockIcon,
  ConciergeBellIcon,
  MenuBookIcon,
  ReceiptIcon,
  RefreshIcon,
} from "../components/ui/Icon";
import "../components/ui/MenuTheme.css";
import "./OrderTracking.css";

interface KoiModule {
  startMenuKoi(
    layer: HTMLElement,
    viewport: HTMLElement,
    toggle: HTMLButtonElement,
    scrollContainer: HTMLElement,
  ): (() => void) | undefined;
}

function TrackingSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true" aria-live="polite">
      <div className="card h-36 motion-safe:animate-pulse" />
      <div className="card h-40 motion-safe:animate-pulse" />
      <span className="sr-only">Loading your order…</span>
    </div>
  );
}

const STATUS_COPY: Record<string, string> = {
  ACTIVE: "Ordering open",
  PENDING: "Waiting for confirmation",
  BILL_REQUESTED: "Bill requested",
  PAYMENT_PENDING: "Payment in progress",
  CLOSED: "Table closed",
};

export function OrderTracking() {
  const { tableCode = "", visitId } = useParams();
  if (!visitId) {
    const saved = loadSession(tableCode);
    return <Navigate replace to={saved ? "/t/" + tableCode + "/orders/" + saved.sessionId : "/t/" + tableCode} />;
  }
  return <VisitTracking key={visitId} tableCode={tableCode} visitId={visitId} />;
}

function VisitTracking({ tableCode, visitId }: { tableCode: string; visitId: string }) {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const previousStatuses = useRef<Map<string, OrderItemStatus>>(new Map());
  const sawOrdersOnce = useRef(false);
  const koiLayer = useRef<HTMLDivElement>(null);
  const koiToggle = useRef<HTMLButtonElement>(null);
  const scrollArea = useRef<HTMLElement>(null);

  useEffect(() => {
    const layer = koiLayer.current;
    const toggle = koiToggle.current;
    const scrollContainer = scrollArea.current;
    if (!layer || !toggle || !scrollContainer) return;

    let mounted = true;
    let stopKoi: (() => void) | undefined;
    const script = new URL(`${import.meta.env.BASE_URL}bistro-menu/koi.js`, window.location.origin).href;
    void import(/* @vite-ignore */ script)
      .then(({ startMenuKoi }: KoiModule) => {
        if (mounted) stopKoi = startMenuKoi(layer, layer, toggle, scrollContainer);
      })
      .catch((error: unknown) => console.warn("Could not load the koi animation", error));

    return () => {
      mounted = false;
      stopKoi?.();
    };
  }, []);

  const showToast = useCallback((text: string, tone: ToastTone = "success") => {
    setToast({ id: Date.now(), text, tone });
  }, []);

  const [stored] = useState(() => {
    const saved = loadSession(visitId) ?? loadSession(tableCode);
    return saved?.sessionId === visitId ? saved : null;
  });
  const sessionId = stored?.sessionId;
  const token = stored?.token;
  const { data: visit } = useQuery<VisitResponse>({
    queryKey: ["visit", sessionId],
    enabled: !!token,
    queryFn: () => api.get("/public/sessions/" + sessionId, token),
  });

  const ordersQuery = useQuery<SessionOrdersResponse>({
    queryKey: ["session-orders", sessionId],
    enabled: !!sessionId && !!token,
    queryFn: () => api.get<SessionOrdersResponse>(`/public/sessions/${sessionId}/orders`, token),
    // Poll as a safety net for phones where the socket is suspended in the
    // background; realtime still makes the normal path feel instant.
    refetchInterval: (query) => (query.state.data?.session.status === "CLOSED" ? false : 10000),
  });

  const billQuery = useQuery<CustomerBillResponse>({
    queryKey: ["customer-bill", sessionId],
    enabled: !!sessionId && !!token,
    queryFn: () => api.get<CustomerBillResponse>(`/public/sessions/${sessionId}/bill`, token),
    refetchInterval: (query) => (query.state.data?.bill.status === "PAID" ? false : 15000),
  });

  // `refetch` is stable in TanStack Query, so pulling it out keeps refreshAll
  // stable without depending on the whole query result object.
  const { refetch: refetchOrders } = ordersQuery;
  const { refetch: refetchBill } = billQuery;

  const refreshAll = useCallback(() => {
    if (!token) return;
    void refetchOrders();
    void refetchBill();
  }, [refetchOrders, refetchBill, token]);

  useEffect(() => {
    if (!token) return;
    const socket = getSocket(token);
    socket.on(SOCKET_EVENTS.ORDER_CREATED, refreshAll);
    socket.on(SOCKET_EVENTS.ORDER_UPDATED, refreshAll);
    socket.on(SOCKET_EVENTS.ITEM_STATUS, refreshAll);
    socket.on("connect", refreshAll);
    socket.on(SOCKET_EVENTS.BILL_UPDATED, refreshAll);
    socket.on(SOCKET_EVENTS.BILL_REQUESTED, refreshAll);
    socket.on(SOCKET_EVENTS.SESSION_CLOSED, refreshAll);
    socket.on(SOCKET_EVENTS.SESSION_REOPENED, refreshAll);
    return () => {
      socket.off(SOCKET_EVENTS.ORDER_CREATED, refreshAll);
      socket.off(SOCKET_EVENTS.ORDER_UPDATED, refreshAll);
      socket.off(SOCKET_EVENTS.ITEM_STATUS, refreshAll);
      socket.off("connect", refreshAll);
      socket.off(SOCKET_EVENTS.BILL_UPDATED, refreshAll);
      socket.off(SOCKET_EVENTS.BILL_REQUESTED, refreshAll);
      socket.off(SOCKET_EVENTS.SESSION_CLOSED, refreshAll);
      socket.off(SOCKET_EVENTS.SESSION_REOPENED, refreshAll);
    };
  }, [token, refreshAll]);

  const requestBill = useMutation({
    mutationFn: () => api.post(`/public/sessions/${sessionId}/request-bill`, {}, token),
    onSuccess: () => {
      haptic();
      showToast("Bill requested — a team member is on the way.", "success");
      refreshAll();
    },
    onError: (error: Error) => showToast(error.message, "error"),
  });

  const assistance = useMutation({
    mutationFn: () => api.post(`/public/sessions/${sessionId}/assistance`, {}, token),
    onSuccess: () => {
      haptic();
      showToast("A team member has been notified.", "info");
    },
    onError: (error: Error) => showToast(error.message, "error"),
  });

  const cancelItem = useMutation({
    mutationFn: (itemId: string) => api.post(`/public/order-items/${itemId}/cancel`, {}, token),
    onSuccess: () => {
      haptic();
      showToast("Item cancelled.", "info");
      refreshAll();
    },
    onError: (error: Error) => showToast(error.message, "error"),
  });

  // Stable identity between polls: the status-diff effect below should only run
  // when the order data actually changes, not on every render.
  const orders = useMemo(() => ordersQuery.data?.orders ?? [], [ordersQuery.data]);
  const sessionStatus = ordersQuery.data?.session.status ?? visit?.session.status;
  const bill = billQuery.data;

  // Announce dishes reaching READY/SERVED once, with a short buzz.
  useEffect(() => {
    if (!orders.length) return;
    if (!sawOrdersOnce.current) {
      for (const order of orders) {
        for (const item of order.items) previousStatuses.current.set(item.id, item.status);
      }
      sawOrdersOnce.current = true;
      return;
    }
    const announcements: string[] = [];
    for (const order of orders) {
      for (const item of order.items) {
        const previous = previousStatuses.current.get(item.id);
        if (previous === item.status) continue;
        previousStatuses.current.set(item.id, item.status);
        if (item.status === "READY") announcements.push(`${item.nameSnapshot} is ready`);
        else if (item.status === "SERVED") announcements.push(`${item.nameSnapshot} was served`);
      }
    }
    if (announcements.length) {
      haptic(HAPTIC_SUCCESS);
      // Deferred a tick so the toast does not cascade a render inside the
      // status-diff effect.
      const timer = window.setTimeout(() => showToast(announcements[0], "success"), 0);
      return () => window.clearTimeout(timer);
    }
  }, [orders, showToast]);

  const activeDishes = orders.reduce(
    (sum, order) =>
      sum + order.items.filter((item) => item.status !== "SERVED" && item.status !== "CANCELLED").length,
    0
  );
  return (
    <div className="menu-theme order-tracking">
      <div ref={koiLayer} className="tracking-koi" aria-hidden="true" />
      <header className="tracking-header">
        <button
          ref={koiToggle}
          type="button"
          className="btn btn-ghost btn-icon tracking-motion justify-self-start"
          aria-label="Animate koi"
          aria-pressed="true"
          hidden
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path className="tracking-pause" d="M9 5v14m6-14v14" />
            <path className="tracking-play" d="m9 5 11 7-11 7z" />
          </svg>
        </button>
        <div className="col-start-2 row-start-1 text-center">
          <h1 className="display text-xl font-bold uppercase leading-tight tracking-[0.18em]">Your order</h1>
          {visit && <p className="mt-1 text-xs font-semibold text-muted">{tableLabel(visit.session.table.number)}</p>}
        </div>
        <Link to={`/t/${tableCode}`} className="btn btn-ghost col-start-3 row-start-1 justify-self-end !gap-1.5 !px-2.5 text-xs">
          <MenuBookIcon size={16} />
          Menu
        </Link>
      </header>

      <main ref={scrollArea} className="tracking-content">
        <section className="card flex items-center gap-3 p-4">
          <span className="tracking-symbol grid h-10 w-10 shrink-0 place-items-center rounded-full">
            <ClockIcon size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-muted">
              {orders.length} {orders.length === 1 ? "order" : "orders"}
            </p>
            <h2 className="display text-lg font-semibold leading-tight">
              {sessionStatus ? STATUS_COPY[sessionStatus] ?? sessionStatus.replace("_", " ") : "No open session"}
            </h2>
            <p className="mt-1 text-sm text-muted">
              {activeDishes > 0
                ? `${activeDishes} ${activeDishes === 1 ? "dish" : "dishes"} still on the way`
                : orders.length
                  ? "Everything has been served."
                  : "Place an order from the menu to get started."}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon shrink-0"
            aria-label="Refresh order"
            onClick={refreshAll}
          >
            <RefreshIcon size={17} />
          </button>
        </section>

        {ordersQuery.isLoading && <TrackingSkeleton />}

        {ordersQuery.error && (
          <div className="card p-4 text-sm" role="alert">
            <div className="flex items-start gap-2">
              <AlertIcon size={17} className="mt-0.5 shrink-0 text-danger" />
              <div>
                <p className="font-semibold">We couldn’t load your orders.</p>
                <p className="mt-1 text-muted">{ordersQuery.error.message}</p>
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" className="btn btn-ghost" onClick={refreshAll}>
                <RefreshIcon size={15} />
                Try again
              </button>
              <Link to={`/t/${tableCode}`} className="btn btn-primary">
                Scan again
              </Link>
            </div>
          </div>
        )}

        {!ordersQuery.isLoading && !orders.length && !bill && !ordersQuery.error && (
          <div className="card p-8 text-center">
            <span className="tracking-symbol mx-auto mb-3 grid h-14 w-14 place-items-center rounded-full">
              <MenuBookIcon size={26} />
            </span>
            <p className="display text-lg font-semibold">Nothing ordered yet</p>
            <p className="mt-1 text-sm text-muted">Head back to the menu and add something you like.</p>
            <Link to={`/t/${tableCode}`} className="btn btn-accent mt-4">
              Browse the menu
            </Link>
          </div>
        )}

        {orders.map((order) => (
          <OrderCard
            key={order.id}
            order={order}
            canCancel={sessionStatus === "ACTIVE"}
            cancelling={cancelItem.isPending}
            onCancel={(itemId) => {
              if (window.confirm("Remove this dish from your order?")) cancelItem.mutate(itemId);
            }}
          />
        ))}

        {bill && <BillCard data={bill} tableNumber={visit?.session.table.number ?? ""} />}
      </main>

      {sessionStatus === "ACTIVE" && (
        <footer className="tracking-footer">
          <button
            type="button"
            className="btn btn-ghost flex-1"
            onClick={() => assistance.mutate()}
            disabled={assistance.isPending}
          >
            <ConciergeBellIcon size={16} />
            {assistance.isPending ? "Calling…" : "Call waiter"}
          </button>
          <button
            type="button"
            className="btn btn-primary flex-1"
            onClick={() => requestBill.mutate()}
            disabled={requestBill.isPending}
          >
            <ReceiptIcon size={16} />
            {requestBill.isPending ? "Requesting…" : "Request bill"}
          </button>
        </footer>
      )}

      {sessionStatus === "BILL_REQUESTED" && (
        <footer className="tracking-footer justify-center text-sm font-semibold">
          <AlertIcon size={16} className="shrink-0" />
          Bill requested. A team member will be with you shortly.
        </footer>
      )}
      {sessionStatus === "PAYMENT_PENDING" && (
        <footer className="tracking-footer justify-center text-sm font-semibold">
          <ClockIcon size={16} className="shrink-0" />
          Payment in progress. Please wait for a team member to confirm.
        </footer>
      )}
      {sessionStatus === "CLOSED" && (
        <footer className="tracking-footer justify-between">
          <span className="text-sm text-muted">This table is closed. Thank you!</span>
          <Link to={`/t/${tableCode}`} className="btn btn-ghost !min-h-10 text-sm">
            Order again
          </Link>
        </footer>
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} className="bottom-24" />
    </div>
  );
}
