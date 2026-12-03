# Recruitment Management System (RMS)

A modular monolith web application designed for enterprise recruitment management, built with Next.js, NestJS, and TypeScript within a pnpm workspace.

## Documentation & Architecture (Single Source of Truth)

All project blueprints, architecture definitions, database schemas, and official decisions are maintained in the [`docs/`](./docs) directory:

- [Project Blueprint Pack & Setup Guide](./docs/README.md)
- [Project Overview & Scope](./docs/PROJECT.md)
- [Architecture Blueprint](./docs/ARCHITECTURE.md)
- [Database Schema & Constraints](./docs/DATABASE.md)
- [RBAC & Permissions](./docs/RBAC.md)
- [UI/UX Design System](./docs/UI-UX.md)
- [Security Blueprint](./docs/SECURITY.md)

## Runtime Baseline (Decision PO-4B.5-04)

- **Official Development & Target Production Runtime:** Node.js `v24.22.2` (Node.js 24 LTS, pinned in [`.nvmrc`](./.nvmrc), engine constraint `>=24.22.2 <25`; supersedes historical Node.js 20 minimum).
- **Package Manager:** `pnpm@12.11.2` (`>=9.0.0`).
- **Native Runtime Features:** Native `node:zlib.crc32` is permitted under Node.js 24 LTS.

## Quick Start (Phase 0 Monorepo)

```bash
# Install dependencies
pnpm install

# Run all applications concurrently (Web :3000, API :4000, Worker)
pnpm dev

# Verification
pnpm typecheck
pnpm lint
pnpm build
```

For detailed setup instructions, project principles, and operational guides, please refer directly to [`docs/README.md`](./docs/README.md).
