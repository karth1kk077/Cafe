# API

## Overview

The Express 5 API owns business rules, authorization, database transactions, and Socket.IO notifications for the cafe.

## Stack

- **Runtime**: Node 24, TypeScript, ESM, Express 5, Socket.IO 4, Zod 4
- **Data**: Prisma 6 with PostgreSQL 18
- **Tests**: Vitest 3 with Supertest integration tests

## Commands

- `npm run dev -w @cafe/api`
- `npm run build -w @cafe/api`
- `npm test -w @cafe/api`

## Conventions

- Routes parse and delegate. Services own Prisma calls and transactions.
- Use the error classes in `src/lib/errors.ts` so the central handler returns the right code.
- Keep the `.js` extension on relative imports.

## Gotchas

- The order status is derived after every item transition.
- Integration tests need the `cafe_test_db` database configured in `apps/api/vitest.config.ts`.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
