import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

/** Tables one cron invocation reads, from a database with no devices and today's digest already stored, so nothing reaches the network. */
async function tablesRead(cron: string): Promise<string> {
  const tables = new Set<string>();
  const statement = (sql: string) => {
    const read = <T>(result: T) => async () => (tables.add(/FROM (\w+)/.exec(sql)![1]), result);
    return { bind: () => statement(sql), first: read({}), all: read({ results: [] }) };
  };
  const pending: Promise<unknown>[] = [];
  await worker.scheduled({ cron } as ScheduledController, { DB: { prepare: statement } } as never, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as never);
  await Promise.all(pending);
  return [...tables].sort().join(", ");
}

// Intent (digest over the free plan's CPU limit): a digest build Cloudflare stops for CPU must not cancel the review or morning pushes.
describe("scheduled", () => {
  it("runs the digest build and the pushes in separate cron invocations", async () => {
    const { crons } = unstable_readConfig({ config: fileURLToPath(new URL("../wrangler.toml", import.meta.url)) }).triggers;
    const reads = await Promise.all(crons.map(tablesRead));
    expect(reads.sort()).toEqual(["devices", "digests"]);
  });
});
