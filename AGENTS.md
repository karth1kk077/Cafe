# Cafe QR Kitchen

## Stack

- **Language / Runtime**: TypeScript 5.9, Node 24, ESM, npm workspaces
- **Framework**: Express 5 with Socket.IO 4, React 19 built by Vite 8
- **Key dependencies**: Prisma 6 and PostgreSQL 18, TanStack Query 5, Tailwind CSS 4, Zod 4
- **Package manager**: npm

## Build approach

<TBD, set by /scope>

## Commands

```bash
# Install
npm install

# Dev
npm run dev

# Build and checks
npm run build
npm run typecheck
npm run lint
npm test
npm run test:e2e
```

## Specs

No `docs/specs/` directory yet. Design notes live in `docs/ARCHITECTURE.md` and `docs/DB-DESIGN.md`.

## Rules

- Never trust a client supplied session, table, or price. Session ids come from the verified token and prices from the catalog.
- Authorization lives in server middleware. UI guards are only for UX.
- Order status is derived from line items. Never write it directly.
- Item transitions go through `transitionOrderItem()` and the central table in `apps/api/src/lib/orderState.ts`.
- Money is integer minor units and basis points. Use `apps/api/src/lib/money.ts`.
- Persist to PostgreSQL before emitting a socket event. REST is the source of truth.
- Lock the row before you check it on sessions, items, and bills.
- Relative imports in the API keep the `.js` extension because the code is ESM.

## Context files

- [apps/api/AGENTS.md](apps/api/AGENTS.md): Express API, services, socket layer, and integration tests
- [apps/web/AGENTS.md](apps/web/AGENTS.md): React customer, kitchen, waiter, and admin surfaces
- [packages/shared/AGENTS.md](packages/shared/AGENTS.md): shared Zod schemas and domain types

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
