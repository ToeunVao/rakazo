import { createRequire } from "node:module";
import { basename, dirname } from "node:path";

const require = createRequire(import.meta.url);

/**
 * The page runtime (React and the kit) as one classic script. The viewer's
 * policy allows only inline scripts, so hosts fetch this text and inline it into the page.
 */
export async function buildPageRuntime(): Promise<string> {
  // Imported on use: a server bundle inlines the built runtime and never loads the bundler.
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [require.resolve("@rakazo/page-kit/runtime")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2020", "safari15"],
    minify: true,
    jsx: "automatic",
    legalComments: "eof",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const [output] = result.outputFiles;
  if (!output) throw new Error("The page runtime build produced no output.");
  return output.text;
}

/** Build Mermaid from its module graph so the browser receives the lockfile's DOMPurify. */
export async function buildDiagramScript(mermaidEntry: string): Promise<string> {
  const { build } = await import("esbuild");
  const result = await build({
    stdin: {
      contents: `import mermaid from ${JSON.stringify(`./${basename(mermaidEntry)}`)}; globalThis.mermaid = mermaid;`,
      resolveDir: dirname(mermaidEntry),
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2020", "safari15"],
    minify: true,
    legalComments: "eof",
    logLevel: "silent",
  });
  const [output] = result.outputFiles;
  if (!output) throw new Error("The diagram script build produced no output.");
  return output.text;
}
