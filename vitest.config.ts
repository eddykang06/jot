import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// cloudflare:workers exists only inside the Workers runtime, so unit tests load a stand-in with the same constructor.
export default defineConfig({
  resolve: { alias: { "cloudflare:workers": fileURLToPath(new URL("./test/workers-stub.ts", import.meta.url)) } },
});
