// Standalone event-mesh worker entry (no Next.js runtime).
//
// The `worker:event-mesh` npm script sets NODE_OPTIONS=--conditions=react-server
// so the `server-only` marker package resolves to its empty react-server
// export — the same resolution Next.js applies inside Server Components.
// Without that condition, `import "server-only"` (present across the worker's
// module graph) resolves to the package's throwing default export and the
// process dies at module load under plain tsx. The web app is unaffected:
// Next sets the condition itself, and every server-only marker stays in place.
import { runEventMeshWorker } from "../src/lib/event-mesh/worker";

runEventMeshWorker().catch((error) => {
  console.error("[event-mesh] worker failed to start", error);
  process.exit(1);
});
