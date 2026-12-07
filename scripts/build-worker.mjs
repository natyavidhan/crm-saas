// Bundles the background worker (src/worker/index.ts) into dist/worker.mjs for production.
// Application code (including the generated Prisma client) is bundled; npm packages stay external
// and are loaded from node_modules at runtime. Path aliases come from tsconfig.json.
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

await build({
  entryPoints: [path.join(root, "src/worker/index.ts")],
  outfile: path.join(root, "dist/worker.mjs"),
  tsconfig: path.join(root, "tsconfig.json"),
  bundle: true,
  packages: "external",
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: true,
  legalComments: "none",
  logLevel: "info",
  // Some dependencies still use require(); provide it in the ESM bundle.
  banner: { js: "import { createRequire as __crmCreateRequire } from 'node:module'; const require = __crmCreateRequire(import.meta.url);" },
});
