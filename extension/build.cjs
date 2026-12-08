const esbuild = require("esbuild");
const fs = require("node:fs/promises");
const path = require("node:path");

const project = path.resolve(__dirname, "..");
const dist = path.join(__dirname, "dist");
async function build() {
  await fs.mkdir(dist, {recursive: true});
  // These two directories contain only vendored build outputs. Start fresh
  // so a removed instruction file cannot survive into an updated VSIX.
  await Promise.all(["python", "skills"].map((name) =>
    fs.rm(path.join(dist, name), {recursive: true, force: true})));
  const sources = ["webview/model.js", "webview/expression.js", "webview/dom.js", "webview/widgets.js",
    "webview/card.js", "webview/review-data.js", "webview/map.js"];
  const webview = await Promise.all(sources.map((file) => fs.readFile(path.join(project, file), "utf8")));
  const browser = await fs.readFile(path.join(__dirname, "src/browser.js"), "utf8");
  const style = await fs.readFile(path.join(project, "webview/card.css"), "utf8");
  const mapStyle = await fs.readFile(path.join(project, "webview/map.css"), "utf8");
  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(__dirname, "src/extension.ts")],
      bundle: true, platform: "node", target: "node20", external: ["vscode"],
      outfile: path.join(dist, "extension.js"),
    }),
    esbuild.build({
      stdin: {contents: webview.concat(browser).join("\n"), loader: "js"},
      bundle: false, target: "es2022", outfile: path.join(dist, "card.js"),
    }),
    fs.writeFile(path.join(dist, "card.css"), style + "\n" + mapStyle +
      "\n" + await fs.readFile(path.join(__dirname, "src/panel.css"), "utf8")),
    fs.copyFile(path.join(project, "LICENSE"), path.join(__dirname, "LICENSE")),
    fs.cp(path.join(project, "patchhutch"), path.join(dist, "python", "patchhutch"), {
      recursive: true, filter: (file) => !file.includes("__pycache__"),
    }),
    fs.cp(path.join(project, ".agents", "skills", "patchhutch"), path.join(dist, "skills", "patchhutch"), {recursive: true}),
    fs.cp(path.join(project, "change_review"), path.join(dist, "python", "change_review"), {
      recursive: true, filter: (file) => !file.includes("__pycache__"),
    }).then(() => fs.copyFile(
      path.join(project, ".agents", "skills", "patchhutch", "SKILL.md"),
      path.join(dist, "python", "change_review", "SKILL.md"),
    )).then(() => fs.cp(path.join(project, ".agents", "skills", "patchhutch", "references"),
      path.join(dist, "python", "change_review", "references"), {recursive:true})),
  ]);
}
build().catch((error) => { console.error(error); process.exitCode = 1; });
