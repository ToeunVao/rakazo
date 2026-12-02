#!/usr/bin/env node
/**
 * Builds a reproducible, self-contained ESM bundle for the VPS-native Google Antigravity service
 * (`dist/vps-antigravity/seda-antigravity-service.mjs`) with zero runtime `node_modules` required.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "dist/vps-antigravity");
const outFile = resolve(outDir, "seda-antigravity-service.mjs");

mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [resolve(root, "scripts/antigravity-vps-service.mjs")],
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  minify: false,
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  alias: {
    "@rakazo/adapters": resolve(root, "packages/adapters/src/cli-models/autonomous-catalog.ts"),
    "@rakazo/core": resolve(root, "packages/core/src/index.ts"),
    "@rakazo/logging": resolve(root, "packages/logging/src/index.ts"),
    "@rakazo/contracts": resolve(root, "packages/contracts/src/index.ts"),
  },
});

const content = readFileSync(outFile);
const sha256 = createHash("sha256").update(content).digest("hex");
writeFileSync(resolve(outDir, "SHA256SUMS"), `${sha256}  seda-antigravity-service.mjs\n`, "utf8");
console.log(`Built ${outFile} (${content.length} bytes, sha256=${sha256})`);
