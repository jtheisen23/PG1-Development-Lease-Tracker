import { Hono } from "hono";
import { requireUser } from "./auth";
import type { AppBindings } from "./env";
import { HttpError } from "./http";
import { adminRoutes } from "./routes/admin";
import { authRoutes, userRoutes } from "./routes/auth";
import { documentRoutes, extractionRoutes } from "./routes/documents";
import { locationRoutes } from "./routes/locations";
import { cleanupRoutes, criticalDateRoutes, leaseTermRoutes, rentRoutes } from "./routes/records";
import { reportRoutes } from "./routes/reports";
import { exclusionRoutes, tabRoutes } from "./routes/tabs";

const app = new Hono<AppBindings>();

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Something went wrong on the server. The error has been logged." }, 500);
});

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

// Public: sign-in and first-run setup.
app.route("/api/auth", authRoutes);

// Everything else requires a signed-in user.
app.use("/api/*", requireUser);
app.route("/api/users", userRoutes);
app.route("/api/locations", locationRoutes);
app.route("/api/lease-terms", leaseTermRoutes);
app.route("/api/critical-dates", criticalDateRoutes);
app.route("/api/rent", rentRoutes);
app.route("/api/cleanup", cleanupRoutes);
app.route("/api/documents", documentRoutes);
app.route("/api/extraction", extractionRoutes);
app.route("/api/reports", reportRoutes);
app.route("/api/tabs", tabRoutes);
app.route("/api/exclusions", exclusionRoutes);
app.route("/api", adminRoutes);

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
export { ExtractionWorkflow } from "./extraction/workflow";
