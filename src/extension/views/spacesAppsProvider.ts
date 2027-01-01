import { join } from "node:path";
import * as vscode from "vscode";
import { listSpacesWithApps } from "../../core/catalog";
import { PACKAGE_ROOT } from "../../core/packageRoot";
import { gitHubApi } from "../../core/gitops/githubApi";
import {
  appHasLocalChanges,
  readGitHubRepoName,
  readOpenReviewUrl,
  readPublishFailure,
  type ChangeStatus,
} from "../../core/review/status";
import { gitHubAccessToken } from "../githubSession";
import type { QlikApp, QlikSpace } from "../../core/types";
import type { AppProblems } from "../checks";
import { defaultGitRunner } from "../../core/unbuild/gitCheck";
import { downloadedApps, localRoot } from "../paths";
import type { Session } from "../session";

const SPACE_ICONS_DIR = join(PACKAGE_ROOT, "media", "spaces");
const SPACE_ICON_TYPES = ["personal", "shared", "data", "managed"];

function spaceIcon(type: string): vscode.TreeItem["iconPath"] {
  const name = type.toLowerCase();
  if (!SPACE_ICON_TYPES.includes(name)) {
    return new vscode.ThemeIcon("folder");
  }
  return {
    light: vscode.Uri.file(join(SPACE_ICONS_DIR, `${name}-light.svg`)),
    dark: vscode.Uri.file(join(SPACE_ICONS_DIR, `${name}-dark.svg`)),
  };
}

function isManaged(space: QlikSpace): boolean {
  return space.type.toLowerCase() === "managed";
}

