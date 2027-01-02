export class WorkerEntrypoint<Env> {
  constructor(readonly ctx: unknown, readonly env: Env) {}
}
