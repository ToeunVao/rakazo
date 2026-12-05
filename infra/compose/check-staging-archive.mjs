import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";

const adapters = createRequire(join(process.cwd(), "packages/adapters/package.json"));
const e2bDesktop = createRequire(adapters.resolve("@e2b/desktop"));
const sdkEntries = [
  ["Daytona", adapters.resolve("@daytona/sdk")],
  ["E2B", e2bDesktop.resolve("e2b")],
  ["Novita", adapters.resolve("novita-sandbox")],
];
const dir = await mkdtemp(join(tmpdir(), "staging-archive-"));

try {
  const source = "synthetic.txt";
  const content = "synthetic archive fixture\n";
  await writeFile(join(dir, source), content);
  for (const [sdk, entry] of sdkEntries) {
    const resolve = createRequire(entry);
    const tar = resolve("tar");
    assert.match(resolve.resolve("tar"), /[/\\]tar@8\.1\.2(?:[/\\]|_)/);
    const bytes = await buffer(Readable.fromWeb(tar.create({ cwd: dir, gzip: true }, [source])));
    const destination = join(dir, sdk);
    await mkdir(destination);
    await tar.extract({ cwd: destination, input: bytes });
    assert.equal(await readFile(join(destination, source), "utf8"), content);
    console.log(`${sdk}: tar 8.1.2 stream archive and extraction passed`);
  }

  const daytona = createRequire(sdkEntries[0][1]);
  const storage = join(sdkEntries[0][1], "..", "ObjectStorage.js");
  assert.match(await readFile(storage, "utf8"), /Readable\.fromWeb\(tarStream\)/);
  assert.equal(typeof daytona("tar").create, "function");
  console.log("Daytona upload stream adapter is present in the image");
} finally {
  await rm(dir, { recursive: true, force: true });
}
