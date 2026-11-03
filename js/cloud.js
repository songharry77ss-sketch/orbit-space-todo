/* ═══════════════ 클라우드: ORBIT 계정(이메일 · Google · 카카오 · Apple)과 기기 간 동기화 (Supabase) ═══════════════
   기기 저장(localStorage)이 먼저다. 로그인돼 있으면 바뀐 행성 · 할 일만 골라 올리고, 다른 기기에서 바뀐 것만 내려받는다.
   - 무엇이 바뀌었나: 마지막으로 맞춘 내용(지문)과 지금 내용을 비교한다. 어디서 고쳤든(상세 · 밀기 · 구글 캘린더) 놓치지 않는다.
   - 둘 다 고쳤으면 나중에 고친 쪽이 이긴다. 지운 것은 deleted 로 남겨 다른 기기에서도 지운다.
   - 처음 로그인한 기기: 이 기기가 비어 있으면(또는 예시 중이면) 클라우드 것으로 채우고, 둘 다 있으면 합친다(같은 이름 행성은 하나로).
   - 이용 기록은 하루 단위 숫자(앱 열기 · 추가 · 완료 · 집중)만 보낸다. 할 일 내용은 동기화 표에만 있다. */
"use strict";

const Cloud = {
  /* 공개용 주소와 키(브라우저에 그대로 실려도 되는 값). 표마다 행 단위 보안(RLS)으로 자기 것만 읽고 쓴다 */
  URL: "",
  KEY: "",
  META: "orbit.cloud.v1",
  PROVIDERS: [["google", "Google"], ["kakao", "카카오"], ["apple", "Apple"]],
  sb: null, user: null, status: "off", err: "", providers: null, meta: null, chan: null,
  _q: Promise.resolve(), _pushT: 0, _pullT: 0, _retryT: 0, _actT: 0, pulled: false,

  configured() { return !!(this.URL && this.KEY && typeof supabase !== "undefined" && supabase.createClient); },
  init() {
    this.meta = this.loadMeta();
    if (!this.configured()) { this.paint(); return; }
    try {
      this.sb = supabase.createClient(this.URL, this.KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce", storageKey: "orbit.auth" } });
    } catch (_) { this.sb = null; this.paint(); return; }
    /* 콜백 안에서 바로 다른 요청을 부르면 잠금이 꼬일 수 있어 한 박자 뒤에 처리한다 */
    this.sb.auth.onAuthStateChange((ev, session) => setTimeout(() => this.onAuth(ev, session), 0));
    Store.on(d => this.onLocal(d));
    addEventListener("online", () => this.kick(0));
    addEventListener("offline", () => { if (this.user) { this.status = "offline"; this.paint(); } });
    document.addEventListener("visibilitychange", () => { if (document.hidden) { this.flushAct(); this.schedulePush(0); } else this.kick(300); });
    setInterval(() => { if (!document.hidden) this.kick(0); }, 120000);
    setInterval(() => this.flushAct(), 180000);
    this.loadProviders();
    this.paint();
  },

  /* ── 로그인 상태 ── */
  onAuth(ev, session) {
    const u = session && session.user;
    if (ev === "PASSWORD_RECOVERY") { AuthUI.recover(); }
    if (!u) {
      if (this.user) { this.user = null; this.unsubscribe(); }
      this.status = "off"; this.paint(); return;
    }
    const first = !this.user || this.user.id !== u.id; this.user = u;
    if (first) return this.start();
    this.paint();
  },
  async start() {
    this.status = "syncing"; this.paint();
    const pending = this.takePending();
    try {
      if (this.meta.uid !== this.user.id) await this.serial(() => this.adopt());
      else { await this.serial(() => this.pullNow()); await this.serial(() => this.pushNow()); }
      this.ok();
    } catch (e) { this.fail(e); }
    this.subscribe();
    this.count("opens");
    if (pending) {
      const via = (this.PROVIDERS.find(p => p[0] === pending) || [, "이메일"])[1];
      App.toast("check", `${via}로 로그인했어요 · 할 일이 클라우드에 저장돼요`);
      if (pending === "google") setTimeout(() => CalNudge.afterGoogle(), 900);
    }
  },
  /* 로그인 버튼을 누르고 돌아왔는지(구글 · 카카오 · 애플은 페이지를 다녀온다) */
  takePending() { let p = null; try { p = sessionStorage.getItem("orbit.authPending"); sessionStorage.removeItem("orbit.authPending"); } catch (_) { /* 없음 */ } return p; },
  setPending(p) { try { sessionStorage.setItem("orbit.authPending", p); } catch (_) { /* 없음 */ } },

  /* ── 기록(어디까지 맞췄나) ── */
  /* synced: 마지막으로 맞춘 내용의 지문 · ts: 그 내용의 수정 시각 · edit: 이 기기에서 고친(아직 못 올린) 시각 */
  blank(uid = null) { return { uid, cursor: null, synced: {}, ts: {}, edit: {}, act: null }; },
  loadMeta() { try { const m = JSON.parse(localStorage.getItem(this.META) || "null"); if (m && typeof m === "object") return Object.assign(this.blank(), m, { edit: m.edit || {} }); } catch (_) { /* 손상 */ } return this.blank(); },
  saveMeta() { try { localStorage.setItem(this.META, JSON.stringify(this.meta)); } catch (_) { /* 가득 참 */ } },
  /* 키 순서와 상관없이 같은 내용이면 같은 지문 */
  sig(o) { const st = v => Array.isArray(v) ? `[${v.map(st).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ":" + st(v[k])).join(",")}}` : JSON.stringify(v === undefined ? null : v); return st(o); },
  entities() {
    const m = new Map();
    for (const p of Store.state.planets) m.set("p:" + p.id, { table: "planets", id: p.id, o: p });
    for (const t of Store.state.tasks) m.set("t:" + t.id, { table: "tasks", id: t.id, o: t });
    return m;
  },
  serial(fn) { const run = this._q.then(fn, fn); this._q = run.catch(() => {}); return run; },
  /* 마지막으로 맞춘 뒤 달라진 항목에 「고친 시각」을 찍는다(처음 달라진 때). 다시 같아지면 지운다 */
  stamp() {
    const now = Date.now(), cur = this.entities(), e = this.meta.edit;
    for (const [k, x] of cur) { if (this.meta.synced[k] !== this.sig(x.o)) { if (!e[k]) e[k] = now; } else delete e[k]; }
    for (const k of Object.keys(this.meta.synced)) if (!cur.has(k) && !e[k]) e[k] = now;
    for (const k of Object.keys(e)) if (!cur.has(k) && this.meta.synced[k] === undefined) delete e[k];
  },

  /* ── 처음 로그인한 기기: 클라우드와 합치기 ── */
  async adopt() {
    const [rp, rt] = await Promise.all([this.rows("planets", null), this.rows("tasks", null)]);
    const live = rows => rows.filter(r => !r.deleted);
    const st = Store.state, cloudHas = live(rp).length > 0 || live(rt).length > 0;
    const empty = !st.tasks.length || !!st.settings.demoMode;
    this.meta = this.blank(this.user.id);
    if (cloudHas && empty) {
      /* 이 기기는 비어 있음 → 클라우드 것으로 */
      st.planets = []; st.tasks = []; st.settings.demoMode = false; st.settings.welcomePending = false;
    } else if (cloudHas) {
      /* 둘 다 있음 → 합친다. 이름이 같은 행성은 클라우드 쪽 하나로 모으고 할 일을 옮긴다 */
      const byName = new Map(live(rp).map(r => [String((r.data && r.data.name) || "").trim(), r.id]));
      const ids = new Set(rp.map(r => r.id));
      st.planets = st.planets.filter(p => {
        if (ids.has(p.id)) return true;
        const to = byName.get(String(p.name || "").trim()); if (!to) return true;
        st.tasks.forEach(t => { if (t.planetId === p.id) t.planetId = to; });
        return false;
      });
    } else if (st.settings.demoMode) {
      /* 새 계정인데 예시를 둘러보던 중 → 예시는 올리지 않고 빈 우주로 시작 */
      const keep = { ...st.settings, demoMode: false, welcomePending: false };
      Store.state = Store.fresh(); Object.assign(Store.state.settings, keep);
      App.toast("orbit", "예시는 비우고 내 우주로 시작해요");
    }
    this.apply(rp, rt, true);
    this.pulled = true; this.saveMeta();
    Store.state = Store.normalize(Store.state);
    Store.emit({ type: "reset", cloud: true });
    if (typeof Welcome !== "undefined") Welcome.renderBanner();
    await this.pushNow();
  },

  /* ── 내려받기 ── */
  async rows(table, since) {
    const out = []; let from = 0;
    for (;;) {
      let q = this.sb.from(table).select("id,data,deleted,updated_at,server_at").eq("user_id", this.user.id).order("server_at", { ascending: true }).range(from, from + 999);
      if (since) q = q.gt("server_at", since);
      const { data, error } = await q; if (error) throw error;
      out.push(...data); if (data.length < 1000) break; from += 1000;
    }
    return out;
  },
  pull() { if (!this.user) return Promise.resolve(); return this.serial(() => this.pullNow()).then(() => this.ok(), e => this.fail(e)); },
  async pullNow() {
    if (!this.user) return;
    /* 늦게 끝난 저장을 놓치지 않게 10초 겹쳐서 받는다(같은 것을 또 받아도 지문이 같으면 무시) */
    const since = this.meta.cursor ? new Date(Date.parse(this.meta.cursor) - 10000).toISOString() : null;
    this.stamp();
    const [rp, rt] = await Promise.all([this.rows("planets", since), this.rows("tasks", since)]);
    this.pulled = true;
    if (this.apply(rp, rt, false)) { Store.state = Store.normalize(Store.state); Store.emit({ type: "cloud", cloud: true }); }
    this.saveMeta();
  },
  /* 받은 줄을 기기에 반영. 바뀐 게 있으면 true */
  apply(rp, rt, first) {
    let changed = false;
    for (const [table, rows, pre] of [["planets", rp, "p:"], ["tasks", rt, "t:"]]) {
      const arr = Store.state[table];
      for (const r of rows) {
        if (!this.meta.cursor || r.server_at > this.meta.cursor) this.meta.cursor = r.server_at;
        const k = pre + r.id, i = arr.findIndex(x => x.id === r.id), local = i >= 0 ? arr[i] : null, synced = this.meta.synced[k];
        /* 이 기기에서 고친 뒤 아직 못 올렸다면: 클라우드가 그 사이 안 바뀌었거나(같은 옛 내용) 이 기기 수정이 더 나중이면 이 기기 것을 둔다(곧 올라감).
           한 번도 맞춘 적 없는 같은 id(예: 구글 캘린더가 먼저 만든 할 일)는 클라우드 것이 이긴다 */
        const dirty = local ? synced !== undefined && this.sig(local) !== synced : synced !== undefined;
        if (!first && dirty && (r.updated_at <= (this.meta.ts[k] || 0) || (this.meta.edit[k] || Date.now()) >= r.updated_at)) continue;
        delete this.meta.edit[k];
        if (r.deleted) { if (local) { arr.splice(i, 1); changed = true; } delete this.meta.synced[k]; delete this.meta.ts[k]; continue; }
        const obj = Object.assign({}, r.data, { id: r.id }), s = this.sig(obj);
        if (!local) { arr.push(obj); changed = true; }
        else if (this.sig(local) !== s) { arr[i] = obj; changed = true; }
        this.meta.synced[k] = s; this.meta.ts[k] = r.updated_at;
      }
    }
    return changed;
  },

  /* ── 올리기 ── */
  onLocal(d) {
    if (!this.user || d.cloud) return;
    if (d.type === "task-add") this.count("added"); else if (d.type === "task-complete") this.count("done"); else if (d.type === "task-start") this.count("started");
    this.stamp(); this.saveMeta();
    this.schedulePush(1200);
  },
  schedulePush(ms) { if (!this.user) return; clearTimeout(this._pushT); this._pushT = setTimeout(() => this.serial(() => this.pushNow()).then(() => this.ok(), e => this.fail(e)), ms); },
  async pushNow() {
    if (!this.user || !this.pulled) return;
    if (Store.state.settings.demoMode) return;   /* 예시를 둘러보는 동안에는 올리지 않는다 */
    this.stamp();
    const now = Date.now(), cur = this.entities(), rows = { planets: [], tasks: [] }, done = [], when = k => this.meta.edit[k] || now;
    for (const [k, e] of cur) {
      const s = this.sig(e.o); if (this.meta.synced[k] === s) continue;
      rows[e.table].push({ user_id: this.user.id, id: e.id, data: e.o, deleted: false, updated_at: when(k) }); done.push([k, s, when(k)]);
    }
    for (const k of Object.keys(this.meta.synced)) if (!cur.has(k)) {
      rows[k[0] === "p" ? "planets" : "tasks"].push({ user_id: this.user.id, id: k.slice(2), data: {}, deleted: true, updated_at: when(k) }); done.push([k, null, when(k)]);
    }
    if (!done.length) return;
    this.status = "syncing"; this.paint();
    for (const table of ["planets", "tasks"]) {
      const list = rows[table];
      for (let i = 0; i < list.length; i += 400) {
        const { error } = await this.sb.from(table).upsert(list.slice(i, i + 400), { onConflict: "user_id,id", returning: "minimal" });
        if (error) throw error;
      }
    }
    for (const [k, s, at] of done) { delete this.meta.edit[k]; if (s === null) { delete this.meta.synced[k]; delete this.meta.ts[k]; } else { this.meta.synced[k] = s; this.meta.ts[k] = at; } }
    this.stamp(); this.saveMeta();
  },
  /* 지금 동기화(설정의 버튼 · 온라인 복귀 · 앱으로 돌아옴) */
  kick(ms = 0) { if (!this.user) return; clearTimeout(this._pullT); this._pullT = setTimeout(() => { this.pull().then(() => this.schedulePush(0)); }, ms); },
  ok() { clearTimeout(this._retryT); this.status = this.user ? "ok" : "off"; this.err = ""; this.meta.last = Date.now(); this.saveMeta(); this.paint(); },
  fail(e) {
    const off = !navigator.onLine || /fetch|network|Failed to/i.test(String(e && (e.message || e)));
    this.status = off ? "offline" : "error"; this.err = off ? "" : String((e && e.message) || e || "");
    this.paint(); clearTimeout(this._retryT); this._retryT = setTimeout(() => this.kick(0), off ? 30000 : 60000);
  },

  /* ── 다른 기기에서 바꾸면 바로(실시간) ── */
  subscribe() {
    this.unsubscribe(); if (!this.user) return;
    const f = `user_id=eq.${this.user.id}`, go = () => this.kick(500);
    try {
      this.chan = this.sb.channel("orbit-" + this.user.id)
        .on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter: f }, go)
        .on("postgres_changes", { event: "*", schema: "public", table: "planets", filter: f }, go)
        .subscribe();
    } catch (_) { this.chan = null; }
  },
  unsubscribe() { if (this.chan && this.sb) { try { this.sb.removeChannel(this.chan); } catch (_) { /* 이미 닫힘 */ } } this.chan = null; },

  /* ── 하루 이용 기록 (숫자만) ── */
  count(k) {
    const day = U.today(); let a = this.meta.act;
    if (a && a.day !== day) { this.flushAct(); a = this.meta.act; }
    if (!a || a.day !== day) a = this.meta.act = { day, opens: 0, added: 0, done: 0, started: 0 };
    a[k] = (a[k] || 0) + 1; this.saveMeta();
    clearTimeout(this._actT); this._actT = setTimeout(() => this.flushAct(), 20000);
  },
  platform() {
    if (window.ORBIT_NATIVE === "ios") return "ios";
    const ua = navigator.userAgent, app = matchMedia("(display-mode: standalone)").matches;
    if (/Android/.test(ua)) return document.referrer.startsWith("android-app://") || app ? "android" : "android-web";
    if (/Windows/.test(ua) && app) return "windows";
    return app ? "pwa" : "web";
  },
  async flushAct() {
    const a = this.meta.act; if (!this.user || !a || this._flushing) return;
    if (!(a.opens || a.added || a.done || a.started) && a.day === U.today() && !a.focusDirty) return;
    this._flushing = true;
    const focus = a.day === U.today() ? Math.round(Store.burnedToday()) : 0;
    try {
      const { error } = await this.sb.rpc("orbit_track", { p_day: a.day, p_opens: a.opens || 0, p_added: a.added || 0, p_done: a.done || 0, p_started: a.started || 0, p_focus: focus, p_platform: this.platform() });
      if (!error && this.meta.act === a) { this.meta.act = { day: U.today(), opens: 0, added: 0, done: 0, started: 0 }; this.saveMeta(); }
    } catch (_) { /* 다음에 다시 */ }
    this._flushing = false;
  },

  /* ── 로그인 · 가입 · 로그아웃 ── */
  async loadProviders() {
    try {
      const r = await fetch(`${this.URL}/auth/v1/settings`, { headers: { apikey: this.KEY } });
      const j = await r.json(); this.providers = (j && j.external) || {};
    } catch (_) { this.providers = null; }
    AuthUI.paintSocial();
  },
  /* 이 화면에서 쓸 수 있는 소셜 로그인(콘솔에서 켜진 것만). iOS 앱은 로그인 창을 이어 주는 새 버전부터 */
  socials() {
    const on = this.providers || {}, ios = window.ORBIT_NATIVE === "ios";
    return this.PROVIDERS.filter(([k]) => on[k] && (!ios || this.nativeAuth()));
  },
  nativeAuth() { return window.ORBIT_NATIVE === "ios" && !!window.ReactNativeWebView && Number(window.ORBIT_NATIVE_V) >= 3; },
  home() { return location.origin + location.pathname; },
  async signIn(email, password) { const { error } = await this.sb.auth.signInWithPassword({ email, password }); if (!error) this.setPending("email"); return error; },
  async signUp(email, password) {
    const { data, error } = await this.sb.auth.signUp({ email, password, options: { emailRedirectTo: this.home() } });
    if (error) return { error };
    if (data && data.session) { this.setPending("email"); return { ok: true }; }
    return { confirm: true };   /* 프로젝트에서 메일 확인을 켜 둔 경우 */
  },
  async reset(email) { const { error } = await this.sb.auth.resetPasswordForEmail(email, { redirectTo: this.home() }); return error; },
  async newPassword(password) { const { error } = await this.sb.auth.updateUser({ password }); return error; },
  async oauth(provider) {
    if (window.ORBIT_NATIVE === "ios") {
      if (!this.nativeAuth()) { App.toast("alert", "앱을 최신 버전으로 업데이트하면 이 방법으로 로그인할 수 있어요"); return; }
      const redirect = "orbit://auth-callback";
      const { data, error } = await this.sb.auth.signInWithOAuth({ provider, options: { redirectTo: redirect, skipBrowserRedirect: true } });
      if (error || !data || !data.url) { App.toast("alert", "로그인 창을 열지 못했어요"); return; }
      this.setPending(provider);
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: "oauth", url: data.url, redirect }));
      return;
    }
    this.setPending(provider);
    const opts = { redirectTo: this.home() };
    if (provider === "google") opts.queryParams = { prompt: "select_account" };
    const { error } = await this.sb.auth.signInWithOAuth({ provider, options: opts });
    if (error) { this.takePending(); App.toast("alert", `로그인 창을 열지 못했어요: ${error.message}`); }
  },
  /* iOS 앱이 로그인 창(ASWebAuthenticationSession)에서 받아 온 결과 */
  async onNative(m) {
    if (!m || !this.sb) return;
    if (m.type === "oauth-code" && m.code) { const { error } = await this.sb.auth.exchangeCodeForSession(m.code); if (error) App.toast("alert", "로그인하지 못했어요: " + error.message); }
    else if (m.type === "oauth-cancel") { this.takePending(); }
    else if (m.type === "oauth-error") { this.takePending(); App.toast("alert", "로그인하지 못했어요" + (m.message ? `: ${m.message}` : "")); }
  },
  /* 로그아웃: 클라우드에는 그대로 두고, 이 기기의 할 일은 비운다(공용 기기 보호) */
  async signOut() {
    try { await this.serial(() => this.pushNow()); await this.flushAct(); } catch (_) { /* 오프라인이면 그냥 */ }
    try { await this.sb.auth.signOut({ scope: "local" }); } catch (_) { /* 이미 끊김 */ }
    this.user = null; this.unsubscribe(); this.wipeLocal();
    App.toast("orbit", "로그아웃했어요 · 다시 로그인하면 클라우드에서 불러와요");
  },
  async deleteAccount() {
    const { error } = await this.sb.rpc("orbit_delete_account");
    if (error) { App.toast("alert", "계정을 지우지 못했어요: " + error.message); return false; }
    try { await this.sb.auth.signOut({ scope: "local" }); } catch (_) { /* 이미 없음 */ }
    this.user = null; this.unsubscribe(); this.wipeLocal();
    App.toast("trash", "계정과 클라우드의 할 일을 모두 지웠어요");
    return true;
  },
  wipeLocal() {
    const s = Store.state.settings, keep = {};
    ["theme", "textSize", "sfx", "notify", "coachSeen", "autoRotate", "moonNames", "uniFilter", "upMode", "allGroup", "seen"].forEach(k => { if (s[k] !== undefined) keep[k] = s[k]; });
    if (s.gcal) keep.gcal = Object.assign({}, s.gcal, { on: false });   /* 구글 캘린더 일정은 지우지 않고 연결만 멈춘다 */
    Store.state = Store.fresh(); Object.assign(Store.state.settings, keep, { welcomePending: false });
    this.meta = this.blank(); this.saveMeta();
    this.status = "off"; Store.emit({ type: "reset" }); this.paint();
  },

  /* ── 화면 ── */
  label() {
    if (!this.user) return "로그인";
    return { syncing: "동기화 중…", offline: "오프라인 · 연결되면 올려요", error: "동기화 문제", ok: "동기화됨" }[this.status] || "동기화됨";
  },
  who() { const u = this.user; if (!u) return ""; const m = u.user_metadata || {}; return m.full_name || m.name || m.nickname || u.email || "ORBIT 사용자"; },
  via() { const u = this.user; const p = u && u.app_metadata && u.app_metadata.provider; return { google: "Google", kakao: "카카오", apple: "Apple", email: "이메일" }[p] || "이메일"; },
  initial() { const w = this.who().trim(); return w ? w[0].toUpperCase() : "?"; },
  ago() { const t = this.meta && this.meta.last; if (!t) return ""; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? "방금" : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : U.fmtDate(U.dateStr(new Date(t))); },
  /* 왼쪽 메뉴 · 머리글의 계정 버튼 */
  paint() {
    const on = this.configured(); document.body.classList.toggle("has-cloud", on);
    const html = this.user ? `<span class="av s-${this.status}">${U.esc(this.initial())}</span>` : ico("user", 20);
    const b = $("#acctBtn"); if (b) { b.hidden = !on; b.innerHTML = html; b.setAttribute("aria-label", this.user ? `계정 · ${this.label()}` : "로그인"); b.title = this.user ? `${this.who()} · ${this.label()}` : "로그인하고 클라우드에 저장"; }
    const s = $("#sideAcct");
    if (s) { s.hidden = !on; s.innerHTML = this.user ? `<span class="av s-${this.status}">${U.esc(this.initial())}</span><span class="ac-t"><b>${U.esc(this.who())}</b><small>${this.label()}</small></span>` : `${ico("user", 20)}<span class="ac-t"><b>로그인</b><small>클라우드에 저장 · 기기 간 동기화</small></span>`; }
    if (typeof Modal !== "undefined" && Modal.el && !Modal.el.hidden && Modal.card && Modal.card.querySelector("#acctBox")) Modal.card.querySelector("#acctBox").outerHTML = this.settingsHtml();
    CloudNudge.render();
  },
  /* 설정 맨 위 「계정」 */
  settingsHtml() {
    if (!this.configured()) return `<div id="acctBox"></div>`;
    if (!this.user) return `<div id="acctBox" class="acct-card"><span class="acct-ic">${ico("cloud", 24)}</span><div class="acct-tx"><b>로그인하고 어디서든 이어 쓰기</b><small>할 일이 클라우드에 저장되고 휴대폰 · PC가 자동으로 맞춰져요</small></div><button type="button" class="btn sol sm" data-acct="login">로그인 · 가입</button></div>`;
    return `<div id="acctBox" class="set-group acct-box">
      <div class="set-row"><span class="av lg s-${this.status}">${U.esc(this.initial())}</span><span class="lbl"><b class="acct-name">${U.esc(this.who())}</b><small>${this.via()} 계정${this.user.email && this.who() !== this.user.email ? ` · ${U.esc(this.user.email)}` : ""}</small></span></div>
      <div class="set-row"><span class="lbl">${this.label()}<small>${this.status === "error" ? U.esc(this.err).slice(0, 120) : this.ago() ? `마지막 동기화 ${this.ago()}` : "할 일이 바뀌면 바로 올라가요"}</small></span><button type="button" class="btn sm" data-acct="sync">${ico("repeat", 18)}지금 동기화</button></div>
      <div class="set-row"><span class="lbl"><small>로그아웃하면 이 기기의 할 일은 비워져요. 클라우드에는 그대로 남아요</small></span><button type="button" class="btn sm" data-acct="logout">로그아웃</button></div>
      <button type="button" class="set-row btnrow acct-del" data-acct="delete"><span class="lbl">계정 삭제<small>계정과 클라우드의 할 일 · 기록을 모두 지워요</small></span>${ico("chevRight", 18, "chev")}</button>
    </div>`;
  },
  bindSettings(card) {
    card.addEventListener("click", e => {
      const b = e.target.closest("[data-acct]"); if (!b) return;
      const a = b.dataset.acct;
      if (a === "login") AuthUI.open();
      else if (a === "sync") { this.kick(0); App.toast("repeat", "동기화하고 있어요"); }
      else if (a === "logout") Modal.confirm({ title: "로그아웃할까요?", desc: "이 기기의 할 일은 비워지고, 클라우드에는 그대로 남아요. 다시 로그인하면 불러와요.", ok: "로그아웃", onOk: () => this.signOut() });
      else if (a === "delete") AuthUI.confirmDelete();
    });
  },
};
window.Cloud = Cloud;

