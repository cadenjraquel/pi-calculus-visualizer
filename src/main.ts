import { App } from "./ui/app.ts";

const app = new App();
// A handle for poking at the running app from the console or a test harness.
(globalThis as unknown as { piCalculus: App }).piCalculus = app;
