/** Serve the prebuilt `dist/index.html`. Run `deno task build` after changing sources. */
import { join } from "@std/path";
import { dirname, fromFileUrl } from "@std/path";

const dist = join(dirname(fromFileUrl(import.meta.url)), "..", "dist", "index.html");

const port = Number(Deno.env.get("PORT") ?? 8080);

Deno.serve({ hostname: "0.0.0.0", port }, (req) => {
  const { pathname } = new URL(req.url);
  if (pathname !== "/") return new Response("not found", { status: 404 });
  let html: string;
  try {
    html = Deno.readTextFileSync(dist);
  } catch {
    return new Response("dist/index.html not found — run `deno task build` first", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
});

console.log(`Pi Calculus Visualizer  http://localhost:${port}/`);
