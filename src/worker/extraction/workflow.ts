import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env, ExtractionParams } from "../env";
import { PermanentExtractionError } from "./extractor";
import { extractDocumentStep, failRun, markDocumentError, prepareRun, reconcileStep } from "./pipeline";

/** Errors raised by the tracker's own rules (e.g. excluded store): retrying will not help. */
function isRuleError(err: unknown): boolean {
  return err instanceof Error && /excluded from the tracker|not added to Locations/.test(err.message);
}

/**
 * One extraction run for one store. Each document is its own durable step, so a slow or
 * rate-limited document is retried on its own and finished documents are never re-read.
 */
export class ExtractionWorkflow extends WorkflowEntrypoint<Env, ExtractionParams> {
  async run(event: WorkflowEvent<ExtractionParams>, step: WorkflowStep) {
    const { runId } = event.payload;
    try {
      const docIds = await step.do("prepare", async () => prepareRun(this.env, runId));
      for (const id of docIds) {
        try {
          await step.do(
            `extract document ${id}`,
            { retries: { limit: 3, delay: "20 seconds", backoff: "exponential" }, timeout: "20 minutes" },
            async () => extractDocumentStep(this.env, runId, id),
          );
        } catch (err) {
          await step.do(`record failure for document ${id}`, async () => {
            await markDocumentError(this.env, id, `Extraction failed after retries: ${(err as Error).message}`);
            return true;
          });
        }
      }
      await step.do(
        "reconcile and write tracker",
        { retries: { limit: 2, delay: "30 seconds", backoff: "exponential" }, timeout: "20 minutes" },
        async () => {
          try {
            const report = await reconcileStep(this.env, runId);
            return { ok: true, fields_updated: report.fields_updated.length, cleanup_added: report.cleanup_added.length };
          } catch (err) {
            if (!(err instanceof PermanentExtractionError) && !isRuleError(err)) throw err;
            await failRun(this.env, runId, (err as Error).message);
            return { ok: false, fields_updated: 0, cleanup_added: 0 };
          }
        },
      );
    } catch (err) {
      await step.do("record run failure", async () => {
        await failRun(this.env, runId, (err as Error).message ?? String(err));
        return true;
      });
    }
  }
}
