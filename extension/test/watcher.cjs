// Simulate VS Code events in the production branch. Build the actual host in memory.
const fs = require("node:fs");
const vm = require("node:vm");
const os = require("node:os");
const path = require("node:path");
const {setTimeout: sleep} = require("node:timers/promises");
const extension = path.resolve(__dirname, "..");
const esbuild = require(path.join(extension,"node_modules/esbuild"));
const src = path.join(extension,"src");
const hostSource = fs.readFileSync(path.join(src, "extension.ts"),"utf8");
const code = esbuild.buildSync({
  stdin: {contents:hostSource+"\nexport { Review, Repository };", loader:"ts", resolveDir:src},
  platform:"node", format:"cjs", bundle:true, external:["vscode"],write:false
}).outputFiles[0].text;
const watches = new Map();
const noop = () => ({});
const stub = obj => new Proxy(obj,{get:(target,k)=>k in target ? target[k] : noop});
const vscode = {
  ConfigurationTarget:{Global:1}, ViewColumn:{One:1,Two:2}, TreeItem:class {}, EventEmitter:class {}, ThemeColor:class {},
  StatusBarAlignment:{},OverviewRulerLane:{}, ExtensionMode:{Test:3}, Uri:{file:fsPath=>({fsPath,scheme:"file"})},
  commands:stub({}),languages:stub({}),window:stub({tabGroups:stub({}),createOutputChannel:()=>({appendLine:()=>{}})}),
  workspace:stub({workspaceFolders:[],getConfiguration:()=>({get:(k,fallback)=>k==="autoImportAiReplies"?true:fallback}),createFileSystemWatcher:pattern=>{
    const listeners = {};
    watches.set(pattern,listeners);
    return {onDidCreate:fn=>listeners.create=fn,onDidChange:fn=>listeners.change=fn,onDidDelete:fn=>listeners.delete=fn};
  }})
};
const mod = {exports:{}};
vm.runInNewContext(code,{module:mod,require:name=>name==="vscode"?vscode:require(name),__dirname:src,
  setTimeout,clearTimeout,process,Buffer,console,structuredClone});
const {Review,Repository} = mod.exports;
async function run(dir) {
  const assert = require("node:assert/strict");
  require("node:child_process").execFileSync("git", ["init", "-q"], {cwd:dir});
  fs.writeFileSync(path.join(dir, ".gitignore"), "build/\n");
  const review = new Review({extensionMode:1,subscriptions:[]});
  const repo = new Repository(vscode.Uri.file(dir),dir);
  repo.base="a".repeat(40);
  review.repo=repo;
  const cfg = vscode.workspace.getConfiguration, ask = vscode.window.showInformationMessage;
  const asked = new Map(), choices = [], published = review.publish;
  review.context.globalState = {get:key=>asked.get(key),update:(key,value)=>asked.set(key,value)};
  vscode.workspace.getConfiguration = () => ({inspect:()=>({}),update:(...args)=>choices.push(args)});
  vscode.window.showInformationMessage = async (_q,_detail,yes,no) => choices.length ? no : yes;
  review.publish = () => {};
  await review.configureSync(true);
  await review.configureSync(true);
  await review.configureSync(false);
  assert.deepEqual(choices, [["autoImportAiReplies",true,1],["autoImportAiReplies",false,1]]);
  const setting = require("../package.json").contributes.configuration.properties["changeReview.autoImportAiReplies"];
  assert.equal(setting.default,false);
  assert.equal(setting.scope,"machine");
  vscode.workspace.getConfiguration = cfg;
  vscode.window.showInformationMessage = ask;
  review.publish = published;
  console.log("First-use choice once, explicit switch, global target, default off and machine scope");
  fs.mkdirSync(repo.data);
  const before={base_commit:repo.base,decisions:{"C-001":{decision:"approved",hunk_decisions:{"h-11111111":{decision:"approved"}}}}};
  fs.writeFileSync(path.join(repo.data,"changes.json"),JSON.stringify(repo.authored));
  fs.writeFileSync(path.join(repo.data,"decisions.json"),JSON.stringify(before));
  await repo.persist({"C-001":{decision:"rejected"}},before);
  const history=path.join(repo.data,"history");
  const backup=JSON.parse(fs.readFileSync(path.join(history,fs.readdirSync(history)[0]),"utf8"));
  assert.deepEqual(backup.decisions,before.decisions);
  assert.equal(repo.decisions.decisions["C-001"].hunk_decisions,undefined);
  console.log("Rejection archived prior step decisions and cleared live steps");
  const ai=path.join(repo.data,"ai");
  const a=path.join(ai,"feedback-a","feedback-reply.json");
  const b=path.join(ai,"feedback-b","feedback-reply.json");
  for(const file of [a,b]){
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,"{}");
  }
  let calls=[];
  review.importReview=async uri=>{
    calls.push(path.basename(path.dirname(uri.fsPath)));
    if(calls.at(-1)==="feedback-a" && calls.filter(x=>x==="feedback-a").length===1) throw Error("Another review window is writing cards. Retry after it finishes.");
  };
  const watcher=watches.get("**/.change-review/ai/feedback-*/feedback-reply.json");
  watcher.create(vscode.Uri.file(a));
  watcher.create(vscode.Uri.file(b));
  await sleep(1350);
  await review.work;
  console.log("A and B together; attempted imports",calls);
  watcher.change(vscode.Uri.file(b));
  await sleep(1350);
  await review.work;
  console.log("B unchanged after lock release; total attempts",calls);
  assert.deepEqual(calls.slice().sort(),["feedback-a","feedback-a","feedback-b"]);
  const scans=[];
  review.scan=async file=>scans.push(file??"FULL");
  const source=watches.get("**/*");
  for (let i=0;i<100;i++) source.change(vscode.Uri.file(path.join(dir,"build",i+".o")));
  await sleep(1350);
  await review.work;
  console.log("100 build file events; scan mode",scans);
  assert.equal(scans.length,0);
  vscode.window.activeTextEditor={document:{uri:vscode.Uri.file(path.join(dir,".env")),getText:()=>"SYNTHETIC_MARKER"},
    selection:{isEmpty:false,start:{line:0},end:{line:0},active:{line:0}}};
  const context = review.buildLiveContext(true);
  assert.ok(!context.active_file && !context.selection?.selected_text);
  console.log("outside reviewed files",context.active_file,context.selection?.selected_text);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(),"changeinbox-watch-"));
run(dir).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
