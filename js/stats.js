/* ═══════════════ 기록: 연속 기록 · 오늘/이번 주 · 최근 7일 · 12주 · 목록별 ═══════════════
   Store.state.log[날짜] = { d: 완료 수, f: 집중 초 } 를 읽어 그린다. 완료(초록) 하나의 색으로만 양을 나타낸다. */
"use strict";

const Stats = {
  init() {
    const v = $("#vStats"); if (!v) return;
    v.addEventListener("click", e => { const c = e.target.closest("[data-pid]"); if (c) Views.openPlanet(c.dataset.pid); });
    v.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-pid]")) { e.preventDefault(); e.target.click(); } });
  },
  has(ds) { const e = (Store.state.log || {})[ds]; return !!e && e.d > 0; },
  /* 연속 기록: 오늘 아직 못 끝냈어도 어제까지 이어졌으면 살아 있다 */
  streak() {
    const T = U.today(); let now = 0, d = this.has(T) ? T : U.addDays(T, -1);
    while (this.has(d)) { now++; d = U.addDays(d, -1); }
    let best = 0, run = 0, prev = null;
    for (const ds of Object.keys(Store.state.log || {}).filter(x => this.has(x)).sort()) { run = prev && U.addDays(prev, 1) === ds ? run + 1 : 1; best = Math.max(best, run); prev = ds; }
    return { now, best: Math.max(best, now), today: this.has(T) };
  },
  liveFocus() { return Store.tasks().reduce((s, t) => s + (t.status === "doing" && t.startedAt ? (Date.now() - t.startedAt) / 1000 : 0), 0); },
  dur(sec) { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return h ? `${h}<small>시간</small>${m ? ` ${m}<small>분</small>` : ""}` : `${m}<small>분</small>`; },
  md(ds) { const d = U.parseDate(ds); return `${d.getMonth() + 1}월 ${d.getDate()}일`; },

  render() {
    const v = $("#vStats"); if (!v) return;
    const T = U.today(), L = Store.state.log || {}, lg = ds => Store.logOf(ds), k = this.streak();
    const ws = Views.weekStart(T), week = [0, 1, 2, 3, 4, 5, 6].map(i => U.addDays(ws, i)).filter(ds => ds <= T);
    const wDone = week.reduce((s, ds) => s + lg(ds).d, 0), wFocus = week.reduce((s, ds) => s + lg(ds).f, 0) + this.liveFocus();
    const hero = k.now
      ? `<div class="big"><b>${k.now}</b>일 연속</div><p>${k.today ? `오늘도 해냈어요 · 최고 기록 ${k.best}일` : `오늘 하나만 끝내면 ${k.now + 1}일째가 돼요`}</p>`
      : `<div class="big"><b>0</b>일 연속</div><p>오늘 하나를 끝내면 연속 기록이 시작돼요${k.best ? ` · 최고 기록 ${k.best}일` : ""}</p>`;
    let h = `<div class="view-in stats"><div class="st-hero ${k.now ? "" : "cold"}"><span class="fl" aria-hidden="true">${ico("flame", 30)}</span>${hero}</div>`;
    h += `<div class="st-tiles"><div class="tile"><small>오늘 완료</small><b>${lg(T).d}<small>개</small></b></div><div class="tile"><small>이번 주 완료</small><b>${wDone}<small>개</small></b></div><div class="tile"><small>이번 주 집중</small><b>${this.dur(wFocus)}</b></div></div>`;

    /* 최근 7일 막대 (값은 막대 위에 바로 적는다) */
    const last = [-6, -5, -4, -3, -2, -1, 0].map(i => U.addDays(T, i)), max7 = Math.max(1, ...last.map(ds => lg(ds).d));
    h += Views.sec("최근 7일", null) + `<div class="st-card"><div class="st-bars" role="img" aria-label="최근 7일 완료: ${last.map(ds => `${ds === T ? "오늘" : WEEKDAYS[U.parseDate(ds).getDay()]} ${lg(ds).d}개`).join(", ")}">${last.map((ds, i) => {
      const n = lg(ds).d, wd = WEEKDAYS[U.parseDate(ds).getDay()];
      return `<div class="st-bar ${ds === T ? "today" : ""}" title="${this.md(ds)} ${wd}요일 · 완료 ${n}개"><span class="v">${n}</span><span class="col" style="--h:${Math.round(n / max7 * 100)}%;animation-delay:${i * 40}ms"></span><span class="d">${ds === T ? "오늘" : wd}</span></div>`;
    }).join("")}</div></div>`;

    /* 12주 (열 = 한 주, 위에서부터 일 ~ 토) */
    const W = innerWidth >= 900 ? 20 : 12, start = U.addDays(ws, -7 * (W - 1)), cells = [];
    for (let i = 0; i < W * 7; i++) cells.push(U.addDays(start, i));
    const maxH = Math.max(1, ...cells.filter(ds => ds <= T).map(ds => lg(ds).d)), active = cells.filter(ds => ds <= T && lg(ds).d > 0).length;
    h += Views.sec(`${W}주 기록`, null, "", `<span class="sub">${active}일 완료</span>`) + `<div class="st-card st-heat"><div class="wd" aria-hidden="true">${WEEKDAYS.map((w, i) => `<span>${i % 2 ? w : ""}</span>`).join("")}</div>`;
    h += `<div class="st-grid" style="--wk:${W}" role="img" aria-label="최근 ${W}주 동안 ${active}일 완료, 하루 최고 ${maxH}개">${cells.map(ds => {
      if (ds > T) return `<i class="fut"></i>`;
      const n = lg(ds).d, lv = n ? Math.min(4, Math.ceil(n / maxH * 4)) : 0;
      return `<i class="${lv ? "l" + lv : ""} ${ds === T ? "td" : ""}" title="${this.md(ds)} · ${n ? `완료 ${n}개` : "완료 없음"}"></i>`;
    }).join("")}</div><div class="st-legend" aria-hidden="true">적음<i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i>많음</div></div>`;

    /* 이번 주 목록(행성)별 */
    const wsT = U.parseDate(ws).getTime(), byP = new Map();
    Store.tasks().forEach(t => { if (t.status === "done" && t.completedAt && t.completedAt >= wsT) byP.set(t.planetId, (byP.get(t.planetId) || 0) + 1); });
    const ps = Store.planets().map(p => ({ p, n: byP.get(p.id) || 0 })).sort((a, b) => b.n - a.n), maxP = Math.max(1, ...ps.map(x => x.n));
    h += Views.sec(`이번 주 ${word("cat")}별`, null);
    h += ps.some(x => x.n) ? `<div class="group">${ps.map(({ p, n }) => `<div class="st-cat" data-pid="${p.id}" role="button" tabindex="0" aria-label="${U.esc(p.name)} 이번 주 완료 ${n}개">${catIcon(p, 30)}<span class="nm">${U.esc(p.name)}</span><span class="n">${n}</span><div class="pbar" style="--c:${catColor(p)}"><i style="--w:${Math.round(n / maxP * 100)}%"></i></div></div>`).join("")}</div>`
      : `<div class="st-card st-note" style="padding:16px">이번 주에 끝낸 할 일이 아직 없어요. 오늘 하나부터 시작해 봐요.</div>`;

    /* 기록 */
    let bestDay = null, total = 0;
    for (const [ds, e] of Object.entries(L)) { total += e.d || 0; if ((e.d || 0) > 0 && (!bestDay || e.d > bestDay[1])) bestDay = [ds, e.d]; }
    h += Views.sec("기록", null) + `<div class="st-rec"><div class="tile"><small>최고의 하루${bestDay ? ` · ${this.md(bestDay[0])}` : ""}</small><b>${bestDay ? bestDay[1] : 0}<small>개</small></b></div><div class="tile"><small>지금까지 완료</small><b>${total}<small>개</small></b></div></div>`;
    h += `<p class="st-note">기록은 이 기기에 저장돼요. 완료를 되돌리면 기록에서도 빠져요.</p></div>`;
    Views.keepScroll(v, () => { v.innerHTML = h; });
  },
};
