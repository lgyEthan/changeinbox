import * as vscode from "vscode";
import {randomUUID} from "node:crypto";
import * as path from "node:path";
import type {Repository} from "./repository";

type Edit = {id: string; path: string; line: number; diff: string; kind: string; owners?: string[]};
type Tracking = {token: string; edits: Edit[]; unassigned: Edit[]; removed: Edit[]};
type Warning = {kind: string; source: string; target?: string; title?: string; state?: string; reason: string};
type Plan = {token: string; base: string; branch: string; remote: string | null; existing?: string;
  message?: string; omitted: {path: string; line: number; owners: string[]; id: string}[]; files: string[]; hunks: string[]; python_files: string[]; patch: string; warnings: Warning[]};
type Result = {commit: string; pushed: boolean; branch: string};
type Translate = (en: string, ko: string) => string;

function language(repo: Repository): Translate {
  const ko = repo.presentation.locale === "ko" || (!repo.presentation.locale && vscode.env.language.startsWith("ko"));
  return (en, kr) => ko ? kr : en;
}

function ensureSaved(repo: Repository) {
  const dirty = vscode.workspace.textDocuments.filter(d => d.isDirty &&
    (repo.relative(d.uri) || (d.isUntitled && repo.relative(vscode.Uri.file(d.uri.fsPath))) ||
      (d.uri.scheme === "file" && d.uri.fsPath.startsWith(repo.data + path.sep))));
  if (dirty.length) throw Error(language(repo)("Save all modified review files first. ", "수정한 파일을 먼저 저장하세요. ") +
    dirty.map(d => vscode.workspace.asRelativePath(d.uri)).join(", "));
}

function plain(text: string) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ");
}

function warningText(w: Warning, t: Translate) {
  const kinds: Record<string, string> = {
    requires: t("requires", "필요한 케이스"), peers: t("release together", "함께 배포해야 하는 케이스"),
    conflicts: t("conflicts with", "충돌"), syntax: t("Python syntax", "Python 구문 오류"),
    symbol: t("missing Python definition", "빠진 Python 정의"),
    import: t("possible missing local module", "누락 가능성이 있는 로컬 모듈"),
    metadata: t("excluded file rename or mode", "제외된 이름·모드 변경"),
    revision: t("open revision", "미해결 수정 요청"),
  };
  const states: Record<string, string> = {pending: "미검토", stale: "재검토 필요", hold: "보류",
    rejected: "반려", revise: "수정 요청", approved: "승인"};
  const target = w.target ? " " + w.target + " " + plain(w.title ?? "") +
    " (" + t(w.state!, states[w.state!] ?? w.state!) + ")" : "";
  return plain(w.source) + " · " + kinds[w.kind] + target + (w.reason ? " — " + plain(w.reason) : "");
}

/** Webview messages select a workflow only. Native UI owns all Git inputs and consent. */
export class CaseActions {
  private readonly previews = new Map<string, string>();

