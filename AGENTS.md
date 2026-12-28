# Metis

- **Node.js:** Use the project’s pinned version or the current LTS if none is pinned.
- **TypeScript:** Enable strict mode. Prefer `unknown` over `any` and narrow types before use.
- **pnpm:** Use `pnpm` for dependencies and scripts. Commit `pnpm-lock.yaml` with dependency changes.
- **Biome:** Use Biome for formatting and linting. Keep all lockfiles (including `pnpm-lock.yaml`, `package-lock.json`, and `skills-lock.json`) excluded from Biome; never format lockfiles. Once installed, run `pnpm exec biome check --write .` and review the changes.
- **Testing:** Add or update tests for behavior changes. Run available type checks and tests before committing.
- **Commits:** Follow Conventional Commits: `type(scope): description`. Scope is optional. Use a concise, imperative summary, e.g. `fix(scoring): handle missing player stats`.
