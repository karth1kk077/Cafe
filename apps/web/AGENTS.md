

# Web

## Overview

The React single page app serves the customer QR flow plus the kitchen, waiter, and admin screens.

## Stack

- **Runtime**: React 19, Vite 8, React Router 7, TypeScript, ESM
- **UI and data**: Tailwind CSS 4, TanStack Query 5, React Hook Form, Zod 4
- **Extras**: Socket.IO client, `qrcode`, `vite-plugin-pwa`

## Commands

- `npm run dev -w @cafe/web`
- `npm run build -w @cafe/web`

## Conventions

- REST is the source of truth. Socket events only trigger a refetch.
- Route guards are for UX only. The API enforces roles and session scope.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
