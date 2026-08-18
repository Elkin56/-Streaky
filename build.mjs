import { build } from "esbuild";
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";

/* Сборка фронтенда в один public/index.html: React вшивается внутрь,
   так что статике не нужны ни CDN, ни отдельные чанки. */

const result = await build({
  entryPoints: ["src/entry.jsx"],
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2020"],
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});

const js = result.outputFiles[0].text;
const shell = readFileSync("src/index.template.html", "utf8");

if (js.includes("</script")) throw new Error("bundle contains </script — нужен экранированный вывод");

writeFileSync("public/index.html", shell.replace("/*BUNDLE*/", () => js));
copyFileSync("src/icon.svg", "public/icon.svg");
copyFileSync("src/manifest.webmanifest", "public/manifest.webmanifest");

console.log(`public/index.html — ${(js.length / 1024).toFixed(0)} KB JS`);
