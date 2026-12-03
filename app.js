"use strict";
// Stardate: Luca's to-do screen. Reads today/today.json from the private stardate repository and
// writes taps and notes to inbox/, straight from this phone to GitHub. Nothing else is contacted.
(function () {
  const OWNER = "lucabodo", REPO = "stardate", BRANCH = "main";
  const API = "https://api.github.com/repos/" + OWNER + "/" + REPO + "/contents/";
  const K_TOKEN = "stardate.token", K_CACHE = "stardate.cache";
  const TIMEOUT_MS = 10000, STALE_HOURS = 26, GRACE_MS = 30 * 60000;
  const AREA = { real_estate: "Real estate", home: "Home", money: "Money", companies_tax: "Companies and tax",
                 family: "Family", health: "Health", car: "Car", work_admin: "Work admin" };
  const HOT = { overdue: 1, today: 1, tomorrow: 1 };
  const DID = { done: "Done", tomorrow: "Moved to tomorrow", dismiss: "Will not be shown again", wrong: "Marked as wrong",
                approve: "Rule approved", reject: "Rule rejected" };

  const str = (v) => (v === null || v === undefined ? "" : String(v));
  const arr = (v) => (Array.isArray(v) ? v : []);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };
  function loadCache() {
    try {
      const c = JSON.parse(store.get(K_CACHE) || "null");
      if (c && typeof c === "object") {
        if (!c.hidden || typeof c.hidden !== "object") c.hidden = {};
        c.notes = arr(c.notes);
        return c;
      }
    } catch (e) {}
    return { today: null, hidden: {}, notes: [] };
  }
  const state = { token: store.get(K_TOKEN), cache: loadCache(), error: "", badToken: false, loading: false,
                  sheet: null, toast: null, open: {}, lastRefresh: 0, confirmRemove: false, setupError: "", busy: false };
  const save = () => store.set(K_CACHE, JSON.stringify(state.cache));

  // ---------- GitHub ----------
  function fail(code, message) { const e = new Error(message); e.code = code; return e; }
  async function gh(token, path, init) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      return await fetch(API + path, Object.assign({ cache: "no-store", signal: ctl.signal }, init, {
        headers: Object.assign({ Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
                                 "X-GitHub-Api-Version": "2022-11-28" }, init && init.headers),
      }));
    } catch (e) {
      throw fail(0, "No connection");
    } finally {
      clearTimeout(timer);
    }
  }
  function httpFail(r) {
    if (r.status === 401) return fail(401, "GitHub refused the key");
    if (r.status === 403 || r.status === 429) {
      return r.headers.get("x-ratelimit-remaining") === "0" ? fail(429, "GitHub is busy, try again in a few minutes")
                                                            : fail(403, "GitHub refused the key");
    }
    if (r.status === 404) return fail(404, "This key cannot see your list");
    return fail(r.status, "GitHub error " + r.status);
  }
  async function fetchToday(token) {
    const r = await gh(token, "today/today.json?ref=" + BRANCH + "&t=" + Date.now(),
                       { headers: { Accept: "application/vnd.github.raw+json" } });
    if (!r.ok) throw httpFail(r);
    let doc = null;
    try { doc = JSON.parse(await r.text()); } catch (e) { doc = null; }
    if (!doc || typeof doc !== "object" || !Array.isArray(doc.items)) throw fail(-1, "The list on GitHub is unreadable");
    return doc;
  }
  function b64encode(text) {
    let bin = "";
    new TextEncoder().encode(text).forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(str(b64).replace(/\s/g, ""));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }
  // Append one entry to a JSON file in the repository: {"<key>": [...]}.
  async function append(token, path, key, entry) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const g = await gh(token, path + "?ref=" + BRANCH + "&t=" + Date.now());
      let doc = {}; doc[key] = [];
      let sha = null;
      if (g.status === 200) {
        const meta = await g.json();
        sha = meta.sha;
        if (str(meta.content).trim()) {
          let parsed = null;
          try { parsed = JSON.parse(b64decode(meta.content)); } catch (e) { parsed = null; }
          // Never overwrite a file that could not be read: earlier taps would be lost.
          if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed[key])) {
            throw fail(-1, "The inbox file on GitHub is unreadable. Nothing was changed.");
          }
          doc = parsed;
        }
      } else if (g.status !== 404) {
        throw httpFail(g);
      }
      doc[key].push(entry);
      const body = { message: "phone: " + key, content: b64encode(JSON.stringify(doc, null, 2)), branch: BRANCH };
      if (sha) body.sha = sha;
      const p = await gh(token, path, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (p.status === 200 || p.status === 201) return true;
      if (p.status !== 409 && p.status !== 422) throw httpFail(p);
    }
    throw fail(-1, "GitHub was busy, try again");
  }
  // One write at a time, in the order of the taps.
  let chain = Promise.resolve();
  function enqueue(fn) {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  }

  // ---------- actions ----------
  function problem(e) {
    if (e && (e.code === 401 || e.code === 403)) state.badToken = true;
    showToast("Not saved: " + str(e && e.message ? e.message : e), null);
  }
  async function refresh() {
    if (!state.token || state.loading) return;
    state.loading = true;
    render();
    try {
      const fresh = await fetchToday(state.token);
      // Keep a tap hidden unless the agent published well after it: a tap made during a run
      // has not been applied yet.
      const published = Date.parse(fresh.updated_at);
      const cut = isNaN(published) ? 0 : published - GRACE_MS;
      Object.keys(state.cache.hidden).forEach((id) => {
        const mark = state.cache.hidden[id];
        if (!mark || !(mark.at > cut)) delete state.cache.hidden[id];
      });
      state.cache.notes = state.cache.notes.filter((n) => n && n.at > cut);
      state.cache.today = fresh;
      state.error = "";
      state.badToken = false;
    } catch (e) {
      state.error = str(e.message || e);
      if (e.code === 401 || e.code === 403) state.badToken = true;
    }
    state.loading = false;
    state.lastRefresh = Date.now();
    save();
    render();
  }
  function act(item, action) {
    const id = str(item.id), title = str(item.title || item.text), at = new Date();
    if (!id || state.cache.hidden[id]) return Promise.resolve();
    const undoable = !id.startsWith("p-");
    state.cache.hidden[id] = { action: action, at: at.getTime(), title: title, undoable: undoable };
    state.sheet = null;
    save();
    showToast(DID[action] || "Saved", undoable ? id : null);
    return enqueue(() => append(state.token, "inbox/ticks.json", "ticks",
                                { id: id, title: title, action: action, at: at.toISOString() }))
      .catch((e) => { delete state.cache.hidden[id]; save(); problem(e); });
  }
  function undo(id) {
    const mark = state.cache.hidden[id];
    if (!mark) return Promise.resolve();
    delete state.cache.hidden[id];
    state.toast = null;
    save();
    render();
    return enqueue(() => append(state.token, "inbox/ticks.json", "ticks",
                                { id: id, title: mark.title, action: "undo", at: new Date().toISOString() }))
      .catch((e) => { state.cache.hidden[id] = mark; save(); problem(e); });
  }
  function addNote(text, input) {
    const clean = str(text).replace(/\s+/g, " ").trim().slice(0, 300);
    if (!clean) return Promise.resolve();
    const at = new Date();
    const note = { text: clean, at: at.getTime() };
    state.cache.notes.push(note);
    save();
    if (input) input.value = "";
    showToast("Added. On your list after the next run.", null);
    return enqueue(() => append(state.token, "inbox/capture.json", "captures", { text: clean, at: at.toISOString() }))
      .catch((e) => {
        state.cache.notes = state.cache.notes.filter((n) => n !== note);
        save();
        if (input && !input.value) input.value = clean;
        problem(e);
      });
  }
  async function connect(value) {
    const t = str(value).trim();
    if (!t || state.busy) return;
    state.busy = true; state.setupError = "";
    render();
    try {
      const fresh = await fetchToday(t);
      store.set(K_TOKEN, t);
      state.token = t;
      state.cache.today = fresh;
      state.badToken = false; state.error = ""; state.lastRefresh = Date.now();
      save();
    } catch (e) {
      state.setupError = e.code === 401 || e.code === 403 ? "GitHub refused this key. Copy it again and retry."
        : e.code === 404 ? "This key cannot see the stardate repository."
        : e.code === 0 ? "No connection. Try again." : str(e.message);
    }
    state.busy = false;
    render();
  }
  function removeKey() {
    store.del(K_TOKEN);
    state.token = null; state.badToken = false; state.confirmRemove = false; state.setupError = "";
    render();
  }

  // ---------- drawing (text is always set as text, never as markup) ----------
  function h(tag, props) {
    const n = document.createElement(tag);
    for (const k in props || {}) {
      const v = props[k];
      if (k === "class") n.className = v;
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, "");
      else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v);
    }
    const add = (c) => {
      if (Array.isArray(c)) c.forEach(add);
      else if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    };
    for (let i = 2; i < arguments.length; i++) add(arguments[i]);
    return n;
  }
  let toastTimer = null;
  function showToast(text, undoId) {
    state.toast = { text: text, undoId: undoId };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { state.toast = null; render(); }, 6000);
    render();
  }
  function ageHours(t) {
    const ms = t ? Date.parse(t.updated_at) : NaN;
    return isNaN(ms) ? 999 : (Date.now() - ms) / 3600000;
  }
  function stamp(t) {
    const ms = t ? Date.parse(t.updated_at) : NaN;
    if (isNaN(ms)) return "No list yet";
    const d = new Date(ms);
    const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return "Updated " + (ageHours(t) < 20 ? time : d.toLocaleDateString([], { weekday: "short" }) + " " + time);
  }
  function meta(item) {
    const parts = [];
    if (AREA[item.area]) parts.push(h("span", { class: "dot a-" + item.area }), h("span", null, AREA[item.area]));
    const when = str(item.when);
    if (when) parts.push(h("span", { class: "when" + (HOT[when] ? " hot" : "") }, (parts.length ? "· " : "") + when));
    return parts.length ? h("span", { class: "m" }, parts) : null;
  }
  function row(item) {
    const title = str(item.title);
    return h("div", { class: "row", "data-id": str(item.id) },
      h("button", { class: "tick", type: "button", "aria-label": "Done: " + title, onclick: () => act(item, "done") }, h("span")),
      h("button", { class: "body", type: "button", onclick: () => { state.sheet = { item: item, confirm: false }; render(); } },
        h("span", { class: "t" }, title), meta(item)));
  }
  function section(title, items, emptyText) {
    if (!items.length && !emptyText) return [];
    return [h("h2", null, title),
            h("div", { class: "card" }, items.length ? items.map(row) : h("div", { class: "empty" }, emptyText))];
  }
  function folded(key, title, items) {
    if (!items.length) return [];
    const open = !!state.open[key];
    return [h("h2", null, h("button", { type: "button", "aria-expanded": open ? "true" : "false",
                                        onclick: () => { state.open[key] = !open; render(); } },
                            title + " (" + items.length + ")", h("span", { class: "chev" }, open ? "–" : "+"))),
            open ? h("div", { class: "card" }, items.map(row)) : null];
  }
  function sheetView() {
    const s = state.sheet;
    if (!s) return null;
    const item = s.item, isCal = str(item.id).startsWith("cal-");
    const close = () => { state.sheet = null; render(); };
    const btn = (label, cls, fn) => h("button", { class: "btn " + cls, type: "button", onclick: fn }, label);
    let kids;
    if (s.confirm) {
      kids = [h("h3", null, "Stop showing this?"), h("p", { class: "sub" }, "It will not be raised again."),
              btn("Stop showing", "danger", () => act(item, "dismiss")), btn("Cancel", "", close)];
    } else {
      kids = [h("h3", null, str(item.title)), h("p", { class: "sub" }, [AREA[item.area], str(item.when)].filter(Boolean).join(" · ")),
              btn("Done", "primary", () => act(item, "done"))];
      if (isCal) kids.push(btn("Hide for today", "", () => act(item, "dismiss")));
      else kids.push(btn("Tomorrow", "", () => act(item, "tomorrow")),
                     btn("Not relevant, stop showing", "", () => { s.confirm = true; render(); }),
                     btn("Wrong: not mine or bad info", "danger", () => act(item, "wrong")));
      kids.push(btn("Cancel", "", close));
    }
    return h("div", { class: "scrim", onclick: (e) => { if (e.target === e.currentTarget) close(); } },
             h("div", { class: "sheet", role: "dialog", "aria-modal": "true" }, kids));
  }
  function toastView() {
    const t = state.toast;
    if (!t) return null;
    return h("div", { class: "toast", role: "status" }, h("span", null, t.text),
             t.undoId ? h("button", { type: "button", onclick: () => undo(t.undoId) }, "Undo") : null);
  }
  function setupView() {
    const input = h("input", { type: "password", placeholder: "Paste the key here", autocomplete: "off", autocapitalize: "off",
                               spellcheck: "false", "aria-label": "GitHub key" });
    return h("div", { class: "setup" },
      h("h1", null, "Stardate"),
      h("p", null, "Paste your key once. It stays on this phone and only opens your own list."),
      h("form", { onsubmit: (e) => { e.preventDefault(); connect(input.value); } }, input,
        h("button", { class: "btn primary", type: "submit", disabled: state.busy }, state.busy ? "Checking…" : "Connect")),
      state.setupError ? h("p", { class: "err", role: "alert" }, state.setupError) : null);
  }

  const root = document.getElementById("app");
  let shell = null;
  function buildShell() {
    const input = h("input", { type: "text", placeholder: "Add a to-do…", "aria-label": "Add a to-do", maxlength: "300",
                               autocomplete: "off", enterkeyhint: "done" });
    shell = { header: h("header"), main: h("main"), layer: h("div"),
              bar: h("div", { class: "addbar" },
                     h("form", { onsubmit: (e) => { e.preventDefault(); addNote(input.value, input); } }, input,
                       h("button", { type: "submit", "aria-label": "Add" }, "+"))) };
    root.replaceChildren(shell.header, shell.main, shell.bar, shell.layer);
  }
  function render() {
    if (!state.token) { shell = null; root.replaceChildren(setupView()); return; }
    if (!shell) buildShell();
    const c = state.cache, t = c.today;
    const visible = (list) => arr(list).filter((i) => i && i.id && !c.hidden[str(i.id)]);
    const top = visible(t && t.items);
    const needs = top.filter((i) => !str(i.id).startsWith("cal-"));
    const cal = top.filter((i) => str(i.id).startsWith("cal-"));
    const more = visible(t && t.more), waiting = visible(t && t.waiting);
    const proposals = arr(t && t.proposals).filter((p) => p && p.id && !c.hidden[str(p.id)]);

    const headline = !t ? "Stardate" : needs.length === 0 ? "Nothing needs you"
      : needs.length + (needs.length === 1 ? " thing needs you" : " things need you");
    shell.header.replaceChildren(
      h("div", { class: "titles" },
        h("div", { class: "date" }, new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })),
        h("h1", null, headline),
        h("div", { class: "stamp" }, stamp(t) + (more.length ? " · " + more.length + " later" : ""))),
      h("button", { class: "round" + (state.loading ? " spin" : ""), type: "button", "aria-label": "Refresh", onclick: refresh }, "↻"));

    const kids = [];
    if (state.badToken) {
      kids.push(h("div", { class: "banner warn" }, "GitHub refused your key. It may have expired. ",
                  h("button", { class: "btn", type: "button", onclick: removeKey }, "Enter a new key")));
    } else if (state.error) {
      kids.push(h("div", { class: "banner" + (t ? "" : " warn") }, t ? "Could not refresh (" + state.error + "). Showing the last list." : state.error));
    }
    if (t && ageHours(t) > STALE_HOURS) {
      kids.push(h("div", { class: "banner warn" }, "This list is out of date. The last run was " + stamp(t).replace("Updated ", "") + "."));
    }
    if (proposals.length) {
      kids.push(h("h2", null, "Proposed rules"), h("div", { class: "card" }, proposals.map((p) =>
        h("div", { class: "proposal", "data-id": str(p.id) }, h("p", null, str(p.text)),
          h("div", { class: "pair" },
            h("button", { class: "btn primary", type: "button", onclick: () => act(p, "approve") }, "Approve"),
            h("button", { class: "btn", type: "button", onclick: () => act(p, "reject") }, "Reject"))))));
    }
    kids.push(section("Needs you", needs, t ? "Nothing needs you." : "No list loaded yet."));
    kids.push(section("On the calendar", cal));
    if (c.notes.length) {
      kids.push(h("h2", null, "Added by you"), h("div", { class: "card" }, c.notes.map((n) =>
        h("div", { class: "row plain" }, h("div", { class: "body" }, h("span", { class: "t" }, str(n.text)),
          h("span", { class: "m" }, "On your list after the next run"))))));
    }
    kids.push(folded("more", "Later", more));
    kids.push(folded("waiting", "Waiting on others", waiting));
    const ticked = Object.keys(c.hidden).filter((id) => c.hidden[id] && c.hidden[id].title && c.hidden[id].undoable !== false);
    if (ticked.length) {
      kids.push(h("h2", null, "Ticked"), h("div", { class: "card" }, ticked.map((id) =>
        h("div", { class: "row plain done" }, h("div", { class: "body" }, h("span", { class: "t" }, str(c.hidden[id].title)),
          h("span", { class: "m" }, DID[c.hidden[id].action] || "")),
          h("button", { class: "undo", type: "button", onclick: () => undo(id) }, "Undo")))));
    }
    kids.push(h("footer", null, h("button", { type: "button", onclick: () => {
      if (state.confirmRemove) removeKey(); else { state.confirmRemove = true; render(); }
    } }, state.confirmRemove ? "Tap again to remove the key" : "Remove the key from this phone")));
    const flat = [];
    (function push(x) { if (Array.isArray(x)) x.forEach(push); else if (x) flat.push(x); })(kids);
    shell.main.replaceChildren.apply(shell.main, flat);
    shell.layer.replaceChildren.apply(shell.layer, [sheetView(), toastView()].filter(Boolean));
  }

  // ---------- start ----------
  render();
  refresh();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - state.lastRefresh > 60000) refresh();
  });
  setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 5 * 60000);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