export class SpaceItem extends vscode.TreeItem {
  constructor(
    readonly space: QlikSpace,
    readonly apps: QlikApp[],
  ) {
    super(
      space.name,
      apps.length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    this.contextValue = apps.length === 0 ? "emptySpace" : isManaged(space) ? "managedSpace" : "space";
    this.description = apps.length > 0 ? `${apps.length} ${apps.length === 1 ? "app" : "apps"}` : "no apps";
    this.tooltip = `${space.name}\n${space.type} space`;
    this.iconPath = spaceIcon(space.type);
  }
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

function shortAppId(id: string): string {
  return id.length <= 8 ? id : id.slice(-8);
}

export class AppItem extends vscode.TreeItem {
  /** Apps in managed spaces are published copies of a development app. */
  readonly managed: boolean;

  constructor(
    readonly app: QlikApp,
    space: QlikSpace,
    downloaded: boolean,
    readonly problems?: AppProblems,
    duplicateName = false,
    status: ChangeStatus = "Published",
  ) {
    super(app.name, vscode.TreeItemCollapsibleState.None);
    this.managed = isManaged(space);
    const kind = this.managed ? "ManagedApp" : "App";
    const base = downloaded ? `downloaded${kind}` : kind[0].toLowerCase() + kind.slice(1);
    this.contextValue = problems ? `${base}WithProblems` : base;
    const found = problems
      ? [
          problems.errors > 0 ? count(problems.errors, "error") : "",
          problems.warnings > 0 ? count(problems.warnings, "warning") : "",
        ].filter(Boolean)
      : [];
    // Warnings show on the row only when there are no errors, so that the row stays short.
    this.description = [duplicateName ? shortAppId(app.id) : "", downloaded ? status : "Download", found[0]]
      .filter(Boolean)
      .join(" · ");
    if (!downloaded) {
      this.command = {
        command: this.managed ? "hypersmith.downloadPublishedApp" : "hypersmith.cleanUnbuild",
        title: "Download App",
        arguments: [this],
      };
    }
    this.tooltip = [
      app.name,
      app.id,
      app.description,
      this.managed ? "Published app. Change it in the development app, then publish again." : "",
      downloaded ? (status === "Failed" ? "Failed. Publishing did not finish." : status) : "",
      found.length > 0
        ? `App checks found ${found.join(" and ")}. The Explorer shows files with errors in red.`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    this.iconPath = new vscode.ThemeIcon("graph");
  }
}

export class ConnectionItem extends vscode.TreeItem {
  constructor(
    readonly kind: "qlik" | "github",
    label: string,
    button: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = kind === "qlik" ? "connectionQlik" : "connectionGitHub";
    this.iconPath = new vscode.ThemeIcon(kind === "qlik" ? "cloud" : "github");
    this.tooltip = `${label}\n${button}`;
  }
}

type SpacesNode = ConnectionItem | SpaceItem | AppItem;

export class SpacesAppsProvider implements vscode.TreeDataProvider<SpacesNode> {
  private readonly emitter = new vscode.EventEmitter<SpacesNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  private groups: SpaceItem[] | undefined;

  constructor(
    private readonly session: Session,
    private readonly problems: (srcDir: string) => AppProblems | undefined,
  ) {}

  refresh(): void {
    this.groups = undefined;
    this.emitter.fire(undefined);
  }

  async spaces(): Promise<SpaceItem[]> {
    const nodes = await this.getChildren();
    return nodes.filter((node): node is SpaceItem => node instanceof SpaceItem);
  }

  /** Updates which apps are marked as downloaded or have problems, without listing the cloud apps again. */
  refreshDownloaded(): void {
    if (this.groups) {
      this.emitter.fire(undefined);
    }
  }

  getTreeItem(element: SpacesNode): vscode.TreeItem {
    return element;
  }

  getParent(element: SpacesNode): SpaceItem | undefined {
    if (!(element instanceof AppItem)) {
      return undefined;
    }
    return this.groups?.find((space) => space.apps.some((app) => app.id === element.app.id));
  }

  async getChildren(element?: SpacesNode): Promise<SpacesNode[]> {
    if (element instanceof SpaceItem) {
      const downloaded = await downloadedApps();
      const names = new Map<string, number>();
      for (const app of element.apps) {
        names.set(app.name, (names.get(app.name) ?? 0) + 1);
      }
      const root = localRoot();
      const folder = await this.folderStatus();
      const rows: AppItem[] = [];
      for (const app of element.apps) {
        const local = downloaded.get(app.id);
        const draft =
          Boolean(local) &&
          Boolean(root) &&
          (await appHasLocalChanges(root!, [local!.srcDir, join(root!, "qlik cloud", `${app.name}.app.qvs`)]));
        const status: ChangeStatus = local && folder !== "Published" ? folder : draft ? "Draft" : "Published";
        rows.push(
          new AppItem(
            app,
            element.space,
            Boolean(local),
            local && this.problems(local.srcDir),
            (names.get(app.name) ?? 0) > 1,
            status,
          ),
        );
      }
      return rows;
    }
    if (element instanceof AppItem || element instanceof ConnectionItem) {
      return [];
    }

    const connections = await this.connectionRows();
    if (this.groups) {
      return [...connections, ...this.groups];
    }
    if (!(await this.session.isCliAvailable())) {
      await vscode.commands.executeCommand("setContext", "hypersmith.noSpaces", false);
      return [];
    }
    if (this.session.contexts().length === 0 && !this.session.folderBinding()) {
      await vscode.commands.executeCommand("setContext", "hypersmith.noSpaces", false);
      return [];
    }
    if (this.session.contexts().length === 0) {
      await vscode.commands.executeCommand("setContext", "hypersmith.noSpaces", false);
      return connections;
    }

    try {
      const groups = await listSpacesWithApps(this.session.cli());
      await vscode.commands.executeCommand(
        "setContext",
        "hypersmith.noSpaces",
        groups.length === 0,
      );
      this.groups = groups.map((group) => new SpaceItem(group, group.apps));
      return [...connections, ...this.groups];
    } catch (error) {
      this.session.showError(error);
      await vscode.commands.executeCommand("setContext", "hypersmith.noSpaces", true);
      return connections;
    }
  }

  private async folderStatus(): Promise<ChangeStatus> {
    const root = localRoot();
    const repo = root ? await readGitHubRepoName(root) : undefined;
    if (!root || !repo) {
      await vscode.commands.executeCommand("setContext", "hypersmith.inReview", false);
      return "Published";
    }
    const token = await gitHubAccessToken(false);
    if (!token) {
      await vscode.commands.executeCommand("setContext", "hypersmith.inReview", false);
      return "Published";
    }
    const api = gitHubApi(token);
    const branch = (await defaultGitRunner(["rev-parse", "--abbrev-ref", "HEAD"], root)).stdout.trim();
    const review = branch ? await readOpenReviewUrl(repo, branch, api).catch(() => undefined) : undefined;
    await vscode.commands.executeCommand("setContext", "hypersmith.inReview", Boolean(review));
    if (review) {
      return "In review";
    }
    const failed = await readPublishFailure(repo, api).catch(() => undefined);
    return failed ? "Failed" : "Published";
  }

  private async connectionRows(): Promise<ConnectionItem[]> {
    const tenant = this.session.tenant();
    const qlik = tenant
      ? new ConnectionItem("qlik", `Qlik: ${tenant.name}`, "Switch")
      : new ConnectionItem("qlik", "Qlik: Not connected", "Sign in");
    const root = localRoot();
    const repo = root ? await readGitHubRepoName(root) : undefined;
    await vscode.commands.executeCommand("setContext", "hypersmith.githubConnected", Boolean(repo));
    const github = repo
      ? new ConnectionItem("github", `GitHub: ${repo}`, "Sign in")
      : new ConnectionItem("github", "GitHub: Not connected", "Connect");
    return [qlik, github];
  }
}
