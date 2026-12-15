# Contributing to energy-attestation-sdk

Thank you for your interest in contributing. This document covers everything you need to get started.

---

## Table of Contents

- [Getting started](#getting-started)
- [Project structure](#project-structure)
- [Development workflow](#development-workflow)
- [Scripts](#scripts)
- [Code standards](#code-standards)
- [Testing guidelines](#testing-guidelines)
- [Submitting a pull request](#submitting-a-pull-request)
- [Reporting bugs](#reporting-bugs)
- [Security vulnerabilities](#security-vulnerabilities)

---

## Getting started

### Prerequisites

- Node.js ^22.18 || ^24.11 || >=26 to develop, build and run the tests (tsup 9 requires this range; vitest 5 accepts ^22.12 || ^24 || >=26; CI uses Node 22). The published package itself still supports Node >= 18.
- npm >= 9
- An ethers.js v6 compatible environment

### Setup

```bash
git clone https://github.com/suno-finance/energy-attestation-sdk-js.git
cd energy-attestation-sdk-js
npm install
```

Verify everything works:

```bash
npm run lint && npm run typecheck && npm test && npm run build && npm run format:check
```

---

## Project structure

```
src/
  index.ts                  # Public exports
  EnergySDK.ts              # Main SDK entry point
  EnergyQuery.ts            # Standalone subgraph query client
  analytics.ts              # Day aggregation and integrity check (pure helpers)
  errors.ts                 # Error classes and ContractErrorCode enum
  revertData.ts             # decodeRevertData (raw revert data -> ContractRevertError)
  registryEvents.ts         # decodeRegistryEvent
  networks.ts               # Per-network addresses, RPC URLs, chain IDs
  types.ts                  # Shared TypeScript types
  modules/
    AttestationModule.ts    # attest, overwriteAttestation, attestBatch, etc.
    AttesterModule.ts       # addAttester, removeAttester, etc.
    EnergyTypeModule.ts     # registerEnergyType, transferEnergyTypeAdmin, etc.
    ProjectModule.ts        # createProject, deregisterProject, etc.
    WatcherModule.ts        # createWatcher, ownership, suspension
    ReadModule.ts           # All view/read-only contract calls
  abi/
    EnergyRegistry.ts       # ABI for the EnergyRegistry contract
    EnergyAttestationResolver.ts
examples/                   # Runnable examples, type-checked by `npm run typecheck`
scripts/
  check-readme-snippets.mjs # Type-checks every typescript block of README.md
test/
  modules/                  # Unit tests mirroring src/modules/
  *.test.ts                 # Cross-cutting tests (registry-v2, analytics, events, errors, ...)
  helpers/
    mocks.ts                # Shared mock factories (createMockContext, getMock, etc.)
    rpcErrors.ts            # Real ethers errors from a stubbed JSON-RPC transport
```

---

## Development workflow

1. **Fork** the repository and create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```
2. Make your changes — keep commits focused and atomic.
3. Run the full check suite before opening a PR:
   ```bash
   npm run lint && npm run typecheck && npm test && npm run build && npm run format:check
   ```
4. Push your branch and open a pull request against `main`.

---

## Scripts

| Command                | Description                                                        |
| ---------------------- | ------------------------------------------------------------------ |
| `npm run build`        | Compile CJS + ESM output with tsup                                 |
| `npm test`             | Run all tests once                                                 |
| `npm run test:watch`   | Run tests in watch mode                                            |
| `npm run lint`         | Run ESLint                                                         |
| `npm run format`       | Format all files with Prettier                                     |
| `npm run format:check` | Check formatting without writing                                   |
| `npm run typecheck`    | Type check `src`, `examples` and every README code block (no emit) |
| `npm run check:docs`   | Only the README code-block check                                   |

---

## Code standards

### TypeScript

- Strict mode is enabled — no `any`, no implicit returns, no unused variables.
- Use `type` imports: `import type { Foo } from "./foo.js"`.
- Unused parameters must be prefixed with `_` (e.g. `_newImplementation`).
- All public-facing functions and types should have JSDoc comments.

### Linting

ESLint 10 with `typescript-eslint` strict rules. Key enforced rules:

- `@typescript-eslint/no-explicit-any`
- `@typescript-eslint/consistent-type-imports`
- `@typescript-eslint/no-unused-expressions`

Run `npm run lint` to check. Most issues are auto-fixable with `npm run lint -- --fix`.

### Formatting

Prettier with the project `.prettierrc`. Run `npm run format` before committing. The CI workflow does not run `format:check`, so check formatting locally before opening a PR (`npm run format:check`).

---

## Testing guidelines

- **Framework:** Vitest
- **All contract interactions are mocked** — no live RPC calls in tests. Use `createMockContext()` from `test/helpers/mocks.ts`.
- **Coverage expectations:**
  - Every module method needs at least: happy path, correct args passed, `ConfigurationError` for invalid input (where applicable), `ContractRevertError` for on-chain revert decoding.
  - Gas estimation methods follow the same pattern.
- **Test file location:** module tests live in `test/modules/` (named after the module area, for example `watcher.test.ts`, `energy-type.test.ts`, with a `-gas` companion for estimates); cross-cutting behavior (registry v2, analytics, events, errors) lives in `test/*.test.ts`.

### Adding a test

```typescript
import { describe, it, expect } from "vitest";
import { createMockContext, getMock } from "../helpers/mocks.js";
import { MyModule } from "../../src/modules/MyModule.js"; // illustrative: use the module you are testing

describe("MyModule", () => {
  it("returns expected result", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "myMethod").mockResolvedValue(42n);

    const mod = new MyModule(ctx);
    const result = await mod.myMethod(1);

    expect(result).toBe(42n);
  });
});
```

---

## Submitting a pull request

- **One concern per PR** — bug fix, feature, or refactor. Not all three.
- **Update the changelog** — describe your change under the topmost section of `CHANGELOG.md`; if the latest version is already released, add a `## [Unreleased]` section above it.
- **Update docs** — if you add or change a public method, update the API Reference table in `README.md`. Every ` ```typescript ` block of the README is compiled against the source by `npm run check:docs` (part of `npm run typecheck` and CI), and every top-level `interface` / `type` declared in a block must be an exported type and is asserted strictly identical to it (so a documented type that is not exported fails the check). Prose, tables and comments are not checked. A nested interface/type, enum, class or namespace member that reuses an exported type's name also fails. Any TS/JS-like fence other than `typescript` / `ts` (for example `tsx`, `js`) fails too: put `<!-- docs:skip <reason> -->` on the line before a fence only for pseudo-code, with a reason.
- **Tests required** — PRs without tests for new behavior will not be merged.
- The CI must pass (lint + typecheck + tests + build) before review, and `npm run format:check` should be clean (CI does not check it).

---

## Reporting bugs

Open a [GitHub issue](https://github.com/suno-finance/energy-attestation-sdk-js/issues) with:

- SDK version (`npm list energy-attestation-sdk`)
- Node.js version (`node -v`)
- Minimal reproduction (code snippet or repo)
- Expected vs actual behavior
- Full error message and stack trace if applicable

---

## Security vulnerabilities

**Do not open a public issue for security vulnerabilities.**

Report it privately through GitHub (repository **Security** tab, "Report a vulnerability") instead. See [SECURITY.md](SECURITY.md) for what to include and what is in scope.
