/* ORBIT 클라우드 동기화 검사 (서버 없이): 가짜 Supabase 하나를 여러 「기기」가 함께 쓰게 해서
   처음 로그인 · 합치기 · 수정 · 삭제 · 충돌 · 예시 모드 · 로그아웃을 확인한다.
   실행: node tests/cloud-sync.cjs */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = f => fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8");
const source = ["utils.js", "store.js", "cloud.js"].map(read).join("\n");
let passed = 0;
async function test(name, run) { await run(); console.log(`ok ${++passed} - ${name}`); }

/* ── 가짜 서버: 표 두 개 + 서버 시각 + 「더 오래된 수정은 무시」 규칙(스키마의 트리거와 같음) ── */
function makeServer() {
  const db = { planets: new Map(), tasks: new Map() }; let clock = Date.parse("2026-11-03T00:00:00Z");
  const stamp = () => new Date(clock += 1000).toISOString();
  const clone = o => JSON.parse(JSON.stringify(o));
  function client(uid) {
    let authCb = null;
    const from = table => {
      const filters = []; let range = [0, 1e9];
      const q = {
        select() { return q; }, order() { return q; },
        eq(c, v) { filters.push(r => r[c] === v); return q; },
        gt(c, v) { filters.push(r => r[c] > v); return q; },
        range(a, b) { range = [a, b]; return q; },
        then(res, rej) {
          try {
            const rows = [...db[table].values()].filter(r => r.user_id === uid && filters.every(f => f(r))).sort((a, b) => a.server_at < b.server_at ? -1 : 1).slice(range[0], range[1] + 1);
            res({ data: rows.map(clone), error: null });
          } catch (e) { rej(e); }
        },
        upsert(list) {
          for (const x of list) {
            assert.equal(x.user_id, uid, "다른 사람 줄을 쓰려 함");
            const k = x.user_id + ":" + x.id, old = db[table].get(k);
            if (old && x.updated_at < old.updated_at) continue;
            db[table].set(k, Object.assign(clone(x), { server_at: stamp() }));
          }
          return Promise.resolve({ error: null });
        },
      };
      return q;
    };
    return {
      from,
      auth: { onAuthStateChange(cb) { authCb = cb; return { data: {} }; }, signOut: async () => ({ error: null }) },
      rpc: async () => ({ error: null }),
      channel() { const ch = { on() { return ch; }, subscribe() { return ch; } }; return ch; },
      removeChannel() {},
      _auth: () => authCb,
    };
  }
  return { db, client };
}

