import { describe, expect, test } from "bun:test";
import { blockedSessions, buildTree, cyclePane, inboxBadge, findNode, isFinishedToast, openAsks, otherAgents, railClick, rollup, toggleSides, statusOf, statusLabel, projectSummary, rootRecord, closeTab, treeRows } from "../mod/model.js";

const term = (address: string, labels: Record<string, string>, o: any = {}) => ({ address, name: labels["tree.name"] ?? null, state: "live", status: "idle", created_ms: 1, labels, ...o });
const root = (name: string, o: any = {}) => term(`t-${name}`, { "tree.role": "root", "tree.name": name, "tree.project": "main", "tree.parent": "" }, o);
const lead = (name: string, o: any = {}) => term(`t-${name}`, { "tree.role": "project", "tree.name": name, "tree.project": name, "tree.parent": "main" }, o);
const worker = (name: string, project: string, o: any = {}) => term(`t-${name}`, { "tree.role": "worker", "tree.name": name, "tree.project": project, "tree.parent": project }, o);

describe("statuses", () => {
  test("an agent error counts as blocked and anything unknown as idle", () => {
    expect(statusOf({ status: "error" })).toBe("blocked");
    expect(statusOf({ status: "working" })).toBe("working");
    expect(statusOf({ status: null })).toBe("idle");
  });

  test("a project shows its most urgent session", () => {
    expect(rollup([{ status: "idle" }, { status: "working" }, { status: "done" }])).toBe("working");
    expect(rollup([{ status: "working" }, { status: "blocked" }])).toBe("blocked");
    expect(rollup([])).toBe("idle");
  });
});

describe("the tree", () => {
  test("main on top, coordinators by name, workers under their coordinator", () => {
    const m = buildTree([
      worker("rokid-ui", "rokid", { status: "working" }),
      lead("rokid"),
      root("main"),
      lead("inkframe"),
      worker("rokid-sdk", "rokid"),
      term("t-shell", {}),
    ]);
    expect(m.root?.name).toBe("main");
    expect(m.projects.map((p: any) => p.name)).toEqual(["inkframe", "rokid"]);
    const rokid = m.projects[1];
    expect(rokid.lead.address).toBe("t-rokid");
    expect(rokid.workers.map((w: any) => w.name)).toEqual(["rokid-sdk", "rokid-ui"]);
    expect(rokid.status).toBe("working");
    expect(m.sessions.length).toBe(5);
  });

  test("workers stay visible when their coordinator has gone", () => {
    const m = buildTree([root("main"), worker("orphan", "rokid")]);
    expect(m.projects).toHaveLength(1);
    expect(m.projects[0]).toMatchObject({ name: "rokid", lead: null });
    expect(m.projects[0].workers[0].name).toBe("orphan");
  });

  test("the newest root wins while it restarts, and finished terminals drop out", () => {
    const m = buildTree([root("old", { created_ms: 1 }), root("main", { created_ms: 2 }), lead("gone", { state: "finished" })]);
    expect(m.root.name).toBe("main");
    expect(m.projects).toEqual([]);
  });

  test("no root is a null root", () => {
    expect(buildTree([lead("rokid")]).root).toBeNull();
  });
});

describe("the rail", () => {
  const layout = (hidden: boolean, active: string) => ({
    id: "root", type: "row", children: [
      { id: "rail", type: "block" },
      { id: "menu", type: "stack", hidden, active, children: [{ id: "agents" }, { id: "later" }] },
    ],
  });

  test("finds a node anywhere in the layout", () => {
    expect(findNode(layout(false, "agents"), "menu")?.type).toBe("stack");
    expect(findNode(layout(false, "agents"), "nope")).toBeNull();
  });

  test("a button opens its menu when the menu is folded", () => {
    expect(railClick(layout(true, "agents"), "menu", "agents")).toEqual([
      { name: "layout.select", args: { stack: "menu", child: "agents" } },
      { name: "layout.show", args: { id: "menu" } },
    ]);
  });

  test("pressing the shown button again folds the menu", () => {
    expect(railClick(layout(false, "agents"), "menu", "agents")).toEqual([{ name: "layout.hide", args: { id: "menu" } }]);
  });

  test("another button switches the menu", () => {
    expect(railClick(layout(false, "later"), "menu", "agents")).toEqual([{ name: "layout.select", args: { stack: "menu", child: "agents" } }]);
  });

  test("a stack with no active child shows its first", () => {
    const l = { id: "menu", type: "stack", children: [{ id: "agents" }] };
    expect(railClick(l, "menu", "agents")).toEqual([{ name: "layout.hide", args: { id: "menu" } }]);
  });
});

describe("the inbox list", () => {
  test("open asks, oldest first, skipping anything malformed", () => {
    const asks = openAsks([
      { id: "A2", title: "b", status: "open", created: "2026-12-05T12:05:00Z" },
      { id: "A1", title: "a", status: "open", created: "2026-12-05T12:00:00Z" },
      { id: "A3", title: "c", status: "answered", created: "2026-12-05T11:00:00Z" },
      null,
      { nope: true },
    ]);
    expect(asks.map((a: any) => a.id)).toEqual(["A1", "A2"]);
  });
});

