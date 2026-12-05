// The agent tree's panels. One mod, drawn by the part its layout block names in props:
//   { part: "rail" }    the icon rail; each button opens its menu in the `menu` stack. Always shown,
//                       so it also takes the key commands herdr-tree.prev-pane, next-pane, toggle-sides
//                       and close-tab (cmd-w: asks before closing a tab that holds a tree session)
//   { part: "agents" }  the tree: Main, each project's coordinator, its workers
//   { part: "inbox" }   the person's open asks, and tree sessions blocked on a prompt
//   { part: "ask" }     the dialog for one ask (opened by the inbox)
//   no part, as the layout root's "toast" mod: every notification; "<agent> finished" ones are dropped
// Optional props: { cli } the herdr-tree command, { state } its state folder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import {
  agents, checking, closeOverlay, exec, focused, home, layout, nextCommand, openOverlay, panes, props, run, setAgentOrder,
  setBadge, terminals, theme, watchFolder,
} from "herdr";
import {
  blockedSessions, buildTree, closeTab, cyclePane, inboxBadge, toggleSides, findNode, isFinishedToast, treeRows, openAsks, otherAgents, projectSummary, railClick,
  rootRecord, statusLabel,
} from "./model.js";

const ICON = (name) => `mods/herdr-tree/${name}.svg`;
const ROW = 36; // other agents
const ROOT = 40;
const LEAD = 50; // a coordinator: name over its summary
const WORKER = 34;
const LANE = 20; // one level of the tree
const GAP = 10; // between projects
const PAD = 10;
const WORD = { working: "working", done: "finished", idle: "idle", blocked: "needs you: a dialog is open" };
const RAIL = [{ id: "agents", icon: "agents", label: "Agents" }];

const expand = (p) => (p.startsWith("~") ? home() + p.slice(1) : p);
const cliPath = () => expand(props()?.cli ?? "~/.local/bin/herdr-tree");
const statePath = () => expand(props()?.state ?? "~/.local/state/herdr-tree");
const focus = (address) => address && run("pane.focus", { terminal: address });

function age(iso) {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!(m >= 0)) return "";
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// One lane of the tree's guides, LANE wide, its line under the middle of the parent's 16px icon:
// "│" passes by, "├" branches off, "└" ends, " " is blank
function lane(t, kind, h) {
  const el = v_flex().w(LANE).h(h).flex_none();
  if (kind === "│") return el.child(div().h_full().ml(8).border_l(1).border_color(t.border));
  if (kind !== "├" && kind !== "└") return el;
  return el
    .child(div().ml(8).w(LANE - 11).h(h / 2).border_l(1).border_b(1).border_color(t.border).when(kind === "└", (el) => el.rounded_bl(6)))
    .child(div().ml(8).h(h / 2).when(kind === "├", (el) => el.border_l(1).border_color(t.border)));
}

// A row's icon, with a stem dropping from under it to the row's bottom when it has children below
function stemmed(t, glyph, h, stem) {
  return div().relative().w(16).h(h).flex_none().flex().items_center().justify_center().child(glyph)
    .when(stem, (el) => el.child(div().absolute().left(8).top(h / 2 + 11).h(h / 2 - 11).border_l(1).border_color(t.border)));
}

// The status at a row's end: a red pill when blocked, a spinner and word when working, a quiet word otherwise
function pill(t, id, status) {
  const box = h_flex().id(`s-${id}`).h(22).flex_none().gap(6).items_center().rounded_full().text_size(11.5);
  if (status === "blocked") return box.px(9).bg(t.blocked + "33").text_color(t.blocked).font_semibold().tooltip(WORD.blocked)
    .child(div().size(6).rounded_full().bg(t.blocked)).child(statusLabel(status));
  if (status === "working") return box.px(4).text_color(t.working).tooltip(WORD.working)
    .child(svg(ICON("spinner")).size(11).text_color(t.working).spin(900)).child(statusLabel(status));
  if (status === "done") return box.px(4).text_color(t.muted).tooltip(WORD.done)
    .child(div().size(6).rounded_full().bg(t.done)).child(statusLabel(status));
  return box.px(4).text_color(t.dim).tooltip(WORD.idle).child(statusLabel(status));
}

