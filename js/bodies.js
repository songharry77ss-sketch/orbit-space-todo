/* ═══════════════ 천체 카탈로그: 실제 행성 텍스처 (Solar System Scope, NASA 자료 기반, CC BY 4.0) ═══════════════ */
"use strict";

const BODIES = {
  earth:   { ko: "지구",   en: "Earth",   tex: "textures/earth_daymap.jpg", night: "textures/earth_nightmap.jpg", clouds: "textures/earth_clouds.jpg", color: "#79b6ff", atm: [0.40, 0.66, 1.0], atmK: 1.0, size: 1.0, spin: 80, tilt: 23.4, limb: 0 },
  jupiter: { ko: "목성",   en: "Jupiter", tex: "textures/jupiter.jpg", color: "#e8bd90", atm: [1.0, 0.86, 0.68], atmK: 0.35, size: 1.34, spin: 46, tilt: 3, limb: 0.5 },
  mars:    { ko: "화성",   en: "Mars",    tex: "textures/mars.jpg", color: "#ff9068", atm: [1.0, 0.58, 0.38], atmK: 0.45, size: 0.84, spin: 84, tilt: 25, limb: 0 },
  neptune: { ko: "해왕성", en: "Neptune", tex: "textures/neptune.jpg", color: "#7d9bff", atm: [0.45, 0.62, 1.0], atmK: 0.75, size: 1.0, spin: 60, tilt: -28, limb: 0.35 },
  saturn:  { ko: "토성",   en: "Saturn",  tex: "textures/saturn.jpg", ring: "textures/saturn_ring.png", color: "#f0d79e", atm: [1.0, 0.92, 0.72], atmK: 0.3, size: 1.1, spin: 50, tilt: -18, limb: 0.4 },
  venus:   { ko: "금성",   en: "Venus",   tex: "textures/venus_atmosphere.jpg", color: "#f3d193", atm: [1.0, 0.84, 0.55], atmK: 0.9, size: 0.96, spin: 140, tilt: -3, limb: 0.2 },
  uranus:  { ko: "천왕성", en: "Uranus",  tex: "textures/uranus.jpg", color: "#97e6ec", atm: [0.62, 0.95, 1.0], atmK: 0.7, size: 0.96, spin: 70, tilt: 62, limb: 0.35 },
  mercury: { ko: "수성",   en: "Mercury", tex: "textures/mercury.jpg", color: "#c3bbb0", atm: null, atmK: 0, size: 0.74, spin: 110, tilt: 0, limb: 0 },
  moon:    { ko: "달",     en: "Moon",    tex: "textures/moon.jpg", color: "#d4d8e0", atm: null, atmK: 0, size: 0.72, spin: 120, tilt: 6.7, limb: 0 },
};
const BODY_ORDER = ["earth", "jupiter", "mars", "neptune", "saturn", "venus", "uranus", "mercury", "moon"];
const TEX = { sun: "textures/sun.jpg", moon: "textures/moon.jpg", sky: "textures/stars_milky_way.jpg", sky2k: "textures/stars_milky_way_2k.jpg" };

function bodyKey(p) { return p && BODIES[p.body] ? p.body : "earth"; }
function bodyOf(p) { return BODIES[bodyKey(p)]; }
function pColor(p) { return bodyOf(p).color; }
function thumbOf(key) { return `textures/thumbs/${BODIES[key] || key === "sun" ? key : "earth"}.png`; }
function thumbImg(key, size, cls) { return `<img class="thumb ${key === "saturn" ? "is-saturn" : ""} ${cls || ""}" src="${thumbOf(key)}" width="${size}" height="${size}" alt="" draggable="false">`; }

/* ═══ 테마(스킨): 우주는 행성 사진, 밝은 테마(하늘 · 민트 · 종이)는 색 배지로 카테고리를 표시 ═══ */
const SKINS = { orbit: "우주", sky: "하늘", mint: "민트", paper: "종이" };
const CAT = { earth: ["#2A78D6", "파랑"], jupiter: ["#EB6834", "주황"], mars: ["#1BAF7A", "에메랄드"], neptune: ["#EDA100", "노랑"], saturn: ["#E87BA4", "분홍"], venus: ["#008300", "초록"], uranus: ["#6250D6", "보라"], mercury: ["#E34948", "빨강"], moon: ["#0F8FA8", "청록"] };
/* 배지: 흰 글자나 먹색 글자가 4.5:1 을 넘게. 둘 다 모자라면 같은 색을 조금씩 어둡게 해 흰 글자를 쓴다 */
function lumOf(hex) { const c = [1, 3, 5].map(i => parseInt(hex.substr(i, 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
const BADGES = new Map();
function badgeOf(hex) {
  let b = BADGES.get(hex); if (b) return b;
  const L = lumOf(hex), ink = "#111318", inkL = lumOf(ink);
  if (1.05 / (L + 0.05) >= 4.5) b = { bg: hex, ink: "#FFFFFF" };
  else if ((L + 0.05) / (inkL + 0.05) >= 4.5) b = { bg: hex, ink };
  else {
    let rgb = [1, 3, 5].map(i => parseInt(hex.substr(i, 2), 16)), h = hex;
    for (let k = 0; k < 20 && 1.05 / (lumOf(h) + 0.05) < 4.6; k++) { rgb = rgb.map(v => Math.round(v * 0.94)); h = "#" + rgb.map(v => v.toString(16).padStart(2, "0")).join(""); }
    b = { bg: h, ink: "#FFFFFF" };
  }
  BADGES.set(hex, b); return b;
}
function inkOn(hex) { return badgeOf(hex).ink; }
function skin() { return (document.documentElement && document.documentElement.dataset.skin) || "orbit"; }
function catColor(p) { return skin() === "orbit" ? pColor(p) : CAT[bodyKey(p)][0]; }
/* 작은 크기(20px 미만)는 색 점, 그보다 크면 첫 글자를 넣은 둥근 배지 */
function catIcon(p, size = 20) {
  if (!p) return "";
  if (skin() === "orbit") return thumbImg(bodyKey(p), size);
  const c = CAT[bodyKey(p)][0];
  if (size < 20) return `<span class="cat-dot" style="--cc:${c};width:${Math.round(size * 0.62)}px;height:${Math.round(size * 0.62)}px" aria-hidden="true"></span>`;
  const bd = badgeOf(c);
  return `<span class="cat-ic" style="--cc:${bd.bg};color:${bd.ink};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px" aria-hidden="true">${U.esc(String(p.name || "?").trim().slice(0, 1))}</span>`;
}
/* 테마에 따라 바뀌는 낱말 */
function word(k) {
  const o = skin() === "orbit";
  return ({ cat: o ? "행성" : "목록", newCat: o ? "새 행성" : "새 목록", pickCat: o ? "어느 행성에 넣을까요" : "어느 목록에 넣을까요", moveCat: o ? "행성 옮기기" : "목록 옮기기", catEdit: o ? "행성 편집" : "목록 편집" })[k] || k;
}