describe("agents outside the tree", () => {
  test("stay listed so they can be reached", () => {
    const m = buildTree([root("main")]);
    const agents = [{ address: "t-main" }, { address: "t3" }];
    expect(otherAgents(agents, m).map((a: any) => a.address)).toEqual(["t3"]);
  });
});

describe("toasts", () => {
  const finished = { title: "rokid finished", action: { name: "agent.focus", args: { terminal: "t1" } } };
  test("an agent's finished toast is dropped", () => {
    expect(isFinishedToast(finished)).toBe(true);
  });
  test("every other toast is kept", () => {
    expect(isFinishedToast({ ...finished, action: { name: "pane.focus" } })).toBe(false);
    expect(isFinishedToast({ ...finished, title: "rokid needs you" })).toBe(false);
    expect(isFinishedToast({ title: "finished", body: "x" })).toBe(false);
    expect(isFinishedToast({})).toBe(false);
    expect(isFinishedToast(null)).toBe(false);
  });
});

describe("pane cycling", () => {
  const pane = (pane: string, tab: string, focused = false) => ({ pane, tab, focused });
  const list = [pane("p1", "a"), pane("x1", "b"), pane("p2", "a", true), pane("p3", "a"), pane("x2", "b")];
  test("next and previous stay in the focused tab, in panes() order", () => {
    expect(cyclePane(list, "a", 1)).toBe("p3");
    expect(cyclePane(list, "a", -1)).toBe("p1");
  });
  test("it wraps at both ends", () => {
    const last = [pane("p1", "a"), pane("p2", "a"), pane("p3", "a", true)];
    expect(cyclePane(last, "a", 1)).toBe("p1");
    const first = [pane("p1", "a", true), pane("p2", "a"), pane("p3", "a")];
    expect(cyclePane(first, "a", -1)).toBe("p3");
  });
  test("with no focused pane it starts at the first or last", () => {
    const none = [pane("p1", "a"), pane("p2", "a")];
    expect(cyclePane(none, "a", 1)).toBe("p1");
    expect(cyclePane(none, "a", -1)).toBe("p2");
  });
  test("a lone pane or an empty tab gives nothing to move to", () => {
    expect(cyclePane([pane("p1", "a", true)], "a", 1)).toBe(null);
    expect(cyclePane(list, "zzz", 1)).toBe(null);
    expect(cyclePane([], "a", 1)).toBe(null);
  });
});

describe("toggleSides", () => {
  const lay = (menu: boolean, inbox: boolean) => ({ id: "root", children: [{ id: "rail" }, { id: "menu", hidden: !menu }, { id: "chat" }, { id: "inbox", hidden: !inbox }] });
  const cmd = (name: string, id: string) => ({ name, args: { id } });
  test("hides both when both show", () => {
    expect(toggleSides(lay(true, true))).toEqual([cmd("layout.hide", "menu"), cmd("layout.hide", "inbox")]);
  });
  test("shows both when both are hidden", () => {
    expect(toggleSides(lay(false, false))).toEqual([cmd("layout.show", "menu"), cmd("layout.show", "inbox")]);
  });
  test("shows the hidden one when only one is hidden, so the pair comes back together", () => {
    expect(toggleSides(lay(false, true))).toEqual([cmd("layout.show", "menu")]);
    expect(toggleSides(lay(true, false))).toEqual([cmd("layout.show", "inbox")]);
  });
  test("never touches the rail and skips ids the layout lacks", () => {
    expect(toggleSides({ id: "root", children: [{ id: "rail" }, { id: "menu" }] })).toEqual([cmd("layout.hide", "menu")]);
  });
});

describe("blocked sessions in the inbox", () => {
  test("only blocked tree sessions, main first, then coordinators, then workers, each by name", () => {
    const tree = buildTree([
      worker("rokid-ui", "rokid", { status: "blocked" }),
      worker("rokid-sdk", "rokid", { status: "working" }),
      lead("rokid", { status: "blocked" }),
      lead("inkframe", { status: "error" }),
      worker("ink-a", "inkframe", { status: "blocked" }),
      root("main", { status: "blocked" }),
      term("t-shell", {}, { status: "blocked" }),
    ]);
    expect(blockedSessions(tree).map((s: any) => s.name)).toEqual(["main", "inkframe", "rokid", "ink-a", "rokid-ui"]);
    expect(blockedSessions(tree)[0]).toMatchObject({ address: "t-main", role: "root", project: "main" });
  });

  test("nothing blocked is an empty list", () => {
    expect(blockedSessions(buildTree([root("main"), lead("rokid", { status: "working" })]))).toEqual([]);
    expect(blockedSessions(buildTree([]))).toEqual([]);
  });

  test("the badge counts open asks and blocked sessions", () => {
    expect(inboxBadge([{ id: "A1" }], [{ name: "rokid" }, { name: "main" }])).toBe("3");
    expect(inboxBadge([], [{ name: "rokid" }])).toBe("1");
    expect(inboxBadge([{ id: "A1" }], [])).toBe("1");
    expect(inboxBadge([], [])).toBeNull();
  });
});

