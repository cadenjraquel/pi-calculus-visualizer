/** Rebuild on each watch restart, then serve the standalone page. */
import { build } from "./build.ts";

console.log(`built ${await build()}`);
await import("./serve.ts");
