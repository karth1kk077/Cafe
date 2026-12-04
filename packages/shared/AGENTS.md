# Shared

## Overview

This workspace holds the Zod schemas and domain types used by both the API and the web app.

## Stack

- **Runtime**: TypeScript, ESM, Zod 4
- **Build**: TypeScript project references, output in `dist/`

## Commands

- `npm run build -w @cafe/shared`
- `npm run dev -w @cafe/shared`

## Conventions

- Add request and response schemas here when an API contract changes.
- Keep the schemas tool agnostic. No Express or React imports.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
