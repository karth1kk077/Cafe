import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, formatMoney, type OrderItemStatus, type OrderStatus } from "../lib/api";
import { SOCKET_EVENTS, getSocket } from "../lib/socket";
import { useAuth } from "../lib/auth";
import { tableLabel } from "../lib/tableLabels";
import {
  BellIcon,
  BellOffIcon,
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  LogOutIcon,
  RefreshIcon,
  UtensilsIcon,
} from "../components/ui/Icon";
import "../components/ui/MenuTheme.css";
import "./StaffDashboard.css";

interface KitchenOrder {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  totalMinor: number;
  createdAt: string;
  table: { number: string };
  items: Array<{
    id: string;
    nameSnapshot: string;
    quantity: number;
    unitPriceMinor: number;
    specialInstructions?: string | null;
    status: OrderItemStatus;
    addons: Array<{ nameSnapshot: string }>;
  }>;
}

type FilterKey = "queued" | "preparing" | "ready" | "all";

const FILTERS: Array<{ key: FilterKey; label: string; match: OrderItemStatus[] }> = [
  { key: "queued", label: "New", match: ["QUEUED"] },
  { key: "preparing", label: "Preparing", match: ["PREPARING"] },
  { key: "ready", label: "Ready", match: ["READY"] },
  { key: "all", label: "All active", match: ["QUEUED", "PREPARING", "READY"] },
];

const ITEM_STYLE: Record<OrderItemStatus, string> = {
  QUEUED: "bg-cream text-espresso",
  PREPARING: "bg-amber-soft text-amber-ink",
  READY: "bg-forest-soft text-forest",
  SERVED: "bg-cream text-muted",
  CANCELLED: "bg-danger-soft text-danger",
};

function minutesSince(iso: string) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
}

