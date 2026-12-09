"use strict";
// Stardate: Luca's own to-do app. It reads today/app.json from the private stardate repository and
// writes what he does to inbox/, straight from this phone to GitHub. Nothing else is contacted.
(function () {
  const D = window.SDDates, icon = window.SDIcon;
  const OWNER = "lucabodo", REPO = "stardate", BRANCH = "main";
  const API = "https://api.github.com/repos/" + OWNER + "/" + REPO + "/contents/";
  const K_TOKEN = "stardate.token", K_CACHE = "stardate.cache2", K_LOOK = "stardate.look";
  const TIMEOUT_MS = 10000, STALE_HOURS = 26, LIVE_STALE_HOURS = 6, GRACE_MS = 30 * 60000, HOLD_MS = 900;
  const AREA = { real_estate: "Real estate", home: "Home", money: "Money", companies_tax: "Companies and tax",
                 family: "Family", health: "Health", car: "Car", work_admin: "Work admin" };
  const TABS = [["today", "Today"], ["week", "Week"], ["projects", "Projects"], ["waiting", "Waiting"], ["done", "Done"]];
  const LOOKS = [["swiss", "Swiss"], ["daylight", "Daylight"], ["paper", "Paper"], ["graphite", "Graphite"]];
  const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
  const HIDES = { done: 1, dismiss: 1, wrong: 1, approve: 1, reject: 1, answered: 1 };

  const str = (v) => (v === null || v === undefined ? "" : String(v));
  const arr = (v) => (Array.isArray(v) ? v : []);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };
  function loadCache() {
    let c = null;
    try { c = JSON.parse(store.get(K_CACHE) || "null"); } catch (e) { c = null; }
    if (!c || typeof c !== "object") c = {};
    const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
    return { doc: c.doc && typeof c.doc === "object" ? c.doc : null, marks: obj(c.marks), mine: arr(c.mine), queue: arr(c.queue),
             seen: c.seen && typeof c.seen === "object" ? c.seen : null, open: obj(c.open), prep: obj(c.prep),
             later: str(c.later), push: !!c.push, device: str(c.device) };
  }
  const c = loadCache();
  const state = { token: store.get(K_TOKEN), tab: "today", loading: false, error: "", offline: false, badToken: false, stuck: false,
                  sheet: null, toast: null, capture: false, search: false, busy: false, setupError: "", lastRefresh: 0,
                  fresh: {}, scroll: {}, queueSince: 0, pushNote: "", pushKey: "" };
  const save = () => store.set(K_CACHE, JSON.stringify(c));
  const pending = {}; // ticks in their short grace period: id -> timer
  // Inside the iPhone app this page runs in a frame the app owns; the app hands over the phone's
  // notification address and is told how many things need him (the number on the icon).
  const NATIVE = window.ReactNativeWebView || null;
  const tell = (msg) => { if (NATIVE) { try { NATIVE.postMessage(JSON.stringify(msg)); } catch (e) {} } };

  // ---------- GitHub ----------
  function fail(code, message) { const e = new Error(message); e.code = code; return e; }
  async function gh(token, path, init) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(API + path, Object.assign({ cache: "no-store", signal: ctl.signal }, init, {
        headers: Object.assign({ Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
                                 "X-GitHub-Api-Version": "2022-11-28" }, init && init.headers),
      }));
      // Read the whole answer inside the time limit: a reply that stalls half-way counts as no connection.
      const text = await r.text();
      return { status: r.status, ok: r.ok, headers: r.headers, text: async () => text, json: async () => JSON.parse(text) };
    } catch (e) {
      throw fail(0, "No connection");
    } finally {
      clearTimeout(timer);
    }
  }
  function httpFail(r) {
    if (r.status === 401) return fail(401, "GitHub refused the key");
    if (r.status === 403 || r.status === 429) {
      return r.headers.get("x-ratelimit-remaining") === "0" ? fail(429, "Your list is busy. Try again in a few minutes.")
                                                            : fail(403, "GitHub refused the key");
    }
    if (r.status === 404) return fail(404, "This key cannot see your list");
    return fail(r.status, "GitHub error " + r.status);
  }
  async function fetchDoc(token) {
    const r = await gh(token, "today/app.json?ref=" + BRANCH + "&t=" + Date.now(),
                       { headers: { Accept: "application/vnd.github.raw+json" } });
    if (!r.ok) throw httpFail(r);
    let doc = null;
    try { doc = JSON.parse(await r.text()); } catch (e) { doc = null; }
    if (!doc || typeof doc !== "object" || !Array.isArray(doc.items)) throw fail(-1, "The list could not be read");
    return doc;
  }
  function b64encode(text) {
    let bin = "";
    new TextEncoder().encode(text).forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(str(b64).replace(/\s/g, ""));
    return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  }
  // Write one change to a JSON file in the repository. kind "append": add an entry to {"<key>": [...]};
  // kind "put": replace the file. Never overwrites a file that could not be read.
  async function send(token, job) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const g = await gh(token, job.path + "?ref=" + BRANCH + "&t=" + Date.now());
      let doc = job.kind === "put" ? job.doc : {};
      let sha = null;
      if (job.kind !== "put") doc[job.key] = [];
      if (g.status === 200) {
        const meta = await g.json();
        sha = meta.sha;
        if (job.kind !== "put" && str(meta.content).trim()) {
          let parsed = null;
          try { parsed = JSON.parse(b64decode(meta.content)); } catch (e) { parsed = null; }
          if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed[job.key])) {
            throw fail(-1, "The inbox file on GitHub is unreadable. Nothing was changed.");
          }
          doc = parsed;
        }
      } else if (g.status !== 404) {
        throw httpFail(g);
      }
      if (job.kind !== "put") doc[job.key].push(job.entry);
      const body = { message: "phone: " + (job.key || "settings"), content: b64encode(JSON.stringify(doc, null, 2)), branch: BRANCH };
      if (sha) body.sha = sha;
      const p = await gh(token, job.path, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (p.status === 200 || p.status === 201) return true;
      if (p.status !== 409 && p.status !== 422) throw httpFail(p);
    }
    throw fail(0, "GitHub was busy");
  }
  // Tell the hub something changed, so a run picks it up within minutes. Losing a ring is harmless: the two-hourly run catches up.
  function ring() {
    const hub = c.doc && c.doc.hub;
    if (!hub || !/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(str(hub.url)) || !hub.key) return;
    try {
      fetch(hub.url + "/ring", { method: "POST", headers: { Authorization: "Bearer " + hub.key, "Content-Type": "application/json" }, body: '{"source":"phone"}', keepalive: true }).catch(() => {});
    } catch (e) { /* nothing to do */ }
  }
  // The iPhone app's notification address goes to the hub once, and again only if Apple changes it.
  let registering = false;
  async function registerDevice() {
    const hub = c.doc && c.doc.hub, token = str(window.SD_PUSH_TOKEN);
    if (registering || !/^ExponentPushToken\[[A-Za-z0-9_-]{10,80}\]$/.test(token) || c.device === token) return;
    if (!hub || !/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(str(hub.url)) || !hub.key) return;
    registering = true;
    try {
      const r = await fetch(hub.url + "/device", { method: "POST", headers: { Authorization: "Bearer " + hub.key, "Content-Type": "application/json" }, body: JSON.stringify({ token: token }) });
      if (r.status === 200) { c.device = token; save(); }
    } catch (e) { /* tried again at the next refresh */ }
    registering = false;
  }
  // Every change is kept on the phone until GitHub has it, in the order it was made.
  let pumping = false;
  async function pump() {
    if (pumping || !state.token) return;
    pumping = true;
    let rang = false;
    while (c.queue.length) {
      const job = c.queue[0];
      try {
        await send(state.token, job);
        c.queue.shift();
        rang = true;
        // The grace period counts from when GitHub got it, not from when he tapped (he may have been offline).
        const sent = job.entry && job.entry.id;
        if (sent && c.marks[sent]) c.marks[sent].at = Date.now();
        c.mine.forEach((n) => { if (n && n.id === sent) n.at = Date.now(); });
        state.stuck = false;
        save();
      } catch (e) {
        if (typeof e.code !== "number" || e.code === 0 || e.code === 429 || e.code >= 500) { state.stuck = true; break; } // keep it and try again later
        // A refused key loses nothing: what he did stays queued and goes out once a new key is in.
        if (e.code === 401 || e.code === 403) { state.badToken = true; state.stuck = true; break; }
        c.queue.shift();
        rollback(job);
        save();
        showToast("Not saved. Try again.", null);
      }
    }
    pumping = false;
    if (!c.queue.length && rang) ring();
    if (!c.queue.length) state.queueSince = 0;
    render();
  }
  function enqueue(job) {
    c.queue.push(job);
    if (!state.queueSince) state.queueSince = Date.now();
    save();
    pump();
    setTimeout(render, 2100);
  }
  function rollback(job) {
    const e = job.entry || {};
    if (job.key === "ticks" && e.id) delete c.marks[e.id];
    if (job.key === "captures" && e.id) c.mine = c.mine.filter((n) => n.id !== e.id);
    state.fresh[e.id] = true;
  }

  // ---------- the list as Luca sees it: what the agent published, plus what he has done since ----------
  function model() {
    const doc = c.doc || {}, now = new Date(), today = D.iso(now);
    const known = {};
    const apply = (raw) => {
      const x = Object.assign({}, raw), m = c.marks[x.id];
      if (m) {
        if (m.pinned !== undefined) x.pinned = m.pinned;
        if (m.answer) x.answer = m.answer;
        if (m.when && m.when > today) { x.bucket = "snoozed"; x.show_on = m.when; }
        if (m.hide) x.hidden = m.hide;
        // He asked for a first shot after this list was published: show it as under way.
        if (m.shot && !(m.shot < Date.parse(doc.updated_at))) x.shot = { state: "asked" };
      }
      return x;
    };
    const items = arr(doc.items).filter((i) => i && i.id && i.title).map((i) => { known[i.id] = true; return apply(i); });
    const mine = c.mine.filter((n) => n && n.id && !known[n.id]).map((n) => apply(
      { id: n.id, title: str(n.text).slice(0, 48), what: str(n.text), due: n.due || null, typed: true, local: true, bucket: "mine",
        area: "home", kind: "do", type: "errand", age: 0 }));
    const all = items.concat(mine).filter((i) => !i.hidden);
    const pinnedFirst = (list) => list.filter((i) => i.pinned).concat(list.filter((i) => !i.pinned));
    const ready = all.filter((i) => i.shot && (i.shot.state === "ready" || i.shot.state === "failed"));
    const isReady = {};
    ready.forEach((i) => { isReady[i.id] = true; });
    const needs = pinnedFirst(all.filter((i) => !isReady[i.id] && (i.bucket === "now" || (i.pinned && i.bucket === "later"))));
    const later = all.filter((i) => i.bucket === "later" && !i.pinned);
    const hiddenIds = (list) => arr(list).filter((x) => x && x.id && !(c.marks[x.id] && c.marks[x.id].hide));
    return {
      doc, now, today, all, needs, later, ready,
      yours: all.filter((i) => i.bucket === "mine" || (i.typed && i.bucket === "later" && !i.pinned)),
      waiting: all.filter((i) => i.bucket === "waiting").sort((a, b) => (b.age || 0) - (a.age || 0)),
      snoozed: all.filter((i) => i.bucket === "snoozed"),
      appts: hiddenIds(doc.appointments).filter((a) => D.parseIso(a.date)),
      plan: arr(doc.plan).filter((b) => b && b.id).map((b) => {
        const m = c.marks[b.id];
        return Object.assign({}, b, m && m.plan && b.status !== "on_calendar" ? { status: m.plan } : null);
      }).filter((b) => b.status !== "skipped"),
      proposals: hiddenIds(doc.proposals), questions: hiddenIds(doc.questions), interview: hiddenIds(doc.interview),
      review: doc.review || null, done: arr(doc.done).filter((x) => x && x.id), health: doc.health || {},
    };
  }
  const find = (M, id) => M.all.find((i) => i.id === id) || null;

  // ---------- actions ----------
  const SAID = { done: "Done", tomorrow: "Moved to tomorrow", dismiss: "Won't show this again", wrong: "Marked wrong.",
                 pin: "Pinned", unpin: "Unpinned", approve: "Rule approved", reject: "Rule declined", accept: "Added to your plan",
                 skip: "Skipped", received: "Marked as received", shot: "Asked · result in minutes" };
  function act(item, action, value, said) {
    const id = str(item.id), at = new Date();
    if (!id) return;
    const m = c.marks[id] || {};
    m.at = at.getTime();
    m.title = str(item.title || item.text);
    let undoable = false;
    if (action === "done" || action === "dismiss" || action === "wrong") { m.hide = action; undoable = true; }
    else if (action === "approve" || action === "reject") m.hide = action;
    else if (action === "tomorrow") { m.when = D.iso(D.addDays(at, 1)); undoable = true; }
    else if (action === "date") { m.when = str(value); undoable = true; }
    else if (action === "pin") m.pinned = true;
    else if (action === "unpin") m.pinned = false;
    else if (action === "answer") { if (/^[qi]-/.test(id)) m.hide = "answered"; else m.answer = str(value); }
    else if (action === "accept") m.plan = "accepted";
    else if (action === "skip") m.plan = "skipped";
    else if (action === "shot") m.shot = at.getTime();
    c.marks[id] = m;
    const entry = { id: id, title: m.title, action: action, at: at.toISOString() };
    if (value !== undefined && value !== null) entry.value = str(value);
    const label = said || (action === "date" ? "Moved to " + D.full(D.parseIso(value) || at) : action === "answer" ? "Noted" : SAID[action] || "Saved");
    state.sheet = state.sheet && state.sheet.kind === "q" ? state.sheet : (action === "pin" || action === "unpin" || action === "answer" || action === "shot" ? state.sheet : null);
    showToast(label, undoable ? id : null);
    enqueue({ kind: "append", path: "inbox/ticks.json", key: "ticks", entry: entry });
  }
  function undo(id) {
    const m = c.marks[id];
    if (!m) return;
    delete m.hide; delete m.when; delete m.plan; delete m.shot;
    m.at = Date.now();
    state.toast = null;
    enqueue({ kind: "append", path: "inbox/ticks.json", key: "ticks", entry: { id: id, title: str(m.title), action: "undo", at: new Date().toISOString() } });
  }
  // A tick holds for a moment before it counts, so a slip of the thumb costs nothing.
  function tick(item) {
    const id = str(item.id);
    if (pending[id]) { clearTimeout(pending[id]); delete pending[id]; render(); return; }
    pending[id] = setTimeout(() => {
      const el = document.querySelector('.row[data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
      const finish = () => { delete pending[id]; act(item, "done", null, item.bucket === "waiting" ? SAID.received : null); };
      if (!el) return finish();
      el.style.setProperty("max-height", el.offsetHeight + "px");
      void el.offsetHeight;
      el.classList.add("collapsing");
      setTimeout(finish, 270);
    }, HOLD_MS);
    render();
  }
  function addMine(text, due, words) {
    const clean = str(text).replace(/\s+/g, " ").trim().slice(0, 300);
    if (!clean) return false;
    const at = new Date();
    const id = D.iso(at) + "-u-" + (at.getTime().toString(36) + Math.random().toString(36).slice(2, 6)).slice(-10);
    c.mine.push({ id: id, text: clean, due: due || null, at: at.getTime() });
    const entry = { text: clean, at: at.toISOString(), id: id };
    if (due) { entry.due = due; entry.due_text = str(words).slice(0, 40); }
    state.fresh[id] = true;
    enqueue({ kind: "append", path: "inbox/capture.json", key: "captures", entry: entry });
    showToast("Added", null);
    return true;
  }
  async function refresh() {
    if (!state.token || state.loading) return;
    state.loading = true;
    render();
    try {
      const fresh = await fetchDoc(state.token);
      // Keep what he did unless the agent published well after it: a tap made during a run has not been applied yet.
      const published = Date.parse(fresh.updated_at);
      const cut = isNaN(published) ? 0 : published - GRACE_MS;
      const ids = {};
      arr(fresh.items).forEach((i) => { if (i && i.id) ids[i.id] = true; });
      const waiting = {};   // not yet on GitHub: no run can have seen it
      c.queue.forEach((j) => { if (j && j.entry && j.entry.id) waiting[j.entry.id] = true; });
      Object.keys(c.marks).forEach((id) => { if (!waiting[id] && (!c.marks[id] || !(c.marks[id].at > cut))) delete c.marks[id]; });
      c.mine = c.mine.filter((n) => n && !ids[n.id] && (waiting[n.id] || n.at > cut));   // once a run has seen it, the list speaks for it
      if (c.seen && c.doc) arr(fresh.items).forEach((i) => { if (i && i.id && !c.seen[i.id]) state.fresh[i.id] = true; });
      c.doc = fresh;
      state.error = ""; state.offline = false; state.badToken = false;
    } catch (e) {
      state.error = str(e.message || e);
      state.offline = e.code === 0;
      if (e.code === 401 || e.code === 403) state.badToken = true;
    }
    state.loading = false;
    state.lastRefresh = Date.now();
    save();
    render();
    pump();
    registerDevice();
  }
  function rememberSeen() {
    if (!c.doc) return;
    c.seen = {};
    arr(c.doc.items).forEach((i) => { if (i && i.id) c.seen[i.id] = 1; });
    save();
  }
  async function connect(value) {
    const t = str(value).trim();
    if (!t || state.busy) return;
    state.busy = true; state.setupError = "";
    render();
    try {
      c.doc = await fetchDoc(t);
      store.set(K_TOKEN, t);
      state.token = t;
      state.badToken = false; state.error = ""; state.lastRefresh = Date.now();
      save();
    } catch (e) {
      state.setupError = e.code === 401 || e.code === 403 ? "That key was refused. Copy it again and retry."
        : e.code === 404 ? "This key cannot see the stardate repository."
        : e.code === 0 ? "No connection. Try again." : str(e.message);
    }
    state.busy = false;
    render();
    pump();
  }
  function removeKey() {
    store.del(K_TOKEN);
    state.token = null; state.badToken = false; state.sheet = null; state.setupError = "";
    render();
  }
  function setLook(look) {
    store.set(K_LOOK, look);
    document.documentElement.setAttribute("data-look", look);
    paintChrome();
    render();
  }
  function paintChrome() {
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", bg));
  }
  // ---------- notifications (offered only when a key is configured) ----------
  // The hub holds the signing key; the page only ever sees its public half (from the live check).
  const hubOf = () => { const hub = c.doc && c.doc.hub; return hub && /^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(str(hub.url)) && hub.key ? hub : null; };
  const hubCall = (path, init) => { const hub = hubOf(); return fetch(hub.url + path, Object.assign({ cache: "no-store" }, init, { headers: Object.assign({ Authorization: "Bearer " + hub.key, "Content-Type": "application/json" }, init && init.headers) })); };
  function canPush() { return !NATIVE && !!hubOf() && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }
  async function togglePush() {
    try {
      if (c.push) {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) await sub.unsubscribe();
        c.push = false;
        hubCall("/subscribe", { method: "POST", body: JSON.stringify({ subscription: null }) }).catch(() => {});
      } else {
        // Asked first, while the tap still counts as his: the iPhone refuses a request that comes later.
        const perm = await Notification.requestPermission();
        if (perm !== "granted") { state.pushNote = "Blocked. Turn them on in iPhone Settings, under Notifications, Stardate."; render(); return; }
        if (!state.pushKey) { const l = await (await hubCall("/live")).json(); state.pushKey = str(l.push_key); }
        const pad = "=".repeat((4 - (state.pushKey.length % 4)) % 4);
        const key = Uint8Array.from(atob((state.pushKey + pad).replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
        const reg = await navigator.serviceWorker.ready;
        const old = await reg.pushManager.getSubscription();
        if (old) await old.unsubscribe();
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        const r = await hubCall("/subscribe", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON() }) });
        if (r.status !== 200) throw new Error("hub " + r.status);
        c.push = true;
      }
      state.pushNote = "";
    } catch (e) {
      state.pushNote = "Notifications could not be turned on from this phone.";
    }
    save();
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
    const add = (x) => {
      if (Array.isArray(x)) x.forEach(add);
      else if (x !== null && x !== undefined && x !== false) n.appendChild(typeof x === "string" ? document.createTextNode(x) : x);
    };
    for (let i = 2; i < arguments.length; i++) add(arguments[i]);
    return n;
  }
  const btn = (label, cls, fn, extra) => h("button", Object.assign({ class: "btn " + (cls || ""), type: "button", onclick: fn }, extra), label);
  let toastTimer = null;
  function showToast(text, undoId) {
    state.toast = { text: text, undoId: undoId, n: Date.now() };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { state.toast = null; render(); }, 6000);
    render();
  }
  const clock = (ms) => new Date(ms).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" }).replace(/\./g, "").toUpperCase();
  function lastRun(doc) {
    const ms = doc ? Date.parse(doc.updated_at) : NaN;
    if (isNaN(ms)) return null;
    const hours = (Date.now() - ms) / 3600000, d = new Date(ms);
    return { ms: ms, hours: hours, text: (D.iso(d) === D.iso(new Date()) ? "" : D.short(d) + " ") + clock(ms) };
  }
  // With the hub, a run comes at least every two hours in the daytime: six hours without one is out of date.
  // At night nothing runs by itself, so the morning's first look is not an alarm.
  function stale(run) {
    if (!run) return false;
    if (run.hours > STALE_HOURS) return true;
    const hr = new Date().getHours();
    return !!hubOf() && run.hours > LIVE_STALE_HOURS && hr >= 12 && hr < 21;
  }
  function healthLine(M) {
    const run = lastRun(c.doc);
    if (state.badToken) return { text: "Key refused · tap to fix", cls: "bad" };
    if (state.loading) return { text: "Checking…", cls: "" };
    if (c.queue.length && state.stuck) return { text: c.queue.length + (c.queue.length === 1 ? " change" : " changes") + " waiting to send", cls: "warn" };
    if (c.queue.length && state.queueSince && Date.now() - state.queueSince > 2000) return { text: "Saving…", cls: "" };
    if (!run) return { text: "No list yet", cls: "" };
    if (stale(run)) return { text: "Last run " + run.text + " · out of date", cls: "warn" };
    if (state.trouble) return { text: "Last run " + run.text + " · runs are failing", cls: "warn" };
    if (state.error && !state.offline) return { text: "Could not refresh · list from " + run.text, cls: "warn" };
    if (state.offline) return { text: "Offline · list from " + run.text, cls: "warn" };
    return { text: "Last run " + run.text + " ✓", cls: "" };
  }
  function money(a) { const t = str(a).replace(/\s*CAD$/i, "").trim(); return /\$/.test(t) ? t : "$" + t; }
  function metaLine(i, o) {
    o = o || {};
    const parts = [], push = (node) => { if (parts.length) parts.push(h("span", { class: "sep" })); parts.push(node); };
    if (o.lead) push(h("span", null, o.lead));
    if (i.bucket === "snoozed" && i.show_on && !o.noDue) push(h("span", { class: "due" }, "Back " + (D.dueLabel(i.show_on, new Date()) || { text: "" }).text));
    else if (!o.noDue) {
      const due = D.dueLabel(i.due, new Date());
      if (due) push(h("span", { class: "due " + due.tone }, due.text));
    }
    if (!i.private) {
      const who = !o.lead && !o.wait && i.who && i.who !== "Luca" && !i.typed ? str(i.who).split(/[,(]/)[0].trim().slice(0, 22) : "";
      if (who) push(h("span", { class: "who" }, who + (i.kind === "reply" && !i.due && i.age >= 2 ? ", " + i.age + " days" : "")));
      if (!o.noProject) {
        const name = i.project || (who ? "" : AREA[i.area]);
        if (name) push(h("span", { class: "proj" }, h("span", { class: "dot a-" + str(i.area) }), name));
      }
      const shot = i.shot && i.shot.state;
      const pill = shot === "ready" ? "Ready" : shot === "failed" ? "Needs you" : shot === "asked" ? "Working" : shot === "desk" ? "At your PC" : i.options && !i.answer ? "Decide" : i.draft ? (i.bucket === "waiting" ? "Nudge ready" : "Draft ready") : "";
      if (i.amount && !(pill && parts.length > 2)) push(h("span", { class: "amt" }, money(i.amount)));
      if (pill) push(h("span", { class: "pill" }, pill));
    }
    if (i.private && i.shot && i.shot.state) push(h("span", { class: "pill" }, i.shot.state === "ready" ? "Ready" : i.shot.state === "failed" ? "Needs you" : "Working"));
    if (i.local) push(h("span", null, (c.doc && c.doc.hub ? "Filed in minutes" : "Filed at the next run")));
    return parts.length ? h("span", { class: "m" }, parts) : null;
  }
  function titleNode(i) {
    return h("span", { class: "t" }, state.fresh[i.id] && !i.local ? h("span", { class: "new", title: "New" }) : null,
             i.private ? icon("lock", 14) : null, str(i.title));
  }
  function itemRow(i, o) {
    o = o || {};
    const openIt = () => { state.sheet = { kind: "item", id: i.id }; render(); };
    const lead = o.wait
      ? h("div", { class: "count" + ((i.age || 0) >= 14 ? " w14" : (i.age || 0) >= 7 ? " w7" : "") }, h("b", null, str(i.age || 0)), h("small", null, (i.age || 0) === 1 ? "day" : "days"))
      : h("button", { class: "tick", type: "button", "aria-label": (pending[i.id] ? "Undo done: " : "Done: ") + str(i.title), onclick: () => tick(i) },
          h("span", { class: "ring" }, icon("check", 16)));
    return h("div", { class: "row" + (pending[i.id] ? " ticking" : "") + (o.one ? " one" : "") + (i.private ? " private" : " a-" + str(i.area).replace(/[^a-z_]/g, "")), "data-id": str(i.id) }, lead,
             h("button", { class: "body", type: "button", onclick: openIt }, titleNode(i), metaLine(i, o)),
             i.pinned ? h("span", { class: "pin", title: "Pinned" }, icon("pin", 16)) : null);
  }
  function apptRow(a, M) {
    const inner = [h("div", { class: "time" }, h("b", null, a.when ? D.time(a.when) : "All day")), h("span", { class: "bar a-" + str(a.area) }),
                   h("span", { class: "body" }, h("span", { class: "t one" }, str(a.title)), a.prep ? h("span", { class: "m" }, h("span", { class: "pill" }, "Prep")) : null)];
    const plainRow = a.title === "Work appointment";
    return h(plainRow ? "div" : "button", { class: "row appt", "data-id": str(a.id), type: plainRow ? null : "button",
                                           onclick: plainRow ? null : () => { state.sheet = { kind: "appt", id: a.id }; render(); } }, inner);
  }
  function planRow(b) {
    const on = b.status === "accepted", placed = b.status === "on_calendar";
    return h("div", { class: "row plan", "data-id": str(b.id) },
      h("div", { class: "time" }, h("b", null, D.time(b.start).replace(/ [AP]M/, "") + "–" + D.time(b.end))),
      h("span", { class: "body" }, h("span", { class: "t" }, str(b.title)),
        h("span", { class: "m" }, placed ? "On your calendar" : on ? (c.doc && c.doc.hub ? "On your calendar in a few minutes" : "On your calendar after the next run") : "Suggested")),
      placed ? null : h("button", { class: "pillbtn trail" + (on ? " on" : ""), type: "button", "aria-pressed": on ? "true" : "false",
                                    onclick: () => (on ? undo(b.id) : act(b, "accept")) }, h("span", null, on ? icon("check", 14) : null, on ? "Added" : "Add")));
  }
  const group = (rows, cls) => (rows.length ? h("div", { class: "group " + (cls || "") }, rows) : null);
  const sec = (text, cls, trailing) => h("h2", { class: "sec " + (cls || "") }, h("span", null, text), trailing || null);
  function disclosure(key, label, body) {
    const open = !!c.open[key];
    return [h("button", { class: "disc", type: "button", "aria-expanded": open ? "true" : "false",
                          onclick: () => { c.open[key] = !open; save(); render(); } }, icon("chevron", 16), label),
            open ? body() : null];
  }

  // ---------- the five views ----------
  function viewToday(M) {
    const out = [];
    const run = lastRun(c.doc);
    if (state.badToken) out.push(h("div", { class: "banner bad", role: "alert" }, "Key refused · nothing loads. Your taps are kept.", h("div", null, btn("Enter a new key", "", removeKey))));
    else if (stale(run)) {
      out.push(h("div", { class: "banner", role: "alert" }, "This list is out of date. The last run was " + new Date(run.ms).toLocaleDateString("en-CA", { weekday: "long" }) + " at " + clock(run.ms) + ".",
                 h("div", null, btn("Try again", "", refresh))));
    } else if (state.error && !state.offline) out.push(h("div", { class: "banner" }, c.doc ? "Refresh failed · showing the last list." : state.error));
    if (M.health.problem) out.push(h("div", { class: "banner" }, "The last run reported: " + str(M.health.problem) + ". Something may be missing."));

    if (M.doc.note) {
      const open = !!state.noteOpen, long = str(M.doc.note).length > 220;
      out.push(h("div", { class: "note" + (long && !open ? " clamp" : "") }, h("p", null, str(M.doc.note)),
                 long ? h("button", { class: "linkish", type: "button", onclick: () => { state.noteOpen = !open; render(); } }, open ? "Less" : "More") : null));
    }
    const cards = [];
    if (M.interview.length && c.later !== M.today) cards.push(["Getting started", "Answer these. The list gets sharper.", null,
      [btn("Start", "primary", () => { state.sheet = { kind: "q", set: "interview", idx: 0 }; render(); }), btn("Later", "", () => { c.later = M.today; save(); render(); })]]);
    if (M.review || M.questions.length) {
      const s = (M.review && M.review.stats) || {}, total = (s.done || 0) + (s.dismissed || 0) + (s.wrong || 0) + (s.tomorrow || 0);
      const body = (M.review && M.review.text) || (total ? (s.done || 0) + " of " + total + " handled this week" : "Your week in review.");
      if (M.questions.length || (M.review && c.open["rv:" + M.review.week_ending] !== true)) {
        cards.push(["Sunday review", body + (M.questions.length ? " " + M.questions.length + (M.questions.length === 1 ? " quick question." : " quick questions.") : ""),
          total ? (s.done || 0) / total : null,
          [M.questions.length ? btn("Start", "primary", () => { state.sheet = { kind: "q", set: "questions", idx: 0 }; render(); })
                              : btn("Got it", "", () => { c.open["rv:" + M.review.week_ending] = true; save(); render(); })]]);
      }
    }
    M.proposals.forEach((p) => cards.push(["Suggested rule", "“" + str(p.text) + "”", null,
      [btn("Approve", "primary", () => act(p, "approve")), btn("No thanks", "", () => act(p, "reject"))], p.id]));
    const cardNode = () => {
      if (!cards.length) return null;
      const k = cards[0];
      return h("div", { class: "card", "data-id": k[4] || null }, h("div", { class: "over" }, h("span", null, k[0]), cards.length > 1 ? h("span", null, "1 of " + cards.length) : null),
                 h("p", null, k[1]), k[2] !== null && k[2] !== undefined ? h("div", { class: "meter" }, meter(k[2])) : null, h("div", { class: "actions" }, k[3]));
    };
    if (!c.doc) { out.push(h("div", { class: "empty" }, state.error && !state.loading ? state.error : "No list yet · after the next run.")); return out; }
    const todays = M.appts.filter((a) => a.date === M.today);
    const plan = M.plan.filter((b) => b.date >= M.today);
    if (!M.needs.length && !M.ready.length && !todays.length && !plan.length && !M.yours.length) {
      out.push(h("div", { class: "allclear" }, icon("done", 40), h("h2", null, "All clear."), h("p", null, "Clear.")));
    } else {
      if (M.ready.length) out.push(sec("Ready for you"), group(M.ready.map((i) => itemRow(i)), "ready"));
      out.push(sec("Needs you"));
      out.push(M.needs.length ? group(M.needs.map((i) => itemRow(i))) : h("div", { class: "empty" }, "Clear."));
    }
    out.push(cardNode());
    if (todays.length) out.push(sec("Today's appointments"), group(todays.map((a) => apptRow(a, M))));
    if (plan.length) {
      const open = plan.filter((b) => b.status === "proposed");
      const label = plan[0].date === M.today ? "Suggested plan" : "Suggested plan · " + D.short(D.parseIso(plan[0].date));
      out.push(sec(label, "", open.length > 1 ? h("button", { class: "linkish", type: "button", onclick: () => open.forEach((b) => act(b, "accept")) }, "Add all") : null),
               group(plan.map(planRow)));
    }
    if (M.yours.length) out.push(sec("Added by you"), group(M.yours.map((i) => itemRow(i))));
    if (M.later.length) out.push(h("div", { class: "sec" }), disclosure("later", "Later (" + M.later.length + ")", () => group(M.later.map((i) => itemRow(i)))));
    return out;
  }
  function meter(share) {
    const i = h("i");
    i.style.setProperty("width", Math.round(Math.max(0, Math.min(1, share)) * 100) + "%");
    return i;
  }
  function viewWeek(M) {
    const out = [], start = D.startOf(M.now), days = [];
    const dated = M.all.filter((i) => i.bucket !== "snoozed" && i.due);
    const late = dated.filter((i) => i.due < M.today);
    for (let n = 0; n < 14; n++) {
      const d = D.addDays(start, n), key = D.iso(d);
      days.push({ d: d, key: key, appts: M.appts.filter((a) => a.date === key), due: dated.filter((i) => i.due.slice(0, 10) === key),
                  back: M.snoozed.filter((i) => i.show_on === key) });
    }
    out.push(h("div", { class: "strip", role: "group", "aria-label": "Next 14 days" }, days.map((x, n) => {
      const count = x.due.length + x.back.length, isLate = n === 0 && late.length > 0;
      const cls = isLate || count ? "l" + Math.min(3, Math.max(1, count)) + (isLate ? " late" : "") : x.appts.length ? "only" : "";
      return h("button", { class: "cell" + (n === 0 ? " now" : ""), type: "button", "aria-label": D.full(x.d) + ": " + (count + (isLate ? late.length : 0)) + " due, " + x.appts.length + " appointments",
                           onclick: () => { const el = document.getElementById("day-" + x.key); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); } },
               h("span", { class: "wd" }, D.short(x.d).slice(0, 1)), h("span", { class: "dn" }, str(x.d.getDate())), h("span", { class: "load " + cls }, h("i")));
    })));
    if (late.length) out.push(sec("Overdue (" + late.length + ")", "late"), group(late.map((i) => itemRow(i, { one: true })), "laterule"));
    let quiet = [];
    const flush = () => {
      if (!quiet.length) return;
      const a = quiet[0].d, b = quiet[quiet.length - 1].d;
      out.push(h("div", { class: "quiet" }, (quiet.length === 1 ? D.full(a) : D.short(a) + " " + a.getDate() + " – " + D.full(b)) + " · nothing due"));
      quiet = [];
    };
    days.forEach((x, n) => {
      if (!x.appts.length && !x.due.length && !x.back.length && n > 0) { quiet.push(x); return; }
      flush();
      out.push(h("div", { class: "dayhead" + (n === 0 ? " now" : ""), id: "day-" + x.key }, (n === 0 ? "Today · " : n === 1 ? "Tomorrow · " : "") + D.full(x.d)));
      const rows = x.appts.map((a) => apptRow(a, M)).concat(x.due.map((i) => itemRow(i, { one: true, noDue: true })),
                                                             x.back.map((i) => itemRow(i, { one: true, noDue: true, lead: "Back on your list" })));
      out.push(rows.length ? group(rows) : h("div", { class: "quiet" }, "Nothing due today."));
    });
    flush();
    const horizon = D.iso(D.addDays(start, 13));
    const after = dated.filter((i) => i.due.slice(0, 10) > horizon).sort((a, b) => (a.due < b.due ? -1 : 1));
    if (after.length) out.push(h("div", { class: "sec" }), disclosure("after", "After " + D.dayMonth(D.addDays(start, 13)) + " (" + after.length + ")", () => group(after.map((i) => itemRow(i, { one: true })))));
    if (!late.length && !after.length && days.every((x) => !x.appts.length && !x.due.length && !x.back.length)) out.push(h("div", { class: "empty" }, "Nothing in the next 14 days."));
    return out;
  }
  // Areas are the folders (Real estate, Home…); a named project is a subfolder of its area.
  function projects(M) {
    const map = {};
    M.all.forEach((i) => {
      const name = i.private ? "Other" : AREA[i.area] || "Other";
      const g = map[name] || (map[name] = { name: name, area: i.private ? "" : i.area, items: [], late: 0, next: null, subs: {} });
      g.items.push(i);
      const sub = i.private ? "" : str(i.project);
      (g.subs[sub] || (g.subs[sub] = [])).push(i);
      if (i.due && i.bucket !== "snoozed") {
        if (i.due < M.today) g.late++;
        if (!g.next || i.due < g.next) g.next = i.due;
      }
    });
    return Object.keys(map).map((k) => map[k]).sort((a, b) =>
      (b.late > 0) - (a.late > 0) || (a.next || "9").localeCompare(b.next || "9") || b.items.length - a.items.length || a.name.localeCompare(b.name));
  }
  function viewProjects(M) {
    const groups = projects(M);
    if (!groups.length) return [h("div", { class: "empty" }, "No projects yet.")];
    const rows = [];
    const order = (i) => (i.due && i.due < M.today ? "0" : i.due ? "1" + i.due : "2");
    groups.forEach((g) => {
      const key = "p:" + g.name, open = !!c.open[key];
      const due = g.next ? D.dueLabel(g.next, M.now) : null;
      const names = Object.keys(g.subs).filter((n) => n).sort();
      rows.push(h("button", { class: "row proj", type: "button", "aria-expanded": open ? "true" : "false", "data-project": g.name,
                              onclick: () => { c.open[key] = !open; save(); render(); } },
        h("span", { class: "lead" }, h("span", { class: "dot a-" + str(g.area) })),
        h("span", { class: "body" }, h("span", { class: "t" }, g.name),
          h("span", { class: "m" }, h("span", null, g.items.length + " open"),
            names.length ? [h("span", { class: "sep" }), h("span", null, names.join(", "))] : null, h("span", { class: "sep" }),
            due ? h("span", { class: "due " + due.tone }, "next " + due.text) : h("span", null, "nothing dated"))),
        icon("chevron", 16)));
      if (open) {
        names.concat(g.subs[""] ? [""] : []).forEach((n) => {
          if (names.length) rows.push(h("div", { class: "nested subhead", "data-sub": n || "other" }, (n || "Other") + " · " + g.subs[n].length));
          g.subs[n].slice().sort((a, b) => order(a).localeCompare(order(b))).forEach((i) =>
            rows.push(h("div", { class: "nested" + (names.length ? " in" : "") }, itemRow(i, { noProject: true, lead: i.bucket === "waiting" ? "Waiting " + (i.age || 0) + (i.age === 1 ? " day" : " days") : "" }))));
        });
      }
    });
    return [group(rows)];
  }
  function viewWaiting(M) {
    if (!M.waiting.length) return [h("div", { class: "empty" }, "Nobody owes you anything.")];
    return [group(M.waiting.map((i) => itemRow(i, { wait: true, noDue: !i.due, lead: i.private ? "" : str(i.who) })))];
  }
  function viewDone(M) {
    const out = [], start = D.startOf(M.now);
    const localDone = Object.keys(c.marks).filter((id) => c.marks[id].hide === "done" && !M.done.some((d) => d.id === id))
      .map((id) => ({ id: id, title: c.marks[id].title, date: D.iso(new Date(c.marks[id].at)), how: "done", local: true }));
    const done = localDone.concat(M.done.filter((d) => d.how === "done" && !(c.marks[d.id] && !c.marks[d.id].hide && c.marks[d.id].at)));
    const bars = [];
    let max = 1;
    for (let n = 6; n >= 0; n--) {
      const d = D.addDays(start, -n), k = D.iso(d), count = done.filter((x) => x.date === k).length;
      max = Math.max(max, count);
      bars.push({ d: d, count: count, now: n === 0 });
    }
    out.push(h("div", { class: "progress" }, h("div", null, h("div", { class: "big" }, str(done.length)), h("div", { class: "cap" }, "done this week")),
      h("div", { class: "bars", "aria-hidden": "true" }, bars.map((b) => {
        const i = h("i");
        i.style.setProperty("--h", Math.max(3, Math.round((b.count / max) * 40)) + "px");
        return h("div", { class: "barcol" + (b.now ? " now" : "") }, i, h("span", null, D.short(b.d).slice(0, 1)));
      }))));
    if (!done.length) out.push(h("div", { class: "empty" }, "Nothing ticked off yet this week."));
    let last = "";
    const rows = [];
    done.forEach((x) => {
      if (x.date !== last) {
        last = x.date;
        const n = D.daysBetween(D.parseIso(x.date) || M.now, M.now);
        rows.push(h("div", { class: "dayhead" }, n === 0 ? "Today" : n === 1 ? "Yesterday" : D.full(D.parseIso(x.date) || M.now)));
      }
      rows.push(h("div", { class: "row finished", "data-id": str(x.id) }, h("span", { class: "lead" }, icon("done", 20)),
                  h("span", { class: "body" }, h("span", { class: "t" }, str(x.title))),
                  x.local ? h("button", { class: "undo trail", type: "button", onclick: () => undo(x.id) }, "Undo") : null));
    });
    out.push(rows);
    const other = Object.keys(c.marks).filter((id) => (c.marks[id].hide === "dismiss" || c.marks[id].hide === "wrong" || c.marks[id].when) && c.marks[id].title);
    if (other.length) {
      out.push(h("div", { class: "sec" }), disclosure("other", "Other changes (" + other.length + ")", () => group(other.map((id) => {
        const m = c.marks[id];
        return h("div", { class: "row finished", "data-id": id }, h("span", { class: "lead" }),
                 h("span", { class: "body" }, h("span", { class: "t" }, str(m.title)),
                   h("span", { class: "m" }, m.hide === "dismiss" ? "Won't show again" : m.hide === "wrong" ? "Marked as wrong" : "Moved to " + D.full(D.parseIso(m.when) || M.now))),
                 h("button", { class: "undo trail", type: "button", onclick: () => undo(id) }, "Undo"));
      }))));
    }
    return out;
  }

  // ---------- sheets ----------
  function closeSheet() { state.sheet = null; render(); }
  function copyBtn(text, label) {
    return h("button", { class: "copy", type: "button", "aria-label": "Copy " + label, onclick: (e) => {
      const done = () => { e.currentTarget && (e.currentTarget.textContent = "Copied"); showToast("Copied", null); };
      try { navigator.clipboard.writeText(str(text)).then(done, () => showToast("Could not copy", null)); } catch (err) { showToast("Could not copy", null); }
    } }, "Copy");
  }
  // What a first shot left: what was done, what is left for him, the draft to read, the payment sheet.
  function shotBlocks(i, x, s) {
    const out = [], shot = (i.shot && i.shot.state) || "";
    const full = x.shot || {};
    if (shot === "desk") out.push(h("div", { class: "inset shot" }, h("h4", null, "Working on it"), h("p", null, "Your PC is fetching the document · result in minutes while it is on.")));
    if (shot === "asked") out.push(h("div", { class: "inset shot" }, h("h4", null, "Working on it"), h("p", null, "First shot under way · result in minutes.")));
    if (shot === "ready" || shot === "failed") {
      out.push(h("div", { class: "inset shot " + shot }, h("h4", null, shot === "ready" ? "Ready for you" : "Could not finish"),
        arr(full.did).length ? h("ul", { class: "did" }, arr(full.did).map((t) => h("li", null, icon("check", 14), h("span", null, str(t))))) : null,
        arr(full.left).length ? [h("h5", null, "Left for you"), h("ul", { class: "left" }, arr(full.left).map((t) => h("li", null, h("span", null, str(t)))))] : null));
    }
    const d = x.draft;
    if (d) {
      out.push(h("div", { class: "inset draft" }, h("h4", null, i.bucket === "waiting" ? "Nudge ready in Gmail" : "Draft ready in Gmail"),
        h("p", null, (d.to ? "To " + str(d.to) + " · " : "") + str(d.subject)),
        arr(d.files).length ? h("p", { class: "files" }, arr(d.files).map((f) => h("span", { class: "file" }, icon("clip", 14), str(f)))) : null,
        d.body ? h("div", { class: "draftbody" + (s.draftOpen || str(d.body).length < 500 ? "" : " clamp") }, str(d.body)) : null,
        d.body && str(d.body).length >= 500 ? h("button", { class: "linkish", type: "button", onclick: () => { s.draftOpen = !s.draftOpen; render(); } }, s.draftOpen ? "Less" : "Read it all") : null,
        h("div", { class: "btnrow" }, h("a", { class: "btn primary", href: "https://mail.google.com/mail/u/0/#drafts", target: "_blank", rel: "noopener noreferrer" }, "Open Gmail"),
          d.body ? copyBtn(d.body, "the draft") : null)));
    }
    const p = x.sheet;
    if (p) {
      const rows = [];
      const row = (k, v, copy) => { if (v) rows.push(h("dt", null, k), h("dd", null, h("span", null, str(v)), copy ? copyBtn(copy === true ? v : copy, k.toLowerCase()) : null)); };
      row("Pay", p.to, true);
      row("Amount", p.amount, str(p.amount).replace(/[^0-9.,]/g, ""));
      row("How", p.how);
      row("Message", p.ref, true);
      row("By", p.due);
      row("Bill", p.bill);
      out.push(h("div", { class: "inset pay" }, h("h4", null, "Payment sheet"), h("dl", { class: "facts sheetfacts" }, rows),
        arr(p.steps).length ? h("ol", { class: "steps" }, arr(p.steps).map((t) => h("li", null, str(t)))) : null,
        h("p", { class: "setnote" }, "Prepared up to the login. You pay.")));
    }
    return out;
  }
  function sheetItem(M, s) {
    const i = find(M, s.id);
    if (!i) return null;
    const body = [];
    body.push(h("div", { class: "over" }, i.private ? "Private" : [h("span", { class: "dot a-" + str(i.area) }), i.project || AREA[i.area] || ""]));
    body.push(h("h3", { tabindex: "-1" }, str(i.private ? "Private item" : i.what || i.title)));
    const due = D.dueLabel(i.due, M.now);
    if (i.private) {
      const z = i.sealed && typeof i.sealed === "object" ? i.sealed : null;
      if (z && z.title) body.push(h("p", { class: "why" }, h("b", null, str(z.title))));
      body.push(h("p", { class: "why" }, z && z.why ? str(z.why) : z ? "" : "Details are kept off this screen."));
      const pf = [];
      const pfact = (k, v) => { if (v) pf.push(h("dt", null, k), h("dd", null, str(v))); };
      pfact("Due", due ? D.full(D.parseIso(i.due)) + " · " + due.text.toLowerCase() : z ? z.due_text : "");
      if (z) { pfact("From", z.who); pfact("Amount", z.amount); pfact("Source", z.source); }
      if (pf.length) body.push(h("dl", { class: "facts" }, pf));
      shotBlocks(i, z || {}, s).forEach((n) => body.push(n));
    } else {
      if (i.why) body.push(h("p", { class: "why" }, str(i.why)));
      const facts = [];
      const fact = (k, v) => { if (v) facts.push(h("dt", null, k), h("dd", null, v)); };
      fact("Due", due ? D.full(D.parseIso(i.due)) + " · " + due.text.toLowerCase() + (i.due_text && !i.typed ? " (as written: " + i.due_text + ")" : "") : "");
      if (i.bucket === "snoozed" && i.show_on) fact("Back on", D.full(D.parseIso(i.show_on) || M.now));
      fact("Amount", i.amount ? str(i.amount) : "");
      fact(i.bucket === "waiting" ? "From" : "People", i.who && i.who !== "Luca" ? str(i.who) : "");
      if (i.bucket === "waiting") fact("Waiting", (i.age || 0) + (i.age === 1 ? " day" : " days"));
      fact("Project", i.project ? str(i.project) : "");
      fact("Source", i.local ? "Added by you, just now" : str(i.source));
      if (i.on_calendar) fact("Calendar", "A reminder is on your calendar");
      if (facts.length) body.push(h("dl", { class: "facts" }, facts));
      shotBlocks(i, i, s).forEach((n) => body.push(n));
      if (i.options) {
        body.push(h("div", { class: "inset" }, h("h4", null, "Your call"), arr(i.options).map((o) =>
          h("button", { class: "opt" + (i.answer === o.key ? " on" : ""), type: "button", "aria-pressed": i.answer === o.key ? "true" : "false",
                        onclick: () => act(i, "answer", o.key, "Noted: " + str(o.label)) }, h("b", null, str(o.label)), o.effect ? h("span", null, str(o.effect)) : null)),
          i.answer ? h("p", { class: "setnote" }, (c.doc && c.doc.hub ? "Noted · done in minutes." : "Noted · done at the next run.")) : null));
      }
    }
    let foot;
    if (s.mode === "date") {
      const sat = ((6 - M.now.getDay() + 7) % 7) || 7, mon = ((8 - M.now.getDay()) % 7) || 7;
      const pick = h("input", { type: "date", min: D.iso(D.addDays(M.now, 1)), "aria-label": "Other date",
                                onchange: (e) => { if (D.parseIso(e.target.value)) act(i, "date", e.target.value); } });
      foot = [h("div", { class: "chips" },
                h("button", { class: "chip", type: "button", onclick: () => act(i, "date", D.iso(D.addDays(M.now, sat))) }, "Sat"),
                h("button", { class: "chip", type: "button", onclick: () => act(i, "date", D.iso(D.addDays(M.now, mon))) }, "Mon"),
                h("button", { class: "chip", type: "button", onclick: () => act(i, "date", D.iso(D.addDays(M.now, 7))) }, "In a week"),
                h("label", { class: "chip rel" }, icon("calendar", 14), "Other date", pick)),
              btn("Cancel", "text", () => { s.mode = null; render(); })];
    } else if (s.mode === "wrong") {
      foot = [btn("Not mine", "block", () => act(i, "wrong", "not mine")), btn("Wrong date or amount", "block", () => act(i, "wrong", "wrong details")),
              btn("Already done", "block", () => act(i, "done")), btn("Cancel", "text", () => { s.mode = null; render(); })];
    } else {
      foot = [btn(i.bucket === "waiting" ? "Received" : "Done", "primary block tall", () => act(i, "done", null, i.bucket === "waiting" ? SAID.received : null)),
              h("div", { class: "btnrow" }, btn("Tomorrow", "", () => act(i, "tomorrow")), btn("Pick a date", "", () => { s.mode = "date"; render(); }),
                btn(i.pinned ? "Unpin" : "Pin", "", () => act(i, i.pinned ? "unpin" : "pin"))),
              i.shot && (i.shot.state === "asked" || i.shot.state === "desk") ? null : s.mode === "shot"
                ? h("div", { class: "shotask" }, h("input", { type: "text", maxlength: "200", placeholder: "Anything to add? (optional)", "aria-label": "Anything to add",
                                                              oninput: (e) => { s.word = e.target.value; },
                                                              onkeydown: (e) => { if (e.key === "Enter") act(i, "shot", str(s.word).trim() || null); } }),
                    btn("Go", "primary", () => { const w = str(s.word).trim(); s.mode = null; act(i, "shot", w || null); }))
                : btn(i.shot ? "Take another shot" : "Take a shot", "block shotbtn", () => { s.mode = "shot"; s.word = ""; render(); }),
              h("div", { class: "btnrow split" }, btn("Not relevant", "text", () => act(i, "dismiss")), btn("Wrong", "text", () => { s.mode = "wrong"; render(); }))];
    }
    return { label: str(i.title), body: body, foot: foot };
  }
  function sheetAppt(M, s) {
    const a = M.appts.find((x) => x.id === s.id);
    if (!a) return null;
    const body = [h("div", { class: "over" }, h("span", { class: "dot a-" + str(a.area) }), AREA[a.area] || "Appointment"),
                  h("h3", { tabindex: "-1" }, str(a.title)),
                  h("dl", { class: "facts" }, h("dt", null, "When"), h("dd", null, D.full(D.parseIso(a.date)) + (a.when ? " · " + D.time(a.when) : " · all day")),
                    a.prep && a.prep.with ? [h("dt", null, "With"), h("dd", null, str(a.prep.with))] : null)];
    if (a.prep) {
      const key = a.date + "|" + a.title, ticks = c.prep[key] || {};
      const bring = arr(a.prep.bring), got = bring.filter((b, n) => ticks[n]).length;
      body.push(h("div", { class: "inset" }, h("h4", null, "Before the meeting" + (bring.length ? " · " + got + " of " + bring.length : "")),
        a.prep.note ? h("p", null, str(a.prep.note)) : null,
        bring.map((b, n) => h("button", { class: "checkrow" + (ticks[n] ? " on" : ""), type: "button", "aria-pressed": ticks[n] ? "true" : "false",
                                          onclick: () => { ticks[n] = !ticks[n]; c.prep[key] = ticks; save(); render(); } },
                              h("span", { class: "box" }, icon("check", 14)), h("span", null, str(b))))));
      const related = arr(a.prep.items).map((id) => find(M, id)).filter(Boolean);
      if (related.length) body.push(h("div", { class: "inset" }, h("h4", null, "Open with them"), related.map((i) =>
        h("button", { class: "checkrow", type: "button", onclick: () => { state.sheet = { kind: "item", id: i.id }; render(); } }, icon("chevron", 14), h("span", null, str(i.title))))));
    }
    return { label: str(a.title), body: body, foot: [btn("Hide", "block", () => act(a, "dismiss", null, "Hidden"))] };
  }
  function sheetSettings(M) {
    const look = document.documentElement.getAttribute("data-look") || "daylight";
    const run = lastRun(c.doc), sched = arr(M.health.schedule);
    const hm = ("0" + M.now.getHours()).slice(-2) + ":" + ("0" + M.now.getMinutes()).slice(-2);
    const next = sched.find((t) => t > hm) || sched[0];
    const body = [h("h3", { tabindex: "-1" }, "Settings"),
      h("div", { class: "setrow" }, h("div", null, h("b", null, "Look"), h("small", null, "Light, unless the switch below is on."))),
      h("div", { class: "tiles" }, LOOKS.map((l) => h("button", { class: "tile" + (look === l[0] ? " on" : ""), type: "button", "aria-pressed": look === l[0] ? "true" : "false",
                                                                 onclick: () => setLook(l[0]) }, h("span", { class: "mini " + l[0] }, h("i"), h("i"), h("i")), l[1])))];
    const auto = document.documentElement.getAttribute("data-mode") === "auto";
    body.push(h("div", { class: "setrow" }, h("div", null, h("b", null, "Dark at night"), h("small", null, "Follows your phone.")),
      h("button", { class: "switch", type: "button", role: "switch", "aria-checked": auto ? "true" : "false", "aria-label": "Dark at night", onclick: () => {
        store.set("stardate.mode", auto ? "light" : "auto");
        document.documentElement.setAttribute("data-mode", auto ? "light" : "auto");
        paintChrome(); render();
      } })));
    if (canPush()) {
      body.push(h("div", { class: "setrow" }, h("div", null, h("b", null, "Notifications"), h("small", null, state.pushNote || (c.push ? "On." : "A line when something needs you."))),
                  h("button", { class: "switch", type: "button", role: "switch", "aria-checked": c.push ? "true" : "false", "aria-label": "Notifications", onclick: togglePush })));
    }
    body.push(h("div", { class: "setrow" }, h("div", null, h("b", null, "Status"),
      h("small", null, run ? "Last run " + run.text + (c.doc && c.doc.hub ? " · live: taps in minutes, new mail within half an hour" : next ? " · next about " + D.time(next) : "") : "No list yet"),
      h("small", null, state.lastRefresh ? "List loaded " + clock(state.lastRefresh) : ""),
      c.queue.length ? h("small", null, c.queue.length + " waiting to send") : null)));
    body.push(h("div", { class: "setrow" }, s_confirm(), null));
    return { label: "Settings", body: body, foot: [btn("Close", "block", closeSheet)] };
  }
  function s_confirm() {
    const s = state.sheet;
    if (s.confirm) {
      return h("div", null, h("small", null, "The app will ask for it again."),
               h("div", { class: "btnrow" }, btn("Remove", "danger", removeKey), btn("Keep", "", () => { s.confirm = false; render(); })));
    }
    return btn("Remove the key from this phone", "danger text", () => { s.confirm = true; render(); });
  }
  function sheetQuestions(M, s) {
    const list = M[s.set] || [];
    const q = list[s.idx];
    if (!q) {
      return { label: "Questions", body: [h("h3", { tabindex: "-1" }, "Done.")], foot: [btn("Close", "primary block", closeSheet)] };
    }
    const input = h("input", { class: "field", type: "text", maxlength: "120", placeholder: "Or type your answer", "aria-label": "Your answer", enterkeyhint: "done" });
    const answer = (v) => { const t = str(v).trim(); if (t) act(q, "answer", t, "Noted"); };
    return { label: "Questions", key: q.id,
      body: [h("div", { class: "over" }, s.set === "interview" ? "Getting started" : "Sunday review"), h("p", { class: "qtext", tabindex: "-1" }, str(q.text)),
             arr(q.choices).map((ch) => h("button", { class: "opt", type: "button", onclick: () => answer(ch) }, h("b", null, str(ch)))),
             h("form", { onsubmit: (e) => { e.preventDefault(); answer(input.value); } }, input),
             h("div", { class: "steps", "aria-hidden": "true" }, list.slice(0, 12).map((x, n) => h("i", { class: n === s.idx ? "on" : "" })))],
      foot: [h("div", { class: "btnrow" }, btn("Skip", "text", () => { s.idx++; render(); }), btn("Close", "text", closeSheet))] };
  }
  let sheetKey = null;
  function paintSheet(M) {
    const s = state.sheet;
    const made = !s ? null : s.kind === "item" ? sheetItem(M, s) : s.kind === "appt" ? sheetAppt(M, s) : s.kind === "settings" ? sheetSettings(M) : sheetQuestions(M, s);
    if (!made) { if (s) state.sheet = null; sheetKey = null; shell.sheet.replaceChildren(); return; }
    const key = s.kind + "|" + (s.id || "") + "|" + (made.key || "");
    const content = [h("div", { class: "grab" }), h("button", { class: "sheet-x", type: "button", "aria-label": "Close", onclick: closeSheet }, h("span", null, icon("close", 16))),
                     h("div", { class: "sheet-body" }, made.body), h("div", { class: "sheet-foot" }, made.foot)];
    const old = shell.sheet.querySelector(".sheet");
    if (old && sheetKey === key) {
      // Same sheet, new content: keep the scroll position and anything being typed.
      const y = old.querySelector(".sheet-body") ? old.querySelector(".sheet-body").scrollTop : 0;
      const typed = Array.from(old.querySelectorAll("input")).map((n) => ({ value: n.value, focus: n === document.activeElement }));
      old.replaceChildren.apply(old, content);
      old.querySelector(".sheet-body").scrollTop = y;
      Array.from(old.querySelectorAll("input")).forEach((n, k) => {
        if (!typed[k] || n.type === "date") return;
        n.value = typed[k].value;
        if (typed[k].focus) n.focus({ preventScroll: true });
      });
      return;
    }
    sheetKey = key;
    const sheet = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": made.label }, content);
    shell.sheet.replaceChildren(h("div", { class: "scrim", onclick: (e) => { if (e.target === e.currentTarget) closeSheet(); } }, sheet));
    const focus = sheet.querySelector("[tabindex='-1']");
    if (focus) focus.focus({ preventScroll: true });
  }

  // ---------- capture and search (their fields are built once, so typing is never interrupted) ----------
  function openCapture() {
    state.capture = true;
    let dropped = false, found = null;
    const input = h("input", { type: "text", placeholder: "Add a to-do, or ask", "aria-label": "Add a to-do, or ask", maxlength: "300", autocomplete: "off",
                               autocapitalize: "sentences", enterkeyhint: "done" });
    const chips = h("div", { class: "chiprow", "aria-live": "polite" });
    const dupes = h("div", { class: "dupes" });
    const sendBtn = h("button", { class: "send", type: "submit", "aria-label": "Add", disabled: true }, icon("send", 20));
    const paint = () => {
      const text = input.value;
      found = dropped ? null : D.readDate(text, new Date());
      sendBtn.disabled = !text.trim();
      chips.replaceChildren(found
        ? h("button", { class: "chip", type: "button", "aria-label": "Remove the date " + D.full(D.parseIso(found.date)), onclick: () => { dropped = true; paint(); input.focus(); } },
            icon("calendar", 14), D.full(D.parseIso(found.date)), " ×")
        : document.createTextNode(dropped ? "No date" : "Try: call Marc Friday"));
      const q = D.plain(text.trim());
      const M = model();
      const same = q.length >= 3 ? M.all.filter((i) => !i.private && D.plain(str(i.what || i.title)).indexOf(q) >= 0).slice(0, 2) : [];
      dupes.replaceChildren.apply(dupes, same.length ? [h("div", null, "Already on your list")].concat(same.map((i) =>
        h("button", { type: "button", onclick: () => { closeCapture(); state.sheet = { kind: "item", id: i.id }; render(); } }, str(i.title)))) : []);
    };
    const close = () => closeCapture();
    const bar = h("div", { class: "capture" }, h("div", { class: "in" }, dupes, chips,
      h("form", { onsubmit: (e) => {
        e.preventDefault();
        if (addMine(input.value, found ? found.date : null, found ? found.words : "")) { input.value = ""; dropped = false; paint(); input.focus(); }
      } }, input, sendBtn)));
    const scrim = h("div", { class: "scrim", onclick: (e) => { if (e.target === e.currentTarget) close(); } });
    input.addEventListener("input", paint);
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    shell.capture.replaceChildren(scrim, bar);
    paint();
    input.focus();
    render();
  }
  function closeCapture() { state.capture = false; shell.capture.replaceChildren(); render(); }
  function openSearch() {
    state.search = true;
    const input = h("input", { type: "search", placeholder: "Search your list", "aria-label": "Search your list", autocomplete: "off", enterkeyhint: "search" });
    const results = h("div", { class: "results" });
    const close = () => { state.search = false; shell.search.replaceChildren(); render(); };
    const mark = (text, q) => {
      const at = q ? D.plain(text).indexOf(q) : -1;
      return at < 0 || D.plain(text).length !== text.length ? [text] : [text.slice(0, at), h("mark", null, text.slice(at, at + q.length)), text.slice(at + q.length)];
    };
    const paint = () => {
      const q = D.plain(input.value.trim()), M = model();
      if (!q) { results.replaceChildren(h("div", { class: "empty" }, "Type a name, a place or an amount.")); return; }
      const hit = (i) => (i.private ? "private".indexOf(q) === 0 : D.plain([i.title, i.what, i.who, i.project, i.amount, i.why].map(str).join(" ")).indexOf(q) >= 0);
      const row = (i) => h("button", { class: "row", type: "button", "data-id": str(i.id), onclick: () => { close(); state.sheet = { kind: "item", id: i.id }; render(); } },
                           h("span", { class: "body" }, h("span", { class: "t one" }, mark(str(i.title), q)), metaLine(i)));
      const open = M.all.filter((i) => i.bucket !== "waiting" && hit(i)), waiting = M.waiting.filter(hit);
      const done = M.done.filter((d) => D.plain(str(d.title)).indexOf(q) >= 0);
      const out = [];
      if (open.length) out.push(sec("Open"), group(open.map(row)));
      if (waiting.length) out.push(sec("Waiting"), group(waiting.map(row)));
      if (done.length) out.push(sec("Done"), group(done.map((d) => h("div", { class: "row finished" }, h("span", { class: "lead" }, icon("done", 20)),
                                                                     h("span", { class: "body" }, h("span", { class: "t" }, mark(str(d.title), q)))))));
      if (!out.length) out.push(h("div", { class: "empty" }, "Nothing matches “" + input.value.trim() + "”."));
      results.replaceChildren.apply(results, flat(out));
    };
    input.addEventListener("input", paint);
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    shell.search.replaceChildren(h("div", { class: "search", role: "dialog", "aria-label": "Search" },
      h("div", { class: "top" }, h("form", { onsubmit: (e) => { e.preventDefault(); input.blur(); } }, input, btn("Cancel", "text", close))), results));
    paint();
    input.focus();
  }
  function flat(x) {
    const out = [];
    (function push(v) { if (Array.isArray(v)) v.forEach(push); else if (v) out.push(v); })(x);
    return out;
  }

  // ---------- the frame ----------
  const root = document.getElementById("app");
  let shell = null;
  function setupView() {
    const input = h("input", { type: "password", placeholder: "Paste the key here", autocomplete: "off", autocapitalize: "off",
                               spellcheck: "false", "aria-label": "GitHub key" });
    return h("div", { class: "setup" },
      h("h1", null, "Stardate"),
      h("p", null, "Paste your key · stays on this phone."),
      h("form", { onsubmit: (e) => { e.preventDefault(); connect(input.value); } }, input,
        h("button", { class: "btn primary block tall", type: "submit", disabled: state.busy }, state.busy ? "Checking…" : "Connect")),
      state.setupError ? h("p", { class: "err", role: "alert" }, state.setupError) : null);
  }
  function buildShell() {
    shell = { compact: h("div", { class: "compact", "aria-hidden": "true" }), header: h("header", { class: "hdr" }), main: h("main"),
              tabs: h("nav", { class: "tabbar", "aria-label": "Views" }), fab: h("button", { class: "fab", type: "button", "aria-label": "Add a to-do", onclick: openCapture }, icon("plus", 24)),
              sheet: h("div"), capture: h("div"), search: h("div"), toast: h("div") };
    shell.page = h("div", null, shell.compact, shell.header, shell.main, shell.tabs, shell.fab);
    root.replaceChildren(shell.page, shell.sheet, shell.capture, shell.search, shell.toast);
  }
  function goTab(tab) {
    if (tab === state.tab) { window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    state.scroll[state.tab] = window.scrollY;
    state.tab = tab;
    render();
    window.scrollTo(0, state.scroll[tab] || 0);
  }
  function render() {
    if (!state.token) { shell = null; root.replaceChildren(setupView()); return; }
    if (!shell) buildShell();
    const M = model(), tab = state.tab;
    const lateCount = M.all.filter((i) => i.bucket !== "snoozed" && i.due && i.due < M.today).length;
    const titles = {
      today: [M.now.toLocaleDateString("en-CA", { weekday: "long", day: "numeric", month: "long" }),
              !c.doc ? "Stardate" : M.needs.length === 0 ? "Nothing needs you" : (WORDS[M.needs.length] || str(M.needs.length)) + (M.needs.length === 1 ? " thing needs you" : " things need you")],
      week: [D.dayMonth(M.now) + " – " + D.dayMonth(D.addDays(M.now, 13)), "Next 14 days"],
      projects: [(() => { const n = projects(M).length; return n + (n === 1 ? " area" : " areas") + " with something open"; })(), "Projects"],
      waiting: [(() => { const n = new Set(M.waiting.map((i) => i.who || i.id)).size; return n === 0 ? "Nothing outstanding" : n + (n === 1 ? " person owes" : " people owe") + " you something"; })(), "Waiting on others"],
      done: ["Last 7 days", "Done"],
    }[tab];
    const hl = healthLine(M);
    shell.compact.textContent = titles[1];
    shell.header.replaceChildren(
      h("div", { class: "titles" }, h("div", { class: "over" }, titles[0]), h("h1", { class: "title" }, titles[1]),
        h("button", { class: "health " + hl.cls, type: "button", "aria-label": hl.text + ". Tap to refresh.", onclick: () => { if (state.badToken) { state.tab = "today"; window.scrollTo(0, 0); render(); } else refresh(); } }, hl.text, state.badToken ? null : icon("refresh", 14))),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Search", onclick: openSearch }, icon("search", 24)),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Settings", onclick: () => { state.sheet = { kind: "settings" }; render(); } }, icon("more", 24)));
    const view = tab === "today" ? viewToday(M) : tab === "week" ? viewWeek(M) : tab === "projects" ? viewProjects(M) : tab === "waiting" ? viewWaiting(M) : viewDone(M);
    shell.main.setAttribute("data-view", tab);
    shell.main.replaceChildren.apply(shell.main, flat(view));
    shell.tabs.replaceChildren(h("div", { class: "in" }, TABS.map((t) =>
      h("button", { class: "tab" + (t[0] === tab ? " on" : ""), type: "button", "aria-current": t[0] === tab ? "page" : null, "data-tab": t[0], onclick: () => goTab(t[0]) },
        icon(t[0], 24), h("span", null, t[1]),
        t[0] === "today" && M.needs.length && tab !== "today" ? h("span", { class: "badge", "aria-label": M.needs.length + " need you" }, str(M.needs.length)) : null,
        t[0] === "week" && lateCount ? h("span", { class: "alert", "aria-label": "Something is late" }) : null))));
    shell.fab.classList.toggle("up", !!state.toast);
    shell.fab.classList.toggle("hide", state.capture);
    paintSheet(M);
    const busy = !!state.sheet || state.capture || state.search;
    if (busy) shell.page.setAttribute("inert", ""); else shell.page.removeAttribute("inert");
    const t = state.toast;
    if (!t) shell.toast.replaceChildren();
    else if (shell.toast.getAttribute("data-n") !== str(t.n)) {
      shell.toast.setAttribute("data-n", str(t.n));
      shell.toast.replaceChildren(h("div", { class: "toast" + (busy ? " top" : ""), role: "status" }, h("span", null, t.text),
        t.undoId ? h("button", { type: "button", onclick: () => undo(t.undoId) }, "Undo") : null, h("i", { class: "drain" })));
    }
    if (state.newVersion && !busy && !pumping && !Object.keys(pending).length && !state.reloading) { state.reloading = true; location.reload(); }
    tell({ type: "list", count: c.doc && state.token ? M.needs.length : 0 });
    if (navigator.setAppBadge) { try { if (M.needs.length) navigator.setAppBadge(M.needs.length); else navigator.clearAppBadge(); } catch (e) {} }
  }

  // ---------- start ----------
  paintChrome();
  render();
  refresh();
  pump();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { pump(); if (Date.now() - state.lastRefresh > 60000) refresh(); else render(); }
    else { rememberSeen(); state.fresh = {}; }
  });
  window.addEventListener("online", () => { pump(); refresh(); });
  window.addEventListener("scroll", () => { if (shell) shell.compact.classList.toggle("show", window.scrollY > 84); }, { passive: true });
  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) mq.addEventListener("change", paintChrome);
  }
  if (window.visualViewport) {
    const kb = () => {
      const v = window.visualViewport, gap = Math.max(0, window.innerHeight - v.height - v.offsetTop);
      document.documentElement.style.setProperty("--kb", gap + "px");
      if (shell) shell.capture.querySelectorAll(".capture").forEach((el) => el.classList.toggle("kb", gap > 80));
    };
    window.visualViewport.addEventListener("resize", kb);
    window.visualViewport.addEventListener("scroll", kb);
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.sheet) closeSheet(); });
  setInterval(() => { if (document.visibilityState === "visible") { pump(); refresh(); } }, 5 * 60000);
  // Live: while the app is on screen, ask the hub every few seconds whether a new list was saved, and load it if so.
  let liveBusy = false, liveSaved = 0;
  async function live() {
    if (liveBusy || !state.token || !hubOf() || document.visibilityState !== "visible") return;
    liveBusy = true;
    try {
      const l = await (await hubCall("/live")).json();
      if (l && l.ok) {
        state.pushKey = str(l.push_key);
        if (c.push && l.push_on === false && !NATIVE) { c.push = false; state.pushNote = "Notifications stopped · switch on again."; save(); render(); }
        if (!!l.trouble !== !!state.trouble) { state.trouble = !!l.trouble; render(); }
        if (liveSaved && l.saved > liveSaved) refresh();
        liveSaved = l.saved || liveSaved || 1;
      }
    } catch (e) { /* the five-minute check still runs */ }
    liveBusy = false;
  }
  setInterval(live, 10000);
  live();
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener("message", (e) => { if (e.data === "refresh") refresh(); });
  if (!c.seen && c.doc) rememberSeen();
  // What the iPhone app may ask of this page: load the list again, sign in with the key the web app handed over,
  // and note the phone's notification address.
  window.SDNative = {
    refresh() { pump(); if (Date.now() - state.lastRefresh > 5000) refresh(); },
    connect(k) { if (!state.token) connect(k); },
    token() { registerDevice(); },
  };
  tell({ type: "ready" });
  if (c.push && canPush()) {
    navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => { if (!sub) { c.push = false; save(); } }).catch(() => {});
  }
  // A new version of the app installs itself: the page reloads once, when nothing is open, and nothing is lost
  // because everything he did is already saved on the phone.
  if ("serviceWorker" in navigator) {
    const had = !!navigator.serviceWorker.controller;
    let reg = null;
    navigator.serviceWorker.register("sw.js").then((r) => { reg = r; }).catch(() => {});
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) { state.newVersion = true; render(); } });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && reg) reg.update().catch(() => {}); });
    setInterval(() => { if (reg && document.visibilityState === "visible") reg.update().catch(() => {}); }, 30 * 60000);
  }
})();
