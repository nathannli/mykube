// Runs the legacy domain tests again, with their imports sent to the TypeScript port.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const ported = new Map(["logic", "xlsx"].map((name) => [
  new URL(`../site/${name}.js`, import.meta.url).href,
  new URL(`../frontend/src/domain/${name}.ts`, import.meta.url).href,
]));
const legacy = await Promise.all([...ported.keys()].map((url) => import(`${url}?legacy`)));
const redirected = new Set();

registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    if (!ported.has(result.url)) return result;
    redirected.add(result.url);
    return { url: ported.get(result.url), format: "module-typescript", shortCircuit: true };
  },
});

await import("./logic.test.mjs");
await import("./xlsx.test.mjs");

test("domain port: the tests above ran on TypeScript, which has the legacy exports", async () => {
  assert.equal(redirected.size, ported.size);
  const port = await Promise.all([...ported.values()].map((url) => import(url)));
  assert.deepEqual(port.map(Object.keys), legacy.map(Object.keys));
});
