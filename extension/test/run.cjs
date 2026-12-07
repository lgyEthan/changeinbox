const {spawnSync, execFileSync} = require("node:child_process");
const {mkdtempSync, mkdirSync, renameSync, writeFileSync} = require("node:fs");
const {tmpdir} = require("node:os");
const path = require("node:path");

const exe = process.env.VSCODE_EXECUTABLE;
if (!exe) throw Error("Set VSCODE_EXECUTABLE to the VS Code Electron executable.");
const scratch = mkdtempSync(path.join(tmpdir(), "change-review-it-"));
const checkout = path.join(scratch, "checkout");
const data = path.join(scratch, "profile");
const extension = path.resolve(__dirname, "..");
const python = process.env.CHANGE_REVIEW_TEST_PYTHON || "python";
const keyboard = process.env.CHANGE_REVIEW_TEST_KEYBOARD === "1";
const feedbackSides = process.env.CHANGE_REVIEW_TEST_NOTE_SIDES === "1";
const cases = process.env.CHANGE_REVIEW_TEST_CASES === "1";
const debug = keyboard || feedbackSides || cases;
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_CONFIG_/u.test(name)));
if (cases) Object.assign(env, {GIT_CONFIG_GLOBAL: require("node:os").devNull, GIT_CONFIG_NOSYSTEM: "1"});
const git = (...args) => execFileSync("git", args, {cwd: checkout, env, encoding: "utf8"}).trim();
mkdirSync(path.join(data, "User"), {recursive: true});
if (process.env.CHANGE_REVIEW_TEST_DEMO === "1") {
  execFileSync(python, ["-B", path.join(extension, "..", "examples", "create_demo.py"), checkout,
    "--locale", process.env.CHANGE_REVIEW_TEST_LOCALE || "en"], {env, stdio: "inherit"});
} else {
  mkdirSync(path.join(checkout, "src"), {recursive: true});
  git("init", "-qb", "trunk");
  git("config", "user.name", "Review Integration");
  git("config", "user.email", "test@example.invalid");
  const body = Array.from({length: 180}, (_, index) => `// Route guidance ${index + 1}`).join("\n");
  const source = (version, timeout) => `export const getPath = () => '/${version}/tasks';\n${body}\nexport const timeout = ${timeout};\n`;
  writeFileSync(path.join(checkout, "src/api.mjs"), source("v1", 1000));
  if (feedbackSides) writeFileSync(path.join(checkout, "src/old-route.mjs"), source("v1", 1000));
  writeFileSync(path.join(checkout, "README.md"), "# Local service\n");
  writeFileSync(path.join(checkout, "client.env"), "TASK_ROUTE=v1\n");
  git("add", ".");
  git("commit", "-qm", "Before edit");
  writeFileSync(path.join(checkout, "src/api.mjs"), source("v2", 3000));
  if (feedbackSides) {
    renameSync(path.join(checkout, "src/old-route.mjs"), path.join(checkout, "src/renamed-route.mjs"));
    writeFileSync(path.join(checkout, "src/renamed-route.mjs"), "// inserted before the edit\n" + source("v1", 2000));
  }
  writeFileSync(path.join(checkout, "README.md"), "# Local service\n\nUse the new endpoint.\n");
  writeFileSync(path.join(checkout, "client.env"), "TASK_ROUTE=v2\n");
}
if (cases) {
  const remote = path.join(scratch, "bare-origin.git");
  git("init", "--quiet", "--bare", remote);
  git("remote", "add", "origin", remote);
}
writeFileSync(path.join(data, "User", "settings.json"), JSON.stringify({
  "workbench.startupEditor": "none", "window.restoreWindows": "none", "update.mode": "none",
  "extensions.autoUpdate": false, "extensions.autoCheckUpdates": false, "telemetry.telemetryLevel": "off",
  "security.workspace.trust.enabled": false, "git.autofetch": false, "changeReview.python": python,
  "diffEditor.hideUnchangedRegions.enabled": false,
  ...(feedbackSides ? {"diffEditor.renderSideBySide": true, "diffEditor.useInlineViewWhenSpaceIsLimited": false} : {}),
}));
const result = spawnSync(exe, [
  checkout, "--user-data-dir", data, "--extensions-dir", path.join(scratch, "extensions"),
  ...(debug ? ["--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1"] : []),
  "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-telemetry", "--disable-workspace-trust",
  "--extensionDevelopmentPath=" + extension,
  "--extensionTestsPath=" + path.join(__dirname, feedbackSides ? "feedback-sides.cjs" : "suite.cjs"),
], {env: {...env, CHANGE_REVIEW_TEST_PYTHON: python,
  ...(debug ? {CHANGE_REVIEW_TEST_PROFILE: data} : {}),
}, timeout: 300000, stdio: "inherit"});
if (result.error) console.error(result.error);
console.log("Integration profile:", scratch);
process.exit(result.status ?? 1);
