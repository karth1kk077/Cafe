import { useEffect, useMemo, useState, type SyntheticEvent } from "react";
import { formatMoney, type PublicMenuItem, type PublicMenuResponse } from "../../lib/api";
import { bistroCategories } from "./bistroCategories";

const framePath = `${import.meta.env.BASE_URL}bistro-menu/index.html`;
const groupById = new Map(Object.entries(bistroCategories).map(([group, id]) => [id, group]));
const groupByName = new Map([
  ["coffee", "coffee"], ["hot coffee", "coffee"], ["iced coffee", "coffee"], ["cold brew", "coffee"],
  ["more drinks", "other-drinks"], ["non-coffee", "other-drinks"], ["cream", "other-drinks"],
  ["matcha", "other-drinks"], ["shakes", "other-drinks"],
  ["snacks", "snacks"], ["quick bites", "snacks"], ["starters", "snacks"],
  ["burgers & sandwiches", "burgers-sandwiches"], ["burgers", "burgers-sandwiches"],
  ["sandwiches", "burgers-sandwiches"], ["open toast", "burgers-sandwiches"],
  ["pizza & pasta", "pizza-pasta"], ["pizzas", "pizza-pasta"], ["pasta", "pizza-pasta"],
  ["bowls & salads", "bowls-salads"], ["rice bowls", "bowls-salads"], ["salads", "bowls-salads"],
  ["desserts", "desserts"],
]);

function getCards(menu: PublicMenuResponse) {
  const cards = menu.categories.flatMap((category) => {
    const importedGroup = groupById.get(category.id);
    const group = importedGroup ?? groupByName.get(category.name.trim().toLowerCase()) ?? "all";
    return category.items.map((item) => ({ item, group, imported: Boolean(importedGroup) }));
  });

  // The design interleaves items from several groups. Keep its global order in All.
  return cards.sort((left, right) => {
    if (left.imported !== right.imported) return left.imported ? -1 : 1;
    return left.imported ? (left.item.sortOrder ?? 0) - (right.item.sortOrder ?? 0) : 0;
  });
}

export function BistroMenu({
  menu,
  itemCount,
  cartLocked,
  onAddItem,
  onOpenCart,
  onOpenOrders,
}: {
  menu: PublicMenuResponse | undefined;
  itemCount: number;
  cartLocked: boolean;
  onAddItem: (item: PublicMenuItem) => void;
  onOpenCart: () => void;
  onOpenOrders: () => void;
}) {
  const [frame, setFrame] = useState<Document | null>(null);
  const cards = useMemo(() => (menu ? getCards(menu) : []), [menu]);

  function onLoad(event: SyntheticEvent<HTMLIFrameElement>) {
    const document = event.currentTarget.contentDocument;
    if (document?.getElementById("phone-frame")) setFrame(document);
  }

  useEffect(() => {
    if (!frame || !menu) return;
    const currency = menu.settings.currency;
    const items = cards.map(({ item, group }) => {
      const available = item.isAvailable !== false;
      const hasChoices = item.variants.length > 0 || item.addons.length > 0;
      const metadata = [
        ...item.dietaryTags,
        item.description,
        item.allergens.length ? `Contains ${item.allergens.join(", ")}` : undefined,
        available ? undefined : "Sold out",
      ].filter(Boolean).join(" · ");
      const price = currency === "INR" && item.priceMinor % 100 === 0
        ? `₹${item.priceMinor / 100}`
        : formatMoney(item.priceMinor, currency);

      return {
        id: item.id, group, name: item.name, metadata, price, imageUrl: item.imageUrl,
        canAdd: available && !cartLocked,
        actionLabel: hasChoices ? `Choose options for ${item.name}` : `Add ${item.name} to order`,
      };
    });
    frame.dispatchEvent(new CustomEvent("cafe-menu-data", { detail: items }));
  }, [frame, menu, cards, cartLocked]);

  useEffect(() => {
    frame?.dispatchEvent(new CustomEvent("cafe-cart-count", { detail: itemCount }));
  }, [frame, itemCount]);

  useEffect(() => {
    if (!frame) return;
    function onAction(event: Event) {
      const { action, itemId } = (event as CustomEvent<{ action: string; itemId?: string }>).detail;
      switch (action) {
        case "cart":
          onOpenCart();
          break;
        case "orders":
          onOpenOrders();
          break;
        case "add": {
          const card = cards.find(({ item }) => item.id === itemId);
          if (!cartLocked && card && card.item.isAvailable !== false) onAddItem(card.item);
          break;
        }
      }
    }
    frame.addEventListener("cafe-menu-action", onAction);
    return () => frame.removeEventListener("cafe-menu-action", onAction);
  }, [cards, cartLocked, frame, onAddItem, onOpenCart, onOpenOrders]);

  return (
    <iframe
      title="Café food ordering menu"
      src={framePath}
      onLoad={onLoad}
      className="block h-dvh min-h-80 w-full max-w-[390px] border-0"
    />
  );
}
