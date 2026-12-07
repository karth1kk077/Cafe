import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { CloseIcon } from "../ui/Icon";

const HISTORY_FLAG = "cafeSheet";

/**
 * Sheets can mount and unmount back-to-back (a different dish, or React
 * StrictMode's mount → cleanup → mount). Only the last one to close should
 * drop the shared history entry, and only after a remount has had a chance
 * to claim it.
 */
let openSheets = 0;

/**
 * Mobile bottom sheet with the accessibility and navigation behaviour a phone
 * user expects:
 *  - Android/iOS back closes the sheet instead of leaving the menu
 *  - Escape closes it, Tab is trapped inside, focus is restored on close
 *  - background scroll is locked while it is open
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    openSheets += 1;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // One history entry per sheet makes hardware/browser back a "close".
    // A remount (e.g. StrictMode) reuses the entry it already pushed.
    if (!window.history.state?.[HISTORY_FLAG]) {
      window.history.pushState({ ...(window.history.state ?? {}), [HISTORY_FLAG]: true }, "");
    }

    let active = true;
    const onPop = () => {
      if (!active) return;
      active = false;
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPop);

    const viewport = window.visualViewport;
    const layer = viewportRef.current;
    function fitViewport() {
      if (!viewport || !layer) return;
      layer.style.setProperty("--sheet-top", `${viewport.offsetTop}px`);
      layer.style.setProperty("--sheet-height", `${viewport.height}px`);
    }
    fitViewport();
    viewport?.addEventListener("resize", fitViewport);
    viewport?.addEventListener("scroll", fitViewport);

    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) {
      const first = panel.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      (first ?? panel).focus({ preventScroll: true });
    }

    return () => {
      active = false;
      openSheets = Math.max(0, openSheets - 1);
      window.removeEventListener("popstate", onPop);
      viewport?.removeEventListener("resize", fitViewport);
      viewport?.removeEventListener("scroll", fitViewport);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus?.();
      // Programmatic close (button, Escape, order placed): drop our history
      // entry too, so the next Back does not appear to do nothing. Deferred so
      // a StrictMode remount or an immediately-opened sheet can claim it first.
      if (window.history.state?.[HISTORY_FLAG]) {
        window.setTimeout(() => {
          if (openSheets === 0 && window.history.state?.[HISTORY_FLAG]) window.history.back();
        }, 0);
      }
    };
  }, [open]);

  if (!open) return null;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onCloseRef.current();
      return;
    }
    if (event.key !== "Tab" || !panelRef.current) return;
    const focusables = Array.from(
      panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div ref={viewportRef} className="fixed inset-x-0 top-[var(--sheet-top,0px)] z-40 flex h-[var(--sheet-height,100dvh)] items-end justify-center sm:items-center sm:p-4">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-espresso/55 backdrop-blur-[2px] animate-fade"
        onClick={() => onCloseRef.current()}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className="relative max-h-[92%] w-full overflow-y-auto rounded-t-sheet border border-line/80 bg-surface shadow-lift outline-none animate-rise sm:max-w-md sm:rounded-sheet"
      >
        <div aria-hidden className="mx-auto mt-2 h-1 w-10 rounded-full bg-line-strong sm:hidden" />
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-surface/95 px-4 py-3 backdrop-blur">
          <h2 id={titleId} className="display text-lg font-semibold">
            {title}
          </h2>
          <button
            className="btn btn-ghost btn-icon !min-h-10"
            aria-label="Close"
            onClick={() => onCloseRef.current()}
          >
            <CloseIcon size={18} />
          </button>
        </div>
        <div className="px-4 py-4">{children}</div>
        {footer && (
          <div className="sticky bottom-0 border-t border-line bg-surface px-4 py-3 pb-safe">{footer}</div>
        )}
      </div>
    </div>
  );
}
