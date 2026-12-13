import { z } from "zod";
import { runtime } from "./runtime.js";
import { server } from "./server.js";

async function main() {
  const {
    db,
    routes,
    pump: reconcile,
    host,
    port,
    mode,
  } = await runtime(process.env, process.argv[2] === "--hosted");
  const app = server(routes);
  let busy = false;
  const pump = async () => {
    if (!reconcile || busy) return;
    busy = true;
    try {
      await reconcile();
    } catch {
      console.error("Controller reconciliation unavailable. Automatic landing withheld.");
    } finally {
      busy = false;
    }
  };
  app.listen(port, host, () => {
    console.log("Anti-slop line listening in " + mode + " mode");
    void pump();
  });
  const timer = reconcile ? setInterval(pump, 15000) : undefined;
  const stop = () => {
    clearInterval(timer);
    app.close(() => void db.end());
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch((error) => {
  if (error instanceof z.ZodError)
    console.error(
      "Configuration rejected",
      error.issues.map((issue) => issue.path.join(".")),
    );
  else console.error("Startup rejected. Verify configuration, role grants and protected policy.");
  process.exitCode = 1;
});