/* ── 기기 하나 = 저장소 하나 + Store/Cloud 한 벌 ── */
function device(server, uid, saved, now = { t: Date.parse("2026-11-03T09:00:00+09:00") }) {
  const storage = new Map(saved ? [["orbit.todo.v1", JSON.stringify(saved)]] : []);
  class TestDate extends Date { constructor(...a) { super(...(a.length ? a : [now.t])); } static now() { return now.t; } }
  const toasts = [];
  const noop = () => {};
  const el = () => ({ hidden: true, classList: { toggle: noop, add: noop, remove: noop, contains: () => false }, addEventListener: noop, setAttribute: noop, querySelector: () => null, innerHTML: "" });
  const ctx = vm.createContext({
    Date: TestDate, JSON, Math, Promise, Map, Set, Object, Array, String, Number, RegExp, Error, console,
    BODIES: Object.fromEntries(["earth", "jupiter", "mars", "neptune", "saturn", "venus"].map(b => [b, {}])),
    BODY_ORDER: ["earth", "jupiter", "mars", "neptune", "saturn", "venus"],
    localStorage: { getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, addEventListener: noop,
    navigator: { onLine: true, userAgent: "test" }, location: { origin: "https://orbit.test", pathname: "/" },
    matchMedia: () => ({ matches: false }), fetch: async () => ({ json: async () => ({ external: {} }) }),
    document: { addEventListener: noop, body: { classList: { toggle: noop } }, referrer: "" },
    $: () => null, ico: () => "", window: {},
    App: { toast: (i, m) => toasts.push(m) }, Modal: { el: null }, Welcome: { renderBanner: noop }, GCal: { clientId: () => "", st: () => ({ on: false }) },
    supabase: { createClient: () => server.client(uid) },
  });
  ctx.window = ctx;
  vm.runInContext(source + "\nglobalThis.d = { Store, Cloud, U };", ctx);
  const { Store, Cloud, U } = ctx.d;
  let seq = 0; U.uid = () => `${uid.slice(0, 2)}-${Math.random().toString(36).slice(2, 6)}-${++seq}`;
  Store.load();
  Cloud.URL = "https://x.supabase.co"; Cloud.KEY = "public";
  Cloud.init();
  return {
    Store, Cloud, U, storage, toasts, now,
    login: () => Cloud.onAuth("SIGNED_IN", { user: { id: uid, email: uid + "@test" } }),
    sync: async () => { await Cloud.serial(() => Cloud.pullNow()); await Cloud.serial(() => Cloud.pushNow()); },
    titles: () => Array.from(Store.tasks(), t => t.title).sort(),
    planetNames: () => Array.from(Store.planets(), p => p.name),
  };
}

(async () => {
  const srv = makeServer();

  await test("첫 기기: 이 기기의 할 일과 기본 행성이 클라우드로 올라간다", async () => {
    const A = device(srv, "alice");
    A.Store.addTask({ title: "보고서 쓰기", due: "2026-11-03" });
    A.Store.addTask({ title: "장보기" });
    await A.login();
    assert.equal(srv.db.planets.size, 5);
    assert.equal(srv.db.tasks.size, 2);
    assert.equal(A.Cloud.status, "ok");
    globalThis.A = A;
  });

  await test("두 번째 기기(비어 있음): 기본 행성을 버리고 클라우드 것으로 채운다 — 행성이 겹치지 않는다", async () => {
    const B = device(srv, "alice");
    assert.equal(B.Store.planets().length, 5);
    await B.login();
    assert.deepEqual(B.titles(), ["보고서 쓰기", "장보기"]);
    assert.equal(B.Store.planets().length, 5);
    assert.deepEqual(Array.from(B.Store.planets(), p => p.id).sort(), Array.from(globalThis.A.Store.planets(), p => p.id).sort());
    assert.equal(srv.db.planets.size, 5, "서버 행성 수가 늘지 않음");
    globalThis.B = B;
  });

  await test("한 기기에서 고치면 다른 기기에 반영된다(제목 · 완료 · 단계)", async () => {
    const { A, B } = globalThis;
    const t = B.Store.tasks().find(x => x.title === "보고서 쓰기");
    B.Store.updateTask(t.id, { title: "주간 보고서 쓰기" }); B.Store.addStep(t.id, "초안"); B.Store.completeTask(t.id);
    await B.sync(); await A.sync();
    const a = A.Store.task(t.id);
    assert.equal(a.title, "주간 보고서 쓰기"); assert.equal(a.status, "done"); assert.equal(a.steps[0].title, "초안");
  });

  await test("지운 할 일은 다른 기기에서도 지워진다", async () => {
    const { A, B } = globalThis;
    const t = A.Store.tasks().find(x => x.title === "장보기");
    A.Store.removeTask(t.id); await A.sync(); await B.sync();
    assert.equal(B.Store.task(t.id), undefined);
    assert.equal(srv.db.tasks.get("alice:" + t.id).deleted, true);
  });

  await test("새 행성 · 행성 순서도 동기화된다", async () => {
    const { A, B } = globalThis;
    const p = A.Store.addPlanet({ name: "여행" });
    A.Store.setPlanetOrder([p.id, ...A.Store.planets().filter(x => x.id !== p.id).map(x => x.id)]);
    await A.sync(); await B.sync();
    assert.equal(B.Store.planets()[0].name, "여행");
    assert.equal(B.Store.planets().length, 6);
  });

  await test("같은 할 일을 두 기기가 오프라인에서 고치면 나중에 고친 쪽이 남는다", async () => {
    const { A, B } = globalThis;
    const id = A.Store.addTask({ title: "충돌 테스트" }).id; await A.sync(); await B.sync();
    A.Store.updateTask(id, { title: "A가 고침" }); A.now.t += 1000;
    B.now.t = A.now.t + 60000; B.Store.updateTask(id, { title: "B가 나중에 고침" });
    await A.Cloud.serial(() => A.Cloud.pushNow());          // A가 먼저 올림
    await B.sync();                                          // B: 받아 보니 A 것이 더 오래됨 → B 것 유지 후 올림
    await A.sync();
    assert.equal(A.Store.task(id).title, "B가 나중에 고침");
    assert.equal(B.Store.task(id).title, "B가 나중에 고침");
  });

  await test("이미 할 일이 있는 기기로 로그인하면 합친다 — 같은 이름 행성은 하나로, 할 일은 그 행성으로", async () => {
    const C = device(srv, "alice");
    const work = C.Store.planets().find(p => p.name === "업무");
    C.Store.addTask({ title: "C에서 쓴 일", planetId: work.id });
    await C.login();
    const names = C.planetNames();
    assert.equal(names.length, new Set(names).size, "이름이 같은 행성이 둘 생기지 않음");
    const ct = C.Store.tasks().find(t => t.title === "C에서 쓴 일");
    assert.equal(C.Store.planet(ct.planetId).name, "업무");
    assert.ok(srv.db.planets.has("alice:" + ct.planetId), "클라우드 행성으로 옮겨짐");
    await globalThis.A.sync();
    assert.ok(globalThis.A.titles().includes("C에서 쓴 일"));
    globalThis.C = C;
  });

  await test("예시를 둘러보던 기기로 새 계정에 로그인하면 예시는 올리지 않는다", async () => {
    const D = device(srv, "dave");
    D.Store.reset(true);
    assert.ok(D.Store.state.settings.demoMode);
    await D.login();
    assert.equal(D.Store.state.settings.demoMode, false);
    assert.equal(D.Store.tasks().length, 0);
    assert.equal([...srv.db.tasks.values()].filter(r => r.user_id === "dave").length, 0);
    assert.equal([...srv.db.planets.values()].filter(r => r.user_id === "dave").length, 5);
  });

  await test("예시를 둘러보던 기기로 기존 계정에 로그인하면 클라우드 것으로 바뀐다", async () => {
    const E = device(srv, "alice");
    E.Store.reset(true);
    await E.login();
    assert.equal(E.Store.state.settings.demoMode, false);
    assert.deepEqual(E.titles(), globalThis.A.titles());
  });

  await test("다른 사람의 할 일은 받지 않는다", async () => {
    const { A } = globalThis;
    assert.ok(!A.titles().some(t => /예시/.test(t)));
    assert.equal([...srv.db.tasks.values()].filter(r => r.user_id === "dave").length, 0);
  });

  await test("로그아웃하면 이 기기의 할 일은 비우고 테마 같은 기기 설정은 남긴다. 클라우드는 그대로", async () => {
    const { C } = globalThis;
    C.Store.setSetting("theme", "dark");
    const before = srv.db.tasks.size;
    await C.Cloud.signOut();
    assert.equal(C.Store.tasks().length, 0);
    assert.equal(C.Store.state.settings.theme, "dark");
    assert.equal(C.Cloud.meta.uid, null);
    assert.equal(srv.db.tasks.size, before);
    await C.login();
    assert.deepEqual(C.titles(), globalThis.A.titles(), "다시 로그인하면 클라우드에서 돌아온다");
  });

  await test("받은 내용이 이 기기와 같으면 다시 올리지 않는다(키 순서가 달라도)", async () => {
    const { A } = globalThis;
    await A.sync();
    const snap = JSON.stringify([...srv.db.tasks.values()].map(r => r.server_at));
    await A.sync();
    assert.equal(JSON.stringify([...srv.db.tasks.values()].map(r => r.server_at)), snap);
    assert.equal(A.Cloud.sig({ b: 1, a: [{ y: 2, x: 1 }] }), A.Cloud.sig({ a: [{ x: 1, y: 2 }], b: 1 }));
  });

  await test("구글 캘린더가 먼저 같은 할 일을 가볍게 만들어도 클라우드의 자세한 내용(메모 · 단계)이 이긴다", async () => {
    const { A, B } = globalThis;
    const t = A.Store.addTask({ title: "메모 있는 일", notes: "자세한 메모", due: "2026-11-05", steps: [{ id: "s1", title: "단계", done: false }] });
    await A.sync();
    B.Store.state.tasks.push({ id: t.id, title: "메모 있는 일", notes: "", due: "2026-11-05", steps: [], status: "todo", priority: 0, planetId: B.Store.planets()[0].id, createdAt: 1 });
    B.Cloud.meta.synced["t:" + t.id] = undefined; delete B.Cloud.meta.synced["t:" + t.id];
    await B.sync();
    assert.equal(B.Store.task(t.id).notes, "자세한 메모");
    assert.equal(srv.db.tasks.get("alice:" + t.id).data.notes, "자세한 메모");
  });

  await test("올리기 전에 지운 할 일은 받아도 되살아나지 않고, 행성을 지우면 그 할 일도 옮겨진다", async () => {
    const { A, B } = globalThis;
    const t = A.Store.addTask({ title: "곧 지울 일" }); await A.sync(); await B.sync();
    B.Store.removeTask(t.id);
    await B.Cloud.serial(() => B.Cloud.pullNow());
    assert.equal(B.Store.task(t.id), undefined);
    await B.Cloud.serial(() => B.Cloud.pushNow()); await A.sync();
    assert.equal(A.Store.task(t.id), undefined);
    const trip = A.Store.planets().find(p => p.name === "여행"), home = A.Store.planets().find(p => p.name === "생활");
    const moved = A.Store.addTask({ title: "여행 짐 싸기", planetId: trip.id });
    A.Store.removePlanet(trip.id, home.id); await A.sync(); await B.sync();
    assert.equal(B.Store.planet(trip.id), undefined);
    assert.equal(B.Store.task(moved.id).planetId, home.id);
  });

  console.log(`${passed} cloud sync checks passed.`);
})().catch(e => { console.error(e); process.exit(1); });
