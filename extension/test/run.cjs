const {spawnSync, execFileSync} = require("node:child_process");
const {mkdtempSync, mkdirSync, writeFileSync} = require("node:fs");
const {tmpdir} = require("node:os");
const path = require("node:path");

const exe = process.env.VSCODE_EXECUTABLE;
if (!exe) throw Error("Set VSCODE_EXECUTABLE to the VS Code Electron executable.");
const scratch = mkdtempSync(path.join(tmpdir(), "change-review-it-"));
const checkout = path.join(scratch, "checkout");
const data = path.join(scratch, "profile");
const extension = path.resolve(__dirname, "..");
const python = process.env.CHANGE_REVIEW_TEST_PYTHON || "python";
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_CONFIG_/u.test(name)));
const git = (...args) => execFileSync("git", args, {cwd: checkout, env, encoding: "utf8"}).trim();
mkdirSync(path.join(data, "User"), {recursive: true});
if (process.env.CHANGE_REVIEW_TEST_DEMO === "1") {
  execFileSync(python, ["-B", path.join(extension, "..", "examples", "create_demo.py"), checkout], {env, stdio: "inherit"});
} else {
  mkdirSync(path.join(checkout, "src"), {recursive: true});
  git("init", "-qb", "trunk");
  git("config", "user.name", "Review Integration");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(path.join(checkout, "src/api.mjs"), "export const getPath = () => '/v1/tasks';\n");
  writeFileSync(path.join(checkout, "README.md"), "# Local service\n");
  git("add", ".");
  git("commit", "-qm", "Before edit");
  writeFileSync(path.join(checkout, "src/api.mjs"), "export const getPath = () => '/v2/tasks';\n");
  writeFileSync(path.join(checkout, "README.md"), "# Local service\n\nUse the new endpoint.\n");
}
writeFileSync(path.join(data, "User", "settings.json"), JSON.stringify({
  "workbench.startupEditor": "none", "window.restoreWindows": "none", "update.mode": "none",
  "extensions.autoUpdate": false, "extensions.autoCheckUpdates": false, "telemetry.telemetryLevel": "off",
  "security.workspace.trust.enabled": false, "git.autofetch": false, "changeReview.python": python,
}));
const result = spawnSync(exe, [
  checkout, "--user-data-dir", data, "--extensions-dir", path.join(scratch, "extensions"),
  "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-telemetry", "--disable-workspace-trust",
  "--extensionDevelopmentPath=" + extension, "--extensionTestsPath=" + path.join(__dirname, "suite.cjs"),
], {env: {...env, CHANGE_REVIEW_TEST_PYTHON: python}, timeout: 120000, stdio: "inherit"});
if (result.error) console.error(result.error);
console.log("Integration profile:", scratch);
process.exit(result.status ?? 1);
