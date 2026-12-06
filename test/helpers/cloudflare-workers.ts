// Stand-in for the "cloudflare:workers" module so the Worker can be imported under Node in tests.
export class WorkflowEntrypoint<Env = unknown, _P = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
export type WorkflowEvent<P> = { payload: P; timestamp: Date; instanceId: string };
export type WorkflowStep = {
  do<T>(name: string, a: unknown, b?: unknown): Promise<T>;
};
