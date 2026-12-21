/** Bundle the app into one self-contained `dist/index.html` that also works from file://. */
import { dirname, fromFileUrl, join } from "@std/path";

const root = join(dirname(fromFileUrl(import.meta.url)), "..");

export async function build(): Promise<string> {
  const out = join(root, "dist");
  await Deno.mkdir(out, { recursive: true });
  const bundle = join(out, "app.js");
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["bundle", "--platform", "browser", "--minify", "-o", bundle, join(root, "src/main.ts")],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr));
  const js = await Deno.readTextFile(bundle);
  const css = await Deno.readTextFile(join(root, "web/app.css"));
  const notices = await Promise.all(
    ["LICENSE", "THIRD_PARTY_NOTICES.md"].map((name) => Deno.readTextFile(join(root, name))),
  );
  const html = (await Deno.readTextFile(join(root, "web/index.html")))
    .replace("/*NOTICES*/", () => "\n" + notices.join("\n\n").replaceAll("-->", "--&gt;") + "\n")
    .replace("/*CSS*/", () => css)
    .replace("/*JS*/", () => js.replaceAll("</script", "<\\/script"));
  const file = join(out, "index.html");
  await Deno.writeTextFile(file, html);
  return file;
}

if (import.meta.main) {
  const file = await build();
  console.log(`built ${file} (${((await Deno.stat(file)).size / 1024).toFixed(0)} kB)`);
}
