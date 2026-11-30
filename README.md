# @gas-plugin

[![CI](https://github.com/wakita181009/gas-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/wakita181009/gas-plugin/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/wakita181009/gas-plugin/graph/badge.svg)](https://codecov.io/gh/wakita181009/gas-plugin)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Tooling for Google Apps Script projects — scaffold a new project in seconds and build with any bundler.

## Quick Start

```bash
# Scaffold a new project
npx @gas-plugin/cli create          # npm
yarn dlx @gas-plugin/cli create     # yarn
pnpm dlx @gas-plugin/cli create     # pnpm

# Or install the bundler plugin directly
npm install -D @gas-plugin/unplugin   # npm
yarn add -D @gas-plugin/unplugin      # yarn
pnpm add -D @gas-plugin/unplugin      # pnpm
```

```typescript
// vite.config.ts
import gasPlugin from "@gas-plugin/unplugin/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [gasPlugin()],
  build: {
    lib: {
      entry: "src/main.ts",
      formats: ["es"],
      fileName: () => "Code.js",
    },
  },
});
```

```bash
npx vite build
npx clasp push
```

## Packages

| Package | Description |
|---------|-------------|
| [`@gas-plugin/unplugin`](./packages/unplugin/) | Universal bundler plugin (Vite, Rollup, webpack, esbuild, Bun) |
| [`@gas-plugin/cli`](./packages/cli/) | Scaffolding CLI (`npx @gas-plugin/cli create`) |
| [`gas-vite-plugin`](./packages/gas-vite-plugin/) | Legacy Vite-only plugin (deprecated) |

## Example Apps

| App | Description |
|-----|-------------|
| [`gas-script`](./apps/gas-script/) | Basic GAS project (triggers, menus) |
| [`gas-webapp`](./apps/gas-webapp/) | GAS web app (doGet + HTML + google.script.run) |

## Development

The Node.js version is pinned in `mise.toml`; pnpm is pinned via `packageManager` in `package.json`.

```bash
mise install          # Install the pinned Node.js
pnpm install          # Install dependencies
pnpm build            # Build all packages
pnpm test             # Run tests
pnpm test:e2e         # Run E2E tests
pnpm -w run check     # Lint & format with Biome
```

## License

MIT