  constructor(context: vscode.ExtensionContext) {
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider("changeinbox-preview", {
      provideTextDocumentContent: uri => this.previews.get(uri.toString()) ?? "",
    }), vscode.workspace.onDidCloseTextDocument(d => this.previews.delete(d.uri.toString())));
  }

  private async preview(name: string, content: string) {
    const uri = vscode.Uri.from({scheme: "changeinbox-preview", path: "/" + randomUUID() + "/" + name + ".diff"});
    this.previews.set(uri.toString(), content);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, {viewColumn: vscode.ViewColumn.One, preview: true});
  }

  // Keep the patch scrollable while deciding. Enter on an untouched picker
  // cancels, even if the preceding message field was accepted by Enter.
  private async choose(t: Translate, title: string, detail: string, ...actions: string[]) {
    const options: vscode.QuickPickItem[] = [{label: t("Cancel", "취소")}];
    for (const label of actions) options.push({label, detail: plain(detail.split("\n")[0])});
    options.push({label: t("Review details", "검토 내용"), kind: vscode.QuickPickItemKind.Separator});
    for (const line of detail.split("\n").filter(Boolean)) options.push({label: plain(line), alwaysShow: true});
    const picked = await vscode.window.showQuickPick(options, {
      title, placeHolder: t("Review the diff before choosing an action", "코드 차이를 검토한 뒤 실행할 작업을 선택하세요"),
      ignoreFocusOut: true,
    });
    if (picked && options.indexOf(picked) > 0 && options.indexOf(picked) <= actions.length) return picked.label;
    return undefined;
  }

  async track(repo: Repository) {
    const t = language(repo);
    ensureSaved(repo);
    const plan = await repo.caseCommand<Tracking>("track", []);
    const edits = [...plan.edits, ...plan.unassigned];
    if (!edits.length && !plan.removed.length) {
      void vscode.window.showInformationMessage(t("No saved edits to reconnect.", "새로 연결할 수정이 없습니다."));
      return;
    }
    const location = (e: Edit) => plain(e.path) + " L" + e.line + " · " + e.id;
    const assignments = new Map<string, string>();
    const summary = (e: Edit) => location(e) + " → " + (e.owners?.join(", ") ?? assignments.get(e.id) ?? t("Choose a case", "소속 선택"));
    const review = () => this.preview("Saved-edits", edits.map(e => summary(e) + "\n" + e.diff).join("\n\n"));
    for (const removed of plan.removed) {
      await this.preview(removed.id, location(removed) + "\n" + removed.diff);
      const confirm = t("Confirm I reverted this edit", "이 구간을 직접 되돌렸습니다");
      if (await this.choose(t, t("A reviewed edit disappeared", "검토하던 변경 구간이 사라졌습니다"),
        summary(removed) + "\n" + t("Confirm only if restored to BASE. If moved, cancel and refresh the cards. " +
          "Empty cards, notes and their links move to history. Required cases need a new review.",
          "기준 코드로 되돌렸을 때만 확인하세요. 이동한 코드는 취소하고 카드를 갱신하세요. 빈 카드와 메모, 연결은 이력으로 옮깁니다. 필수 의존 관계는 다시 검토해야 합니다."),
          confirm) !== confirm) return;
    }
    if (edits.length && !plan.unassigned.length) await review();
    for (const e of plan.unassigned) {
      await this.preview(e.id, location(e) + "\n" + e.diff);
      const owner = await vscode.window.showQuickPick(repo.authored.changes.map(c => ({
        label: c.id, description: plain(c.title),
      })), {title: location(e), placeHolder: t("Assign this entire edit or cancel to request new cards",
        "이 구간 전체가 속할 케이스를 선택하세요. 새 카드가 필요하면 취소하세요."), matchOnDescription: true});
      if (!owner) return;
      assignments.set(e.id, owner.label);
    }
    if (plan.unassigned.length) await review();
    const yes = t("Link and review again", "연결 후 다시 검토");
    if (await this.choose(t, t("Confirm ownership of saved edits", "직접 수정한 구간의 소속을 확인하세요"),
      [...edits.map(summary), ...plan.removed.map(e => t("Reverted · ", "되돌림 · ") + summary(e))].join("\n") + "\n\n" +
        t("Check each diff. Updated cases need fresh approval. For mixed edits, cancel and regroup.",
          "구간별 차이를 확인하세요. 바뀐 케이스는 다시 승인해야 합니다. 다른 작업이 섞였으면 취소하고 분리하세요."), yes) !== yes) return;
    ensureSaved(repo);
    await repo.caseCommand("track", ["--token", plan.token, ...plan.removed.flatMap(e => ["--confirm-revert", e.id]), ...[...assignments].flatMap(([h,id]) => ["--assign", h+"="+id])]);
    void vscode.window.showInformationMessage(t("Saved edits linked. Review the updated cases.", "편집한 구간을 연결했습니다. 변경된 케이스를 다시 검토하세요."));
  }

  async publish(repo: Repository, id: string, approved: (key: string) => boolean) {
    const t = language(repo);
    ensureSaved(repo);
    if (repo.needsTracking()) {
      await this.track(repo);
      return;
    }
    const current = repo.authored.changes.find(c => c.id === id);
    if (!current || !approved(id)) throw Error(t("Approve this case first.", "이 케이스를 먼저 승인하세요."));
    const owners = new Set([id]);
    // A collection may intentionally link multiple cards to a single block.
    // Include the transitive set only after explicit consent.
    for (const key of owners) {
      const hunks = new Set(repo.authored.changes.find(c => c.id === key)!.hunks);
      for (const candidate of repo.authored.changes) {
        if (candidate.hunks.some(h => hunks.has(h))) owners.add(candidate.id);
      }
    }
    const ids = [...owners];
    if (ids.length > 1) {
      const waiting = ids.filter(key => !approved(key));
      if (waiting.length) throw Error(t("Shared code needs approval from ", "공유 구간에 추가 승인이 필요합니다 · ") + waiting.join(", "));
      const include = t("Include shared owners", "공유 케이스 함께 포함");
      if (await this.choose(t, t("These cases share code", "같은 코드 구간을 공유하는 케이스입니다"), ids.join(", "), include) !== include) return;
    }
    let plan: Plan;
    let args: string[];
    for (;;) {
      args = ids.flatMap(key => ["--change", key]);
      plan = await repo.caseCommand<Plan>("plan", args);
      const others = [...new Set(plan.warnings.filter(w => w.kind === "requires" || w.kind === "peers" || w.kind === "import" || w.kind === "symbol")
        .flatMap(w => w.target && approved(w.target) ? [w.target] : []))];
      if (!others.length) break;
      const add = t("Include approved dependencies", "승인한 의존 케이스 포함");
      const keep = t("Keep selection", "선택한 케이스만 유지");
      const answer = await this.choose(t, t("Include these approved cases?", "함께 커밋할 승인 케이스가 있습니다"),
        others.map(key => key + " · " + plain(repo.authored.changes.find(c => c.id === key)!.title)).join("\n"), add, keep);
      if (!answer) return;
      if (answer === keep) break;
      ids.push(...others);
    }
    const issues = plan.warnings.map(w => warningText(w, t));
    const detail = [ids.join(", ") + " · " + plan.hunks.length + t(" steps", "개 구간") +
      (plan.remote ? " · origin → " + plain(plan.remote) : ""),
      "BASE " + plan.base, ...(!plan.remote ? [t("No supported origin. Only a local commit is available.", "지원되는 origin이 없어 로컬 커밋만 가능합니다.")] : []),
      "→ " + plan.branch, ...plan.files.map(plain),
      ...plan.omitted.map(e => t("Excluded", "제외") + " · " + plain(e.path) + " L" + e.line +
        " · " + (e.owners.join(", ") || e.id)),
      t("A push also sends any BASE history absent from the destination.",
        "원격에 없는 기준 커밋과 그 이전 이력도 푸시됩니다."),
      t("An isolated branch starts at BASE. Your current branch and staging stay intact.",
        "기준 커밋에서 별도 브랜치를 만듭니다. 현재 브랜치와 스테이징은 그대로 둡니다."),
      t("Python syntax checked", "Python 구문 검사") + " " + plan.python_files.length + " · " +
        t("Project tests not run", "프로젝트 테스트 미실행"), ...issues].join("\n");
    await this.preview(ids.join("-"), detail + "\n\n" + plan.patch);
    const message = plan.existing ? plan.message : await vscode.window.showInputBox({
      title: t("Review the isolated diff and write your commit message", "선택한 코드 차이를 검토하고 커밋 메시지를 작성하세요"),
      value: ids.join(", ") + " · " + plain(current.title),
      prompt: t("Esc cancels without creating a branch.", "Esc로 취소하면 브랜치를 만들지 않습니다."),
      validateInput: v => v.trim() && v.length <= 4000 ? undefined : t("Enter a message (1–4000 characters).", "1~4000자로 입력하세요."),
    });
    if (!message?.trim()) return;
    const push = plan.existing ? t("Push existing commit", "기존 커밋 푸시") : t("Commit & push", "커밋 후 푸시");
    const local = t("Commit locally", "로컬 커밋만");
    const actions = [...(plan.remote ? [push] : []), ...(!plan.existing ? [local] : [])];
    if (!actions.length) {
      void vscode.window.showInformationMessage(plan.branch + " · " + plan.existing);
      return;
    }
    if (issues.length) {
      const proceed = t("Proceed despite warnings", "경고를 확인하고 계속");
      if (await this.choose(t, t("This selection may fail on its own", "선택한 케이스만 반영하면 문제가 생길 수 있습니다"),
        issues.join("\n"), proceed) !== proceed) return;
    }
    const test = t("Test isolated code…", "선택한 코드만 테스트…");
    let choice = await this.choose(t, plain(message), detail, test, ...actions);
    if (choice === test) {
      const command = await vscode.window.showInputBox({
        title: t("Project test command", "프로젝트 테스트 명령"),
        placeHolder: "python -m pytest -q",
        prompt: t("Runs in a temporary copy with your system permissions. Enter only a trusted command.",
          "임시 복사본에서 사용자 권한으로 실행합니다. 신뢰하는 명령만 직접 입력하세요."),
        validateInput: text => text.trim() && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(text)
          ? undefined : t("Enter a single command", "한 줄 명령을 입력하세요"),
      });
      if (!command) return;
      const run = t("Run this command", "이 명령 실행");
      if (await this.choose(t, t("Run project code with your permissions?", "사용자 권한으로 테스트를 실행할까요?"),
        command + "\n" + ids.join(", ") + " · " + plan.branch, run) !== run) return;
      ensureSaved(repo);
      const check = await vscode.window.withProgress({location: vscode.ProgressLocation.Notification,
        title: t("Testing isolated code…", "선택한 코드 테스트 중…")}, () =>
        repo.caseCommand<{report: string; output: string; tree: string}>("test",
          [...args, "--token", plan.token, "--test-command=" + command]));
      const tested = detail.replace(t("Project tests not run", "프로젝트 테스트 미실행"),
        t("Project test passed", "프로젝트 테스트 통과") + " · " + command);
      await this.preview(ids.join("-"), tested + "\n" + check.report + "\n\n" + plan.patch +
        "\n\n" + t("Test output", "테스트 출력") + "\n" + check.output);
      choice = await this.choose(t, t("Test passed · ", "테스트 통과 · ") + plain(message), tested, ...actions);
    }
    if (!choice) return;
    ensureSaved(repo);
    const consent = [...args, "--token", plan.token, ...(issues.length ? ["--accept-risk"] : [])];
    const oid = plan.existing ?? (await repo.caseCommand<Result>("commit", [...consent, "--message=" + message])).commit;
    if (choice === push) {
      try {
        ensureSaved(repo);
        await repo.caseCommand<Result>("push", [...consent, "--commit", oid]);
      } catch (err) {
        throw Error(t("Push not confirmed. Local commit preserved", "푸시 미확인 · 로컬 커밋 보존") +
          " " + oid + " · " + plan.branch + "\n" + (err as Error).message);
      }
    }
    void vscode.window.showInformationMessage((choice === push ? t("Pushed", "푸시 완료") : t("Committed", "로컬 커밋 완료")) +
      " · " + plan.branch + " · " + oid.slice(0, 12));
  }
}