const button = (t, id, label, primary, action) => h_flex().id(id).h(30).px(12).items_center().rounded(7).cursor_pointer()
  .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
  .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
  .hover((el) => el.opacity(0.88)).on_click(action).child(label);

const header = (t, title, extra) => h_flex().h(52).flex_none().px(18).gap(8).items_center()
  .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(title))
  .when(Boolean(extra), (el) => el.child(extra));

export default class HerdrTree extends View {
  init(_props, cx) {
    const part = props()?.part;
    if (!part && props()?.overlay) this.initToast(cx);
    if (part === "rail") this.initRail(cx);
    if (part === "agents") this.initAgents(cx);
    if (part === "inbox") this.initInbox(cx);
    if (part === "ask") this.initAsk(cx);
  }

  // ---- toast: Herdr's notifications, drawn plainly, minus "<agent> finished" ---------------

  initToast(cx) {
    const p = props();
    this.toast = true;
    this.dropped = isFinishedToast(p);
    if (this.dropped) return closeOverlay(p.overlay);
    if (p.timeout > 0) cx.timer.after(p.timeout, () => closeOverlay(p.overlay));
  }

  renderToast(t) {
    const p = props() ?? {};
    if (this.dropped) return div();
    const dot = { error: t.blocked, warning: t.working, success: t.done }[p.level] ?? t.accent;
    return h_flex().id("toast").size_full().px(18).gap(12).items_center().bg(t.popover).cursor_pointer()
      .hover((el) => el.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(div().size(8).rounded(4).flex_none().bg(dot))
      .child(v_flex().flex_1().overflow_hidden()
        .child(div().truncate().font_semibold().text_size(13).text_color(t.foreground).child(p.title ?? ""))
        .when(Boolean(p.body), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(String(p.body).split("\n", 1)[0]))));
  }

  // ---- agents -------------------------------------------------------------------------------

