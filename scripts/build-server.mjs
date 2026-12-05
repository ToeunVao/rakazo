#!/usr/bin/env node
// Bundle a server entrypoint into plain JavaScript so production boots skip compiling
// TypeScript. Usage: build-server.mjs src/index.ts [src/cli/other.ts ...] -> dist/*.js
//
// Workspace packages ship TypeScript source, so they are bundled in. Everything from
// node_modules stays external, but a bare specifier only resolves from the package that
// declares it (pnpm keeps dependencies strict), not from dist/. Each one is therefore
// rewritten to the relative path of the file it resolves to from its importer.
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { promptSourceVersion } from "../packages/core/src/node/prompt-source-version.ts";
import { buildDiagramScript, buildPageRuntime } from "../packages/page-kit/src/runtime-build.ts";

const builtins = new Set(builtinModules);
const pageRuntime = await buildPageRuntime();
const apiDirectory = fileURLToPath(new URL("../apps/api", import.meta.url));

/** esbuild options for bundling `entry` into `outfile`, shared with the lazy-vendor check. */
export async function serverBuildOptions(entry, outfile) {
  const define = {
    __RAKAZO_PROMPT_SOURCE_VERSION__: JSON.stringify(
      promptSourceVersion(fileURLToPath(new URL("../", import.meta.url))),
    ),
    __RAKAZO_PAGE_RUNTIME__: JSON.stringify(pageRuntime),
  };
  if (path.resolve(entry) === path.join(apiDirectory, "src/index.ts")) {
    const apiRequire = createRequire(path.join(apiDirectory, "package.json"));
    define.__RAKAZO_DIAGRAM_SCRIPT__ = JSON.stringify(
      await buildDiagramScript(apiRequire.resolve("mermaid")),
    );
  }
  return {
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    sourcemap: true,
    // Stack traces need only the mappings; embedded sources would sit in every process's heap.
    sourcesContent: false,
    define,
    // No "module" condition: resolve externals the way Node will.
    conditions: ["node"],
    logLevel: "warning",
    plugins: [
      {
        name: "external-node-modules",
        setup(builder) {
          builder.onResolve({ filter: /^[^./]/ }, async (args) => {
            if (args.pluginData?.inner) return undefined;
            if (args.path.startsWith("node:") || builtins.has(args.path)) {
              return { path: args.path, external: true };
            }
            if (args.path.startsWith("@rakazo/")) return undefined;
            const resolved = await builder.resolve(args.path, {
              kind: args.kind,
              resolveDir: args.resolveDir,
              importer: args.importer,
              pluginData: { inner: true },
            });
            if (resolved.errors.length > 0) return { errors: resolved.errors };
            let relative = path.relative(path.dirname(outfile), resolved.path);
            if (!relative.startsWith(".")) relative = `./${relative}`;
            return { path: relative.split(path.sep).join("/"), external: true };
          });
        },
      },
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const entry of process.argv.slice(2)) {
    const outfile = path.resolve("dist", path.relative("src", entry).replace(/\.ts$/, ".js"));
    await build(await serverBuildOptions(entry, outfile));
  }
}
