import { WorkerEntrypoint } from "cloudflare:workers";
import { markDone, markLater, openJots, readImage, type Env } from "./jots";

const int = (n: unknown): number => {
  if (!Number.isInteger(n)) throw new TypeError("expected an integer");
  return n as number;
};

/**
 * jot's open jots for northstar. Only a service binding can call it: a named entrypoint has no route,
 * and the Worker's fetch handler never reaches it.
 */
export class Inbox extends WorkerEntrypoint<Env> {
  list() { return openJots(this.env); }
  done(id: number) { return markDone(this.env, int(id)); }
  later(id: number, rung: number) { return markLater(this.env, int(id), int(rung)); }
  image(id: number) { return readImage(this.env, int(id)); }
}