  // The root to reopen is the newest root on record, whatever its name; the CLI reads the records
  initAgents(cx) {
    this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]"));
    this.rootRecord = null;
    if (checking()) return;
    const dir = `${statePath()}/sessions`;
    const load = async () => {
      try {
        const r = await exec(cliPath(), ["records", "--json"]);
        if (r.code === 0) this.rootRecord = rootRecord(JSON.parse(r.stdout || "[]"));
      } catch {}
    };
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", dir]).catch(() => null);
      await load();
      cx.notify();
      try {
        for (;;) {
          await watchFolder(dir);
          await load();
          cx.notify();
        }
      } catch {
        cx.timer.every(15000, (cx) => cx.spawn(async (cx) => {
          await load();
          cx.notify();
        }));
      }
    });
  }

  startMain(cx) {
    if (this.starting) return;
    this.starting = true;
    this.startError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = this.rootRecord ? ["resume", this.rootRecord.name] : ["start", "root"];
        const r = await exec(cliPath(), args, { timeout: 60000 });
        if (r.code !== 0) this.startError = (r.stderr || r.stdout).trim().replace(/^herdr-tree: /, "").split("\n")[0];
      } catch (e) {
        this.startError = String(e?.message ?? e);
      }
      this.starting = false;
      cx.notify();
    });
  }

  renderAgents(t) {
    const m = buildTree(terminals());
    const shown = focused()?.terminal;
    const order = [];
    const rows = [];
    const row = (id, address, h = ROW) => {
      if (address) order.push(address);
      return h_flex().id(id).h(h).flex_none().mx(6).pl(PAD).pr(6).gap(9).items_center().rounded(8)
        .when(Boolean(address) && address === shown, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .when(Boolean(address), (el) => el.cursor_pointer().on_click(() => focus(address)));
    };
    const glyph = (file, color, size = 16) => svg(ICON(file)).size(size).text_color(color);
    const icon = (file, color, size = 16) => h_flex().w(16).flex_none().justify_center().child(glyph(file, color, size));
    const name = (text, color, size, strong) => div().flex_1().min_w(0).truncate().text_size(size).text_color(color)
      .when(strong, (el) => el.font_medium()).child(text);
    // The guides and the icon, flush together so each level's line sits under its parent's icon
    const lead = (r, h, file, color, size) => h_flex().flex_none().h(h).children(r.lines.map((k) => lane(t, k, h)))
      .child(stemmed(t, glyph(file, color, size), h, r.stem));

    for (const r of treeRows(m, (name) => !this.folded.has(name))) {
      if (r.kind === "root" && m.root) {
        rows.push(row("r-root", m.root.address, ROOT)
          .child(lead(r, ROOT, "agents", t.foreground, 17))
          .child(name(m.root.name, t.foreground, 15, true).font_semibold())
          .child(pill(t, "root", m.root.status)));
      } else if (r.kind === "root") {
        const label = this.starting ? "Starting…" : this.rootRecord ? `Reopen ${this.rootRecord.name}` : "Start main";
        rows.push(row("r-start", null, ROOT).cursor_pointer().on_click((_e, cx) => this.startMain(cx))
          .child(lead(r, ROOT, "agents", t.accent, 17))
          .child(name(label, t.accent, 15, true)));
        if (this.startError) rows.push(div().mx(18).my(4).text_size(12).text_color(t.blocked).whitespace_normal().child(this.startError));
      } else if (r.kind === "gap") {
        rows.push(h_flex().h(GAP).flex_none().mx(6).pl(PAD).children(r.lines.map((k) => lane(t, k, GAP))));
      } else if (r.kind === "project") {
        const p = r.project;
        const open = r.open;
        const blocked = p.lead?.status === "blocked" || (!open && p.workers.some((w) => w.status === "blocked"));
        const fold = p.workers.length === 0 ? null
          : div().id(`f-${p.name}`).size(22).flex_none().flex().items_center().justify_center().rounded(6)
            .text_color(t.dim).hover((el) => el.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              open ? this.folded.add(p.name) : this.folded.delete(p.name);
              localStorage.setItem("folded", JSON.stringify([...this.folded]));
              cx.notify();
            })
            .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(13));
        rows.push(row(`r-p-${p.name}`, p.lead?.address, LEAD)
          .child(lead(r, LEAD, "project", p.lead ? t.accent : t.dim))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(name(p.lead ? p.name : `${p.name} (no coordinator)`, p.lead ? t.foreground : t.dim, 14, true))
            .child(div().truncate().text_size(11.5).text_color(t.dim).child(projectSummary(p))))
          .when(Boolean(fold), (el) => el.child(fold))
          .child(pill(t, `p-${p.name}`, blocked ? "blocked" : open ? p.lead?.status ?? "idle" : p.status)));
      } else {
        const w = r.session;
        rows.push(row(`r-w-${w.address}`, w.address, WORKER)
          .child(lead(r, WORKER, "worker", w.status === "idle" ? t.dim : t.muted, 14))
          .child(name(w.name, w.status === "idle" ? t.muted : t.foreground, 13, false))
          .child(pill(t, `w-${w.address}`, w.status)));
      }
    }

    // Agents outside the tree (one started by hand, say) stay reachable, since this replaces the spaces list
    const others = otherAgents(agents(), m);
    if (others.length) {
      rows.push(div().pl(18).pt(18).pb(6).text_size(12).font_medium().text_color(t.dim).child("Other agents"));
      for (const a of others) {
        rows.push(row(`r-o-${a.address}`, a.address)
          .child(icon("worker", t.dim, 14))
          .child(name(a.title || a.tab_name || a.address, t.muted, 13, false))
          .child(pill(t, `o-${a.address}`, a.status)));
      }
    }
    setAgentOrder(order);
    const count = m.sessions.length ? div().text_size(12).text_color(t.dim).child(String(m.sessions.length)) : null;
    return v_flex().id("agents").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(header(t, "Agents", count))
      .child(v_flex().id("agent-list").flex_1().min_h(0).pt(2).pb(12).overflow_y_scrollbar().children(rows));
  }

  // ---- rail ---------------------------------------------------------------------------------

  // Ghostty-style split cycling: Herdr has pane.go by direction only, so step through the tab's panes
  initRail(cx) {
    if (checking()) return;
    const STEP = { "prev-pane": -1, "next-pane": 1 };
    cx.spawn(async () => {
      for (;;) {
        const command = String(await nextCommand()).replace(/^herdr-tree[.:]/, "");
        if (command === "toggle-sides") {
          for (const c of toggleSides(layout())) run(c.name, c.args);
          continue;
        }
        if (command === "close-tab") {
          this.closeTab();
          continue;
        }
        const step = STEP[command];
        const tab = focused()?.tab;
        const pane = step && tab ? cyclePane(panes(), tab, step) : null;
        if (pane) run("pane.focus", { pane });
      }
    });
  }

  // cmd-w: a tab with no live tree session closes as usual; one that holds a session asks first,
  // with Herdr's own confirm dialog, so a session is never closed by a stray keypress
  closeTab() {
    const c = closeTab(focused()?.tab, panes(), terminals());
    if (!c) return;
    if (!c.sessions.length) return run(c.command.name, c.command.args);
    const names = c.sessions.join(" and ");
    const root = buildTree(terminals()).root;
    const back = c.sessions.length === 1 && c.sessions[0] === root?.name ? "Reopen in the sidebar resumes it"
      : `herdr-tree resume ${c.sessions.length === 1 ? names : "<name>"} resumes ${c.sessions.length > 1 ? "each" : "it"}`;
    openOverlay({
      mod: "confirm", kind: "dialog", width: 440, height: 170,
      props: { title: `Close ${names}?`, detail: `${c.sessions.length > 1 ? "Their conversations are" : "Its conversation is"} saved, and ${back}.`, command: c.command },
    });
  }

  renderRail(t) {
    const tree = layout();
    const menu = findNode(tree, "menu");
    const showing = menu && !menu.hidden ? menu.active ?? menu.children?.[0]?.id : null;
    const blocked = buildTree(terminals()).sessions.some((s) => s.status === "blocked");
    return v_flex().id("rail").size_full().bg(t.chrome).pt(8).gap(4).items_center()
      .children(RAIL.map((b) => h_flex().id(`rail-${b.id}`).size(34).items_center().justify_center().rounded(8).cursor_pointer()
        .tooltip(b.label)
        .when(showing === b.id, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(showing !== b.id, (el) => el.text_color(t.dim).hover((el) => el.bg(t.hover).text_color(t.foreground)))
        .on_click(() => railClick(layout(), "menu", b.id).forEach((c) => run(c.name, c.args)))
        .child(div().relative().child(svg(ICON(b.icon)).size(18))
          .when(b.id === "agents" && blocked, (el) => el.child(div().absolute().top(-2).right(-3).size(7).rounded_full().bg(t.blocked))))));
  }

  // ---- inbox --------------------------------------------------------------------------------

  initInbox(cx) {
    this.asks = [];
    if (checking()) return;
    const dir = `${statePath()}/asks`;
    // The CLI reads the ask files, so the inbox and the agents agree on what an ask is
    const load = async () => {
      try {
        const r = await exec(cliPath(), ["asks", "--json"]);
        if (r.code === 0) this.asks = openAsks(JSON.parse(r.stdout || "[]"));
        this.loadError = r.code === 0 ? null : (r.stderr || r.stdout).trim().split("\n")[0];
      } catch (e) {
        this.loadError = String(e?.message ?? e);
      }
      this.badge();
    };
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", dir]).catch(() => null);
      await load();
      cx.notify();
      try {
        for (;;) {
          await watchFolder(dir);
          await load();
          cx.notify();
        }
      } catch {
        cx.timer.every(15000, (cx) => cx.spawn(async (cx) => {
          await load();
          cx.notify();
        }));
      }
    });
  }

  // Open asks plus blocked sessions; set only on a change, since render calls it as terminals change
  badge(blocked = blockedSessions(buildTree(terminals()))) {
    const value = inboxBadge(this.asks ?? [], blocked);
    if (value !== this.shownBadge) setBadge(value);
    this.shownBadge = value;
    return value;
  }

  renderInbox(t) {
    const asks = this.asks ?? [];
    // Blocked sessions come live from terminals(), not from ask files: a prompt (workspace trust, a
    // permission dialog) shows here until it is answered in the session itself
    const blocked = blockedSessions(buildTree(terminals()));
    const total = checking() ? inboxBadge(asks, blocked) : this.badge(blocked);
    const count = total ? div().px(6).h(16).flex().items_center().rounded_full().bg(t.blocked)
      .text_size(10.5).font_bold().text_color(t.background).child(total) : null;
    const waiting = blocked.map((s) => h_flex().id(`blocked-${s.address}`).mx(8).mb(6).p(10).gap(10).items_center().rounded(8)
      .border_1().border_color(t.blocked).bg(t.raised)
      .child(div().w(10).flex_none().text_size(13).font_bold().text_color(t.blocked).child("!"))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(12.5).font_medium().text_color(t.foreground).child(s.name))
        .child(div().truncate().text_size(11).text_color(t.dim).child("Waiting on a prompt")))
      .child(button(t, `blocked-open-${s.address}`, "Open", false, () => focus(s.address))));
    const rows = asks.map((a) => v_flex().id(`ask-${a.id}`).mx(8).mb(6).p(10).gap(4).rounded(8).cursor_pointer()
      .border_1().border_color(t.border).bg(t.raised).hover((el) => el.bg(t.hover))
      .on_click(() => openOverlay({ mod: "herdr-tree", kind: "dialog", width: 580, props: { part: "ask", ask: a, cli: props()?.cli } }))
      .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
        .child(div().font_semibold().text_color(t.accent).child(a.id))
        .child(div().flex_1().min_w(0).truncate().child(a.from))
        .child(div().flex_none().child(age(a.created))))
      .child(div().text_size(12.5).line_height("18px").text_color(t.foreground).whitespace_normal().child(a.title)));
    return v_flex().id("inbox").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(header(t, "Inbox", count))
      .child(v_flex().id("inbox-list").flex_1().min_h(0).pb(8).overflow_y_scrollbar()
        .children(waiting.length + rows.length ? [...waiting, ...rows] : [div().px(14).py(4).text_size(12).whitespace_normal().text_color(this.loadError ? t.blocked : t.dim)
          .child(this.loadError ?? "Nothing needs you.")]));
  }

  // ---- ask dialog ---------------------------------------------------------------------------

  initAsk(cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.sent = null;
    this.reply = InputState.new({ placeholder: "Or write an answer…" });
    this.reply.on("submit", (_e, cx) => {
      const text = this.reply.value().trim();
      if (text) this.answer(text, cx);
    });
  }

  answer(text, cx) {
    if (this.sent?.state === "sending" || this.sent?.state === "sent") return;
    const a = props().ask;
    this.sent = { text, state: "sending" };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec(cliPath(), ["answer", a.id, text]);
        const res = r.code === 0 ? JSON.parse(r.stdout || "{}") : null;
        if (!res?.ok) this.sent = { text, state: "failed", error: (r.stderr || r.stdout).trim().replace(/^herdr-tree: /, "").split("\n")[0] };
        else if (!res.delivered) this.sent = { text, state: "failed", error: `Recorded, but ${a.from} isn't running to receive it. Tell its parent, or reopen ${a.from}.` };
        else {
          this.sent = { text, state: "sent" };
          return closeOverlay(props().overlay);
        }
      } catch (e) {
        this.sent = { text, state: "failed", error: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  renderAsk(t) {
    const a = props().ask;
    const options = Array.isArray(a.options) ? a.options : [];
    const live = !this.sent || this.sent.state === "failed";
    const from = buildTree(terminals()).sessions.find((s) => s.name === a.from);
    const status = this.sent?.state === "failed" ? this.sent.error : this.sent?.state === "sending" ? "Sending…"
      : options.length ? `Pick one to send it to ${a.from}, or write your own answer.` : `Your answer goes to ${a.from}.`;
    return v_flex().id("ask-dialog").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
          cx.stop_propagation();
        }
      })
      .w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().items_start().gap(10)
        .child(div().flex_none().text_size(15).font_semibold().text_color(t.accent).child(a.id))
        .child(div().flex_1().min_w(0).text_size(15).font_semibold().whitespace_normal().child(a.title))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(11.5).text_color(t.dim).child([a.from, a.project !== a.from && a.project, a.created && `asked ${age(a.created)} ago`].filter(Boolean).join(" · ")))
      .when(Boolean(a.detail), (el) => el.child(div().id("ask-detail").max_h(280).overflow_y_scrollbar().text_size(12.5).text_color(t.muted)
        .child(TextView.markdown("ask-detail-md", a.detail))))
      .when((a.links ?? []).length > 0, (el) => el.child(v_flex().gap(2).children(a.links.map((url, k) => div().id(`ask-link-${k}`).truncate()
        .text_size(12).text_color(t.accent).cursor_pointer().hover((el) => el.underline()).on_click(() => exec("open", [url])).child(url)))))
      .when(options.length > 0, (el) => el.child(v_flex().gap(6).children(options.map((o, k) => {
        const rec = a.recommend === k + 1;
        return h_flex().id(`ask-opt-${k}`).min_h(34).px(12).py(7).gap(10).items_start().rounded(7).bg(t.raised)
          .border_1().border_color(this.sent?.text === o ? t.solid : rec ? t.accent : t.input)
          .when(live, (el) => el.cursor_pointer().hover((el) => el.bg(t.hover)).on_click((_e, cx) => this.answer(o, cx)))
          .child(div().w(18).flex_none().font_semibold().text_color(rec ? t.accent : t.dim).child(`${k + 1}.`))
          .child(div().flex_1().min_w(0).whitespace_normal().child(o))
          .when(rec, (el) => el.child(div().flex_none().text_size(11).font_semibold().text_color(t.accent).child("Recommended")));
      }))))
      .child(h_flex().gap(8)
        .child(div().flex_1().child(Input.new(this.reply).h(34).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8)))
        .child(button(t, "ask-send", "Send", true, (_e, cx) => {
          const text = this.reply.value().trim();
          if (text) this.answer(text, cx);
        })))
      .child(div().text_size(11.5).whitespace_normal().text_color(this.sent?.state === "failed" ? t.blocked : t.dim).child(status))
      .child(h_flex().gap(8).pt(2)
        .when(Boolean(from), (el) => el.child(button(t, "ask-open", `Open ${a.from}`, false, () => {
          closeOverlay(props().overlay);
          focus(from.address);
        })))
        .child(div().flex_1())
        .child(button(t, "ask-close", "Close", false, () => closeOverlay(props().overlay))));
  }

  render() {
    const t = theme();
    const part = props()?.part;
    if (this.toast) return this.renderToast(t);
    if (part === "rail") return this.renderRail(t);
    if (part === "inbox") return this.renderInbox(t);
    if (part === "ask") return this.renderAsk(t);
    return this.renderAgents(t);
  }
}