describe("sidebar labels", () => {
  test("each status has a short word, finished for done", () => {
    expect(statusLabel("working")).toBe("working");
    expect(statusLabel("blocked")).toBe("blocked");
    expect(statusLabel("idle")).toBe("idle");
    expect(statusLabel("done")).toBe("finished");
    expect(statusLabel("weird")).toBe("idle");
  });

  test("a coordinator's second line counts its workers and the busy ones", () => {
    const p = (statuses: string[]) => ({ workers: statuses.map((status, i) => ({ name: `w${i}`, status })) });
    expect(projectSummary(p([]))).toBe("no workers");
    expect(projectSummary(p(["idle"]))).toBe("1 worker");
    expect(projectSummary(p(["idle", "working", "working"]))).toBe("3 workers · 2 working");
    expect(projectSummary(p(["working", "blocked"]))).toBe("2 workers · 1 blocked · 1 working");
    expect(projectSummary(p(["done", "idle"]))).toBe("2 workers · 1 finished");
  });
});

describe("reopening the root", () => {
  test("the newest root record, whatever its name", () => {
    const list = [
      { name: "main", role: "root", started: "2026-12-05T10:00:00Z" },
      { name: "macbook-d5", role: "root", started: "2026-12-05T17:13:55Z" },
      { name: "rokid", role: "project", started: "2026-12-05T18:00:00Z" },
    ];
    expect(rootRecord(list)?.name).toBe("macbook-d5");
  });

  test("none without a root record, and junk is skipped", () => {
    expect(rootRecord([{ name: "rokid", role: "project" }, null, "x"])).toBeNull();
    expect(rootRecord([])).toBeNull();
    expect(rootRecord(null)).toBeNull();
  });

  test("a root record with no start time still counts, behind dated ones", () => {
    expect(rootRecord([{ name: "a", role: "root" }, { name: "b", role: "root", started: "2026-01-01T00:00:00Z" }])?.name).toBe("b");
    expect(rootRecord([{ name: "a", role: "root" }])?.name).toBe("a");
  });
});

describe("cmd-w", () => {
  const panes = [
    { pane: "p1", tab: "tb1", terminal: "t-main" },
    { pane: "p2", tab: "tb1", terminal: "t-shell" },
    { pane: "p3", tab: "tb2", terminal: "t-shell2" },
    { pane: "p4", tab: "tb3", terminal: null, mod: "files" },
  ];
  const terms = [root("macbook-d5", { address: "t-main" }), term("t-shell", {}), term("t-shell2", {})];

  test("a tab with no tree session closes as usual", () => {
    expect(closeTab("tb2", panes, terms)).toEqual({ command: { name: "tab.close", args: { id: "tb2" } }, sessions: [] });
    expect(closeTab("tb3", panes, terms)).toEqual({ command: { name: "tab.close", args: { id: "tb3" } }, sessions: [] });
  });

  test("a tab holding a live tree session names it, and closes confirmed once the person says so", () => {
    expect(closeTab("tb1", panes, terms)).toEqual({ command: { name: "tab.close", args: { id: "tb1", confirmed: true } }, sessions: ["macbook-d5"] });
  });

  test("a finished tree session is not live: the tab closes as usual", () => {
    const done = [root("macbook-d5", { address: "t-main", state: "finished" })];
    expect(closeTab("tb1", panes, done).sessions).toEqual([]);
  });

  test("no tab, nothing to close", () => {
    expect(closeTab(null, panes, terms)).toBeNull();
  });
});

describe("the sidebar's rows and guides", () => {
  const tree = () => buildTree([
    root("main"),
    lead("alpha"), worker("a1", "alpha"), worker("a2", "alpha"),
    lead("beta"), worker("b1", "beta"),
  ]);
  const shape = (rows: any[]) => rows.map((r) => [r.kind, (r.session ?? r.project)?.name ?? null, r.lines.join(""), r.stem]);

  test("projects nest under main, workers under their project, the line from main runs on past earlier projects", () => {
    expect(shape(treeRows(tree(), () => true))).toEqual([
      ["root", "main", "", true],
      ["gap", null, "│", false],
      ["project", "alpha", "├", true],
      ["worker", "a1", "│├", false],
      ["worker", "a2", "│└", false],
      ["gap", null, "│", false],
      ["project", "beta", "└", true],
      ["worker", "b1", " └", false],
    ]);
  });

  test("a folded project shows no workers and no stem", () => {
    expect(shape(treeRows(tree(), (name: string) => name !== "beta")).slice(-1)).toEqual([["project", "beta", "└", false]]);
  });

  test("main with no projects has no stem, and with no root the start row still heads the tree", () => {
    expect(shape(treeRows(buildTree([root("main")]), () => true))).toEqual([["root", "main", "", false]]);
    const rows = treeRows(buildTree([lead("alpha")]), () => true);
    expect(shape(rows)).toEqual([["root", null, "", true], ["gap", null, "│", false], ["project", "alpha", "└", false]]);
  });
});