export function KitchenPage() {
  const queryClient = useQueryClient();
  const { user, logout } = useAuth();
  const [filter, setFilter] = useState<FilterKey>("queued");
  const [soundOn, setSoundOn] = useState(true);
  const [soundReady, setSoundReady] = useState(false);
  const audioRef = useRef<AudioContext | null>(null);

  // Browsers keep WebAudio suspended until a user gesture. Surface a clear
  // "Enable sound" tap so a reload does not silently mute new-order alerts.
  async function enableSound() {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = audioRef.current || new AudioCtx();
      audioRef.current = ctx;
      if (ctx.state === "suspended") await ctx.resume();
      setSoundReady(ctx.state === "running");
      setSoundOn(true);
    } catch {
      /* audio unavailable */
    }
  }

  // Keep the kitchen phone awake while the screen is in use.
  useEffect(() => {
    let wakeLock: WakeLockSentinel | null = null;
    let cancelled = false;
    async function acquire() {
      try {
        if (!("wakeLock" in navigator) || cancelled) return;
        wakeLock = await navigator.wakeLock.request("screen");
      } catch {
        /* unsupported or denied */
      }
    }
    void acquire();
    const onVisible = () => {
      if (document.visibilityState === "visible") void acquire();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void wakeLock?.release().catch(() => {});
    };
  }, []);

  const { data, refetch } = useQuery<{ orders: KitchenOrder[] }>({
    queryKey: ["kitchen-orders"],
    queryFn: () => api.get("/staff/orders/active"),
    refetchInterval: 60000,
  });

  const playBeep = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = audioRef.current || new AudioCtx();
      audioRef.current = ctx;
      if (ctx.state === "suspended") {
        void ctx.resume();
        return;
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      osc.start();
      osc.stop(ctx.currentTime + 0.3);
    } catch {
      /* audio blocked */
    }
  }, []);

  useEffect(() => {
    const socket = getSocket(localStorage.getItem("cafe_token") || undefined);
    socket.emit("subscribe:kitchen");
    const onCreated = () => {
      refetch();
      if (soundOn) playBeep();
    };
    const onChanged = () => refetch();
    socket.on(SOCKET_EVENTS.ORDER_CREATED, onCreated);
    socket.on(SOCKET_EVENTS.ITEM_STATUS, onChanged);
    socket.on(SOCKET_EVENTS.ORDER_UPDATED, onChanged);
    return () => {
      socket.off(SOCKET_EVENTS.ORDER_CREATED, onCreated);
      socket.off(SOCKET_EVENTS.ITEM_STATUS, onChanged);
      socket.off(SOCKET_EVENTS.ORDER_UPDATED, onChanged);
    };
  }, [playBeep, refetch, soundOn]);

  // Chef-driven transitions only: QUEUED -> PREPARING -> READY.
  const setItemStatus = useMutation({
    mutationFn: ({ itemId, status }: { itemId: string; status: OrderItemStatus }) =>
      api.patch(`/staff/order-items/${itemId}/status`, { status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["kitchen-orders"] }),
  });

  const bulkReady = useMutation({
    mutationFn: async (items: KitchenOrder["items"]) => {
      for (const it of items) {
        if (it.status === "PREPARING") {
          await api.patch(`/staff/order-items/${it.id}/status`, { status: "READY" });
        }
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["kitchen-orders"] }),
  });

  const activeFilter = FILTERS.find((f) => f.key === filter) ?? FILTERS[0];
  const orders = (data?.orders ?? [])
    .map((o) => ({ ...o, items: o.items.filter((it) => activeFilter.match.includes(it.status)) }))
    .filter((o) => o.items.length > 0);

  return (
    <div className="menu-theme staff-dashboard min-h-dvh">
      {/* Header + filter bar stick together so they never overlap, whatever
          the header's height ends up being. */}
      <div className="staff-toolbar sticky top-0 z-20">
        <header className="staff-header mx-auto max-w-7xl px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="staff-symbol">
              <UtensilsIcon size={18} />
            </span>
            <div className="min-w-0">
              <h1 className="display staff-title">Kitchen</h1>
              <div className="truncate text-xs text-muted">{user?.name}</div>
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            {!soundReady ? (
              <button className="btn btn-accent !gap-1.5 !px-2.5 text-xs sm:!px-4" aria-label="Enable sound" onClick={enableSound}>
                <BellIcon size={15} />
                <span className="sm:hidden">Sound</span>
                <span className="hidden sm:inline">Enable sound</span>
              </button>
            ) : (
              <button
                className={`btn btn-sm text-xs ${soundOn ? "btn-primary !bg-forest" : "btn-ghost"}`}
                aria-label="Order sound"
                aria-pressed={soundOn}
                onClick={() => setSoundOn((s) => !s)}
              >
                {soundOn ? <BellIcon size={14} /> : <BellOffIcon size={14} />}
                {soundOn ? "On" : "Off"}
              </button>
            )}
            <button
              className="btn btn-ghost btn-icon"
              aria-label="Sign out"
              onClick={() => { void logout().then(() => { location.href = "/login"; }); }}
            >
              <LogOutIcon size={17} />
            </button>
          </div>
        </header>

        <nav aria-label="Order filters" className="mx-auto flex max-w-7xl items-center gap-2 px-4 pb-3">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1 -m-1 sm:gap-2">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                className={`chip shrink-0 whitespace-nowrap ${filter === f.key ? "bg-espresso text-white" : "bg-white text-espresso"}`}
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <button className="btn btn-ghost btn-icon shrink-0 sm:!px-3" aria-label="Refresh orders" onClick={() => refetch()}>
            <RefreshIcon size={15} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </nav>
      </div>

      <main className="mx-auto grid max-w-7xl items-start gap-4 px-4 py-5 sm:grid-cols-2 lg:grid-cols-3">
        {!orders.length && (
          <div className="card col-span-full p-10 text-center">
            <span className="staff-symbol mx-auto mb-3">
              <UtensilsIcon size={20} />
            </span>
            <p className="display text-lg font-semibold">No dishes in this view</p>
            <p className="mt-1 text-sm text-muted">New orders will appear here as they arrive.</p>
          </div>
        )}
        {orders.map((o) => {
          const mins = minutesSince(o.createdAt);
          return (
            <div key={o.id} className="card p-4">
              <div className="flex justify-between items-start gap-2">
                <div>
                  <h2 className="display text-xl font-bold">{tableLabel(o.table.number)}</h2>
                  <div className="text-xs text-muted">{o.orderNumber}</div>
                </div>
                <div className="text-right">
                  <span className={`badge badge-plain ${mins > 10 ? "bg-danger-soft text-danger" : "bg-cream text-espresso"}`}>
                    <ClockIcon size={11} />
                    {mins}m
                  </span>
                  <div className="mt-1 text-[0.66rem] font-semibold uppercase tracking-[0.1em] text-muted">{o.status}</div>
                </div>
              </div>
              {o.items.some((it) => it.status === "PREPARING") && (
                <button
                  className="btn btn-ghost btn-sm mt-2 w-full"
                  disabled={bulkReady.isPending}
                  onClick={() => bulkReady.mutate(o.items)}
                >
                  <CheckIcon size={14} />
                  Mark all items for this order ready
                </button>
              )}
              <ul className="mt-2 space-y-2">
                {o.items.map((it) => (
                  <li key={it.id} className="border-t border-line pt-2 first:border-t-0 first:pt-0">
                    <div className="flex justify-between items-start gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold">{it.quantity}× {it.nameSnapshot}</span>
                        {it.addons.length > 0 && (
                          <span className="text-muted"> + {it.addons.map((a) => a.nameSnapshot).join(", ")}</span>
                        )}
                        {it.specialInstructions && (
                          <div className="mt-0.5 text-xs text-amber-ink">{it.specialInstructions}</div>
                        )}
                      </div>
                      <span className={`badge whitespace-nowrap ${ITEM_STYLE[it.status]}`}>{it.status}</span>
                    </div>
                    <div className="mt-1.5 flex gap-2">
                      {it.status === "QUEUED" && (
                        <button
                          className="btn btn-accent btn-sm"
                          disabled={setItemStatus.isPending}
                          onClick={() => setItemStatus.mutate({ itemId: it.id, status: "PREPARING" })}
                        >
                          <UtensilsIcon size={14} />
                          Start preparing
                        </button>
                      )}
                      {it.status === "PREPARING" && (
                        <button
                          className="btn btn-primary btn-sm !bg-forest"
                          disabled={setItemStatus.isPending}
                          onClick={() => setItemStatus.mutate({ itemId: it.id, status: "READY" })}
                        >
                          <CheckIcon size={14} />
                          Mark ready
                        </button>
                      )}
                      {it.status === "READY" && (
                        <span className="flex items-center gap-1.5 text-xs font-semibold text-forest">
                          <CheckCircleIcon size={14} />
                          Waiting for pickup
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex items-center justify-between border-t border-line pt-2 text-xs text-muted">
                <span>Order total</span>
                <span className="num font-semibold text-espresso">{formatMoney(o.totalMinor)}</span>
              </div>
            </div>
          );
        })}
      </main>
    </div>
  );
}
