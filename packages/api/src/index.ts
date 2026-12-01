import { serve } from "@hono/node-server";
import { app } from "./server.js";
import { startCronJobs } from "./lib/cron.js";
import { env } from "./lib/env.js";
import { scenarioWorkerProblem } from "./lib/scenario-launch.js";

const port = parseInt(process.env.PORT || "3000", 10);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Lasagna API running on http://localhost:${info.port}`);
  // Say which tenancy mode actually resolved. Single-tenant makes every signup
  // an operator, so it must be visible in the boot log rather than inferred
  // from config nobody re-reads.
  console.log(
    env.MULTI_TENANT
      ? "Tenancy: multi-tenant. Signup never grants admin."
      : "Tenancy: SINGLE-TENANT (MULTI_TENANT=false). Every new signup becomes an admin.",
  );
  // A missing worker URL in production leaves scenario writes to run after
  // their response, where Cloud Run throttles them. Say so at every boot.
  const scenarioWorker = scenarioWorkerProblem();
  if (scenarioWorker) console.error(`[scenario] CONFIG: ${scenarioWorker}`);
  startCronJobs();
});