/* ═══════════════ 로그인 창 ═══════════════ */
const AuthUI = {
  mode: "in",
  LOGO: {
    google: '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>',
    kakao: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="#000" d="M12 3.6c-5 0-9.1 3.2-9.1 7.1 0 2.5 1.7 4.7 4.2 6l-.9 3.4c-.1.3.3.6.6.4l4-2.6c.4 0 .8.1 1.2.1 5 0 9.1-3.2 9.1-7.2S17 3.6 12 3.6z"/></svg>',
    apple: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.4 12.6c0-2.5 2-3.7 2.1-3.8-1.2-1.7-3-1.9-3.6-2-1.5-.2-3 .9-3.8.9s-2-.9-3.3-.8C6.1 6.9 4.5 7.9 3.6 9.5c-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8s2 .8 3.3.8c1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.8-1-2.8-4.3zM14 5.3c.7-.9 1.2-2 1-3.2-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.2.1 2.3-.6 3.1-1.5z"/></svg>',
  },
  open(mode) {
    if (!Cloud.configured()) { App.toast("alert", "클라우드 연결을 준비하고 있어요"); return; }
    this.mode = mode || this.mode || "in";
    Modal.show(`<button type="button" class="welcome-close ib plain" data-x aria-label="닫기">${ico("x", 20)}</button>
      <span class="welcome-eyebrow">ORBIT 계정</span>
      <h3>로그인하고<br>어디서든 이어 쓰기</h3>
      <p class="desc">할 일이 클라우드에 저장되고, 휴대폰 · PC · 태블릿이 자동으로 맞춰져요.</p>
      <div class="au-social" id="auSocial"></div>
      <div class="au-or" id="auOr"><span>또는 이메일로</span></div>
      <div class="seg au-seg" role="tablist" aria-label="로그인 또는 가입"><button type="button" role="tab" data-m="in">로그인</button><button type="button" role="tab" data-m="up">새로 가입</button></div>
      <form class="au-form" id="auForm" novalidate>
        <input class="field" type="email" id="auEmail" autocomplete="email" inputmode="email" placeholder="이메일" aria-label="이메일" required>
        <input class="field" type="password" id="auPw" placeholder="비밀번호" aria-label="비밀번호" minlength="8" required>
        <p class="au-msg" id="auMsg" role="alert"></p>
        <button type="submit" class="btn sol au-go" id="auGo"></button>
        <button type="button" class="au-link" id="auForgot">비밀번호를 잊었어요</button>
      </form>
      <p class="au-legal">계속하면 <a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a>에 동의하는 것으로 봐요. 로그인하지 않아도 이 기기에서는 그대로 쓸 수 있어요.</p>`, "auth-card");
    const c = Modal.card;
    c.querySelector("[data-x]").addEventListener("click", () => Modal.close());
    c.querySelector(".au-seg").addEventListener("click", e => { const b = e.target.closest("[data-m]"); if (b) { this.mode = b.dataset.m; this.paintMode(); } });
    c.querySelector("#auSocial").addEventListener("click", e => { const b = e.target.closest("[data-p]"); if (b) { b.disabled = true; Cloud.oauth(b.dataset.p).finally(() => { b.disabled = false; }); } });
    c.querySelector("#auForm").addEventListener("submit", e => { e.preventDefault(); this.submit(); });
    c.querySelector("#auForgot").addEventListener("click", () => this.forgot());
    this.paintSocial(); this.paintMode();
    if (!Cloud.providers) Cloud.loadProviders();
  },
  paintSocial() {
    const box = Modal.card && Modal.card.querySelector("#auSocial"); if (!box) return;
    const list = Cloud.socials();
    box.innerHTML = list.map(([k, name]) => `<button type="button" class="au-btn au-${k}" data-p="${k}">${this.LOGO[k]}<span>${k === "kakao" ? "카카오로 시작하기" : `${name}로 계속하기`}</span></button>`).join("");
    box.hidden = !list.length; Modal.card.querySelector("#auOr").hidden = !list.length;
  },
  paintMode() {
    const c = Modal.card; if (!c || !c.querySelector("#auForm")) return; const up = this.mode === "up";
    c.querySelectorAll(".au-seg [data-m]").forEach(b => { const on = b.dataset.m === this.mode; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
    const pw = c.querySelector("#auPw"); pw.autocomplete = up ? "new-password" : "current-password"; pw.placeholder = up ? "비밀번호 (8자 이상)" : "비밀번호";
    c.querySelector("#auGo").textContent = up ? "가입하고 시작하기" : "로그인";
    c.querySelector("#auForgot").hidden = up; this.msg("");
  },
  msg(t, ok) { const m = Modal.card && Modal.card.querySelector("#auMsg"); if (m) { m.textContent = t; m.classList.toggle("ok", !!ok); } },
  ko(e) {
    const s = String((e && (e.message || e.code)) || e || "");
    if (/Invalid login credentials/i.test(s)) return "이메일이나 비밀번호가 맞지 않아요";
    if (/already registered|already been registered|User already/i.test(s)) return "이미 가입된 이메일이에요. 로그인해 주세요";
    if (/Password should be|weak/i.test(s)) return "비밀번호가 너무 쉬워요. 8자 이상으로 숫자 · 문자를 섞어 주세요";
    if (/Email not confirmed/i.test(s)) return "메일함의 확인 링크를 먼저 눌러 주세요";
    if (/rate limit|too many/i.test(s)) return "잠시 뒤에 다시 시도해 주세요";
    if (/invalid.*email|Unable to validate email/i.test(s)) return "이메일 주소를 확인해 주세요";
    if (/fetch|network/i.test(s)) return "인터넷 연결을 확인해 주세요";
    return s || "문제가 생겼어요. 다시 시도해 주세요";
  },
  async submit() {
    const c = Modal.card, email = c.querySelector("#auEmail").value.trim(), pw = c.querySelector("#auPw").value, go = c.querySelector("#auGo");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { this.msg("이메일 주소를 확인해 주세요"); c.querySelector("#auEmail").focus(); return; }
    if (pw.length < 8) { this.msg("비밀번호는 8자 이상이에요"); c.querySelector("#auPw").focus(); return; }
    go.disabled = true; this.msg("");
    try {
      if (this.mode === "up") {
        const r = await Cloud.signUp(email, pw);
        if (r.error) this.msg(this.ko(r.error));
        else if (r.confirm) this.msg("확인 메일을 보냈어요. 메일의 링크를 누른 뒤 로그인해 주세요", true);
        else Modal.close();
      } else {
        const err = await Cloud.signIn(email, pw);
        if (err) this.msg(this.ko(err)); else Modal.close();
      }
    } catch (e) { this.msg(this.ko(e)); }
    go.disabled = false;
  },
  async forgot() {
    const c = Modal.card, email = c.querySelector("#auEmail").value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { this.msg("비밀번호를 다시 정할 이메일을 먼저 적어 주세요"); c.querySelector("#auEmail").focus(); return; }
    const err = await Cloud.reset(email);
    this.msg(err ? this.ko(err) : "비밀번호를 다시 정하는 메일을 보냈어요. 메일의 링크를 눌러 주세요", !err);
  },
  /* 메일의 비밀번호 재설정 링크로 들어왔을 때 */
  recover() {
    Modal.show(`<h3>새 비밀번호</h3><p class="desc">앞으로 쓸 비밀번호를 정해 주세요.</p>
      <input class="field" type="password" id="auNew" autocomplete="new-password" placeholder="새 비밀번호 (8자 이상)" aria-label="새 비밀번호" data-autofocus>
      <p class="au-msg" id="auMsg" role="alert"></p>
      <div class="m-actions"><button type="button" class="btn" data-x>나중에</button><button type="button" class="btn sol" id="auSave">저장</button></div>`);
    const c = Modal.card; c.querySelector("[data-x]").addEventListener("click", () => Modal.close());
    c.querySelector("#auSave").addEventListener("click", async () => {
      const pw = c.querySelector("#auNew").value; if (pw.length < 8) { this.msg("비밀번호는 8자 이상이에요"); return; }
      const err = await Cloud.newPassword(pw); if (err) this.msg(this.ko(err)); else { Modal.close(); App.toast("check", "새 비밀번호로 바꿨어요"); }
    });
  },
  confirmDelete() {
    Modal.show(`<h3>계정을 삭제할까요?</h3><p class="desc">계정과 클라우드에 저장된 행성 · 할 일 · 이용 기록이 모두 지워지고 되돌릴 수 없어요. 이 기기의 할 일도 비워져요.</p>
      <label class="au-check"><input type="checkbox" id="auSure"> 모두 지워지는 것을 이해했어요</label>
      <div class="m-actions"><button type="button" class="btn" data-x>취소</button><button type="button" class="btn danger" id="auDel" disabled>계정 삭제</button></div>`);
    const c = Modal.card, del = c.querySelector("#auDel");
    c.querySelector("[data-x]").addEventListener("click", () => Modal.close());
    c.querySelector("#auSure").addEventListener("change", e => { del.disabled = !e.target.checked; });
    del.addEventListener("click", async () => { del.disabled = true; if (await Cloud.deleteAccount()) Modal.close(); else del.disabled = false; });
  },
};

/* ═══════════════ 로그인 권유: 할 일이 쌓였는데 이 기기에만 있을 때 한 번 ═══════════════ */
const CloudNudge = {
  render() {
    const el = $("#cloudBanner"); if (!el) return;
    const st = Store.state.settings, n = Store.tasks().length;
    const show = Cloud.configured() && !Cloud.user && Cloud.sb && !st.demoMode && n >= 3 && !(st.cloudNudge && Date.now() - st.cloudNudge < 14 * 86400000);
    el.hidden = !show;
  },
  init() {
    const el = $("#cloudBanner"); if (!el) return;
    el.addEventListener("click", e => {
      if (e.target.closest("[data-nudge=go]")) AuthUI.open("up");
      else if (e.target.closest("[data-nudge=x]")) { Store.setSetting("cloudNudge", Date.now()); this.render(); }
    });
  },
};

/* ═══════════════ 구글 캘린더 권유 ═══════════════
   1) 구글로 로그인한 직후: 같은 계정이니 한 번만 더 누르면 연결된다고 알려 준다
   2) 「예정」에 마감 있는 할 일이 쌓였는데 연결 안 됐을 때: 목록 위에 작은 카드 (닫으면 2주 동안 안 보임) */
const CalNudge = {
  can() { return typeof GCal !== "undefined" && GCal.clientId && GCal.clientId() && !GCal.st().on; },
  afterGoogle() {
    if (!this.can() || Store.state.settings.calNudgeGoogle) return;
    Store.setSetting("calNudgeGoogle", Date.now());
    Modal.show(`<span class="welcome-eyebrow">Google 캘린더</span>
      <h3>캘린더에도 띄워 둘까요?</h3>
      <p class="desc">마감이 있는 할 일이 구글 캘린더의 「ORBIT 할 일」 캘린더에 자동으로 들어가요. 휴대폰 캘린더 앱과 위젯에서도 보이고, 캘린더에서 날짜를 옮기면 ORBIT에도 반영돼요.</p>
      <ul class="cn-points"><li>${ico("check", 18)}내 다른 일정은 건드리지 않아요 (ORBIT 전용 캘린더만)</li><li>${ico("check", 18)}언제든 설정에서 연결을 끊을 수 있어요</li></ul>
      <div class="m-actions"><button type="button" class="btn" data-x>나중에</button><button type="button" class="btn sol" id="cnGo">${ico("calendar", 18)}캘린더 연결</button></div>`);
    const c = Modal.card; c.querySelector("[data-x]").addEventListener("click", () => Modal.close());
    c.querySelector("#cnGo").addEventListener("click", () => { Modal.close(); GCal.connect(); });
  },
  /* 예정 목록 맨 위 카드 */
  card() {
    if (!this.can()) return "";
    const st = Store.state.settings; if (st.calNudge && Date.now() - st.calNudge < 14 * 86400000) return "";
    const dated = Store.tasks().filter(t => t.status !== "done" && t.due && t.due >= U.today()).length; if (dated < 2) return "";
    return `<div class="cal-nudge" role="note">${GCal.G}<div class="cn-tx"><b>예정된 할 일 ${dated}개를 구글 캘린더에도</b><small>휴대폰 캘린더 · 위젯 · 알림에서 함께 보여요</small></div><button type="button" class="btn sol sm" data-act="cal-connect">연결</button><button type="button" class="ib sm plain" data-act="cal-nudge-x" aria-label="닫기">${ico("x", 18)}</button></div>`;
  },
};
