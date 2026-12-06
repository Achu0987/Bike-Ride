import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import CFG from "./config.js";
import { loadRig } from "./rig.js";
import { loadEnv, instance, makeVehicle } from "./env.js";

const P = new URLSearchParams(location.search);
const CFGX = { ...CFG, to: P.get("to") || CFG.to, from: P.get("from") || CFG.from, date: P.get("date") || CFG.date, place: P.get("place") || CFG.place, goal: +(P.get("goal") || CFG.goal) };

const $ = (s) => document.querySelector(s);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const mod = (a, n) => ((a % n) + n) % n;
const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);
const pick = (a) => a[(Math.random() * a.length) | 0];

/* ------------------------------------------------------------------ world constants */
const LANE = 3.6, LANES = [-LANE, 0, LANE], X_LIMIT = 6.1, ROAD_HALF = 6.8;
const BEHIND = 30, AHEAD = 360;
const TAU = Math.PI * 2;
const GOAL = CFGX.goal;
const PHONE = Math.min(innerWidth, innerHeight) < 700;
let FXREADY = false;
const REAL = {};
const LS = { get: (k, d) => { try { return localStorage.getItem("rtu." + k) || d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem("rtu." + k, v); } catch {} } };
const BIKES = ["street-motorcycle", "sport-motorcycle", "cafe-racer"];
let bikeName = P.get("bike") || LS.get("bike", BIKES[0]); if (!BIKES.includes(bikeName)) bikeName = BIKES[0];
let bikeCol = LS.get("col", ""), VIEW = P.get("view") || LS.get("view", "chase"), TILT = false, mounting = false, tiltAxis = 0;


/* ------------------------------------------------------------------ renderer */
const canvas = $("#gl");
const COARSE = matchMedia("(pointer:coarse)").matches;
const LITE = !P.has("full") && (COARSE || PHONE || P.has("lite") || P.has("touch"));
const renderer = new THREE.WebGLRenderer({ canvas, antialias: LITE, powerPreference: "high-performance" });
const MAXPR = Math.min(devicePixelRatio || 1, 2);
let pr = LITE ? Math.min(MAXPR, 1.75) : Math.min(MAXPR, 1.5);
renderer.setPixelRatio(pr);
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const fogColor = new THREE.Color("#e39a78");
scene.fog = new THREE.Fog(fogColor, 40, 345);
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 700);

/* the road bends and rolls ahead: every material shares this vertex tweak */
const bendU = { value: new THREE.Vector2(0, 0) };
function bend(m) {
  m.onBeforeCompile = (s) => {
    s.uniforms.uBend = bendU;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec2 uBend;")
      .replace("#include <project_vertex>", "#include <project_vertex>\n{ float d = max(0.0, -mvPosition.z - 6.0); mvPosition.x += d * d * uBend.x; mvPosition.y += d * d * uBend.y; gl_Position = projectionMatrix * mvPosition; }");
  };
  m.customProgramCacheKey = () => "bend";
  return m;
}
const std = (o) => bend(new THREE.MeshStandardMaterial(o));
const basic = (o) => bend(new THREE.MeshBasicMaterial(o));

/* ------------------------------------------------------------------ textures */
const loader = new THREE.TextureLoader();
const tex = (url, { repeat, srgb = true, aniso = 8 } = {}) => {
  const t = loader.load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  if (repeat) t.repeat.set(...repeat);
  return t;
};
function canvasTex(w, h, draw, { srgb = true } = {}) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"); draw(g, w, h);
  const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const radial = (stops) => canvasTex(128, 128, (g) => {
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  stops.forEach(([o, c]) => r.addColorStop(o, c));
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
});
const FONT = '"Nirmala UI","Latha","Segoe UI",Arial,sans-serif';

/* ------------------------------------------------------------------ geometry helpers */
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
/** collect box/cylinder parts, then bake them to one mesh per material (few draw calls per vehicle) */
class Baker {
  constructor() { this.by = new Map(); }
  add(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    _e.set(rx, ry, rz); _q.setFromEuler(_e); _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(_m);
    if (!this.by.has(mat)) this.by.set(mat, []);
    this.by.get(mat).push(g);
    return this;
  }
  box(mat, w, h, l, x, y, z, rx = 0, ry = 0, rz = 0) { return this.add(new THREE.BoxGeometry(w, h, l), mat, x, y, z, rx, ry, rz); }
  cyl(mat, r, len, x, y, z, rx = 0, ry = 0, rz = 0, seg = 14, r2 = r) { return this.add(new THREE.CylinderGeometry(r2, r, len, seg), mat, x, y, z, rx, ry, rz); }
  build() {
    const grp = new THREE.Group();
    for (const [mat, list] of this.by) {
      let n = 0; for (const g of list) n += g.attributes.position.count;
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
      let o = 0;
      for (const g of list) {
        pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
        if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2);
        o += g.attributes.position.count; g.dispose();
      }
      const bg = new THREE.BufferGeometry();
      bg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      bg.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      bg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      grp.add(new THREE.Mesh(bg, mat));
    }
    return grp;
  }
}
function between(a, b, r, mat, seg = 8) {
  const d = new THREE.Vector3().subVectors(b, a), L = d.length();
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, seg), mat);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  m.scale.set(1, L, 1);
  return m;
}
const dummy = new THREE.Object3D();
function setInst(mesh, i, x, y, z, sx = 1, sy = 1, sz = 1, ry = 0) {
  dummy.position.set(x, y, z); dummy.scale.set(sx, sy, sz); dummy.rotation.set(0, ry, 0); dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
}
function instanced(geo, mat, n) { const m = new THREE.InstancedMesh(geo, mat, n); m.frustumCulled = false; scene.add(m); return m; }

/* ------------------------------------------------------------------ sky, light, mountains */
const pmrem = new THREE.PMREMGenerator(renderer);
const skyTex = ["dusk", "night"].map((n) => {
  const t = loader.load(`assets/${n}.jpg`, n === "dusk" ? (img) => {
    // reflections on paint and chrome come from the same photographed sky
    const e = img.clone(); e.mapping = THREE.EquirectangularReflectionMapping; e.colorSpace = THREE.SRGBColorSpace; e.needsUpdate = true;
    scene.environment = pmrem.fromEquirectangular(e).texture;
  } : undefined);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; return t;
});
const skyU = { dusk: { value: skyTex[0] }, night: { value: skyTex[1] }, n: { value: 0 }, haze: { value: fogColor.clone() } };
const sky = new THREE.Mesh(
  new THREE.SphereGeometry(500, 48, 24),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyU,
    vertexShader: "varying vec2 vUv; varying float vy; void main(){ vUv=uv; vy=normalize(position).y; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}",
    fragmentShader: `uniform sampler2D dusk; uniform sampler2D night; uniform float n; uniform vec3 haze; varying vec2 vUv; varying float vy;
      void main(){ vec2 uv=vec2(vUv.x+0.25,max(vUv.y,0.5)); vec3 c=mix(texture2D(dusk,uv).rgb,texture2D(night,uv).rgb*vec3(0.38,0.5,0.95)*1.1,n);
        gl_FragColor=vec4(mix(haze,c,smoothstep(0.0,0.2,vy)),1.0); }`,
  }));
sky.renderOrder = -10; sky.frustumCulled = false; scene.add(sky);

scene.environmentIntensity = 0.55;

const hemi = new THREE.HemisphereLight("#9fb4ff", "#6b4a3a", 0.8); scene.add(hemi);
const sun = new THREE.DirectionalLight("#ffb27a", 2); sun.position.set(-40, 16, -90); scene.add(sun);
const moon = new THREE.DirectionalLight("#7e93ff", 0); moon.position.set(30, 50, 20); scene.add(moon);

const ridge = (() => {
  const seg = 96, R = 260, pos = [], idx = [];
  const h = (i) => 10 + 12 * Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.11 + 1)) + 6 * Math.abs(Math.sin(i * 1.3));
  for (let i = 0; i <= seg; i++) { const a = (i / seg) * TAU; pos.push(Math.cos(a) * R, -4, Math.sin(a) * R, Math.cos(a) * R, h(i), Math.sin(a) * R); }
  for (let i = 0; i < seg; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: "#3a3550", side: THREE.DoubleSide, fog: false }));
  m.frustumCulled = false; return m;
})();
scene.add(ridge);

/* ------------------------------------------------------------------ road + ground */
const asphalt = tex("assets/asphalt_diff.jpg", { repeat: [3.4, 130] });
const asphaltN = tex("assets/asphalt_nor.jpg", { repeat: [3.4, 130], srgb: false });
const roadMat = std({ map: asphalt, normalMap: asphaltN, roughness: 0.78, color: "#9b9b9b", normalScale: new THREE.Vector2(0.45, 0.45) });
const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF * 2, AHEAD + BEHIND + 20, 1, 160), roadMat);
road.rotation.x = -Math.PI / 2; road.position.set(0, 0, -(AHEAD - BEHIND) / 2 - 10); scene.add(road);

const PERIOD = 9;
const paint = canvasTex(256, 256, (g, w, h) => {
  g.clearRect(0, 0, w, h);
  g.fillStyle = "#f2f2ea";
  // lane dashes at the two lane borders, solid edge lines
  const x1 = (ROAD_HALF - LANE * 1.5 + LANE) / (ROAD_HALF * 2) * w;
  for (const lx of [(ROAD_HALF - LANE / 2) / (ROAD_HALF * 2), (ROAD_HALF + LANE / 2) / (ROAD_HALF * 2)]) g.fillRect(lx * w - 2, 0, 4, h * 0.34);
  g.fillRect((ROAD_HALF - LANE * 1.5) / (ROAD_HALF * 2) * w - 3 - 1, 0, 3, h);
  g.fillRect((ROAD_HALF + LANE * 1.5) / (ROAD_HALF * 2) * w - 1, 0, 3, h);
  void x1;
});
paint.wrapS = paint.wrapT = THREE.RepeatWrapping; paint.repeat.set(1, (AHEAD + BEHIND + 20) / PERIOD);
const paintMat = basic({ map: paint, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const lines = new THREE.Mesh(road.geometry, paintMat);
lines.rotation.x = -Math.PI / 2; lines.position.copy(road.position); lines.position.y = 0.012; scene.add(lines);

const dirt = tex("assets/rough_diff.jpg", { repeat: [60, 90] });
const groundMat = std({ map: dirt, roughness: 1, color: "#7a5f4e" });
for (const side of [-1, 1]) {
  const g = new THREE.Mesh(new THREE.PlaneGeometry(500, AHEAD + BEHIND + 60, 1, 160), groundMat);
  g.rotation.x = -Math.PI / 2; g.position.set(side * (ROAD_HALF + 250 - 0.2), -0.06, -(AHEAD - BEHIND) / 2 - 10); scene.add(g);
}
// shoulder + kerb strips
const kerbMat = std({ color: "#c9c4b8", roughness: 0.9 });
for (const side of [-1, 1]) {
  const k = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.16, AHEAD + BEHIND + 20, 1, 1, 160), kerbMat);
  k.position.set(side * (ROAD_HALF + 0.15), 0.06, road.position.z); scene.add(k);
}
// median: rumble strip with reflectors is implied by the dashed edge line

/* ------------------------------------------------------------------ roadside: trees, lamps, shops, signs */
let _dist = 0; const S_DIST = () => _dist;
const spanStuff = []; const PROC = {};   // animated each frame: fn(dist, night)
const relZ = (base, span, dist) => -(mod(base - dist + BEHIND, span) - BEHIND);

// Bengaluru rain trees (tall trunk, wide canopy) and bougainvillea along the kerb
{
  const N = 56, SPAN = N * 6.9;
  const trunkG = new THREE.CylinderGeometry(0.2, 0.38, 5.2, 7); trunkG.translate(0, 2.6, 0);
  const trunk = instanced(trunkG, std({ color: "#5b4632", roughness: 1 }), N);
  const canopy = instanced(new THREE.IcosahedronGeometry(1, 1), std({ color: "#2f6b34", roughness: 0.9, flatShading: true }), N * 3); PROC.t1 = trunk; PROC.t2 = canopy;
  const items = Array.from({ length: N }, (_, i) => ({ s: i * 6.9 + rnd(-1.5, 1.5), x: (i % 2 ? 1 : -1) * rnd(9.5, 18), sc: rnd(0.8, 1.3), ry: rnd(0, TAU) }));
  const blobs = [[0, 6.0, 0, 4.4, 2.2], [2.4, 5.4, 0.8, 3.1, 1.7], [-2.2, 5.5, -0.7, 3.3, 1.8]];
  spanStuff.push((dist, night) => {
    items.forEach((it, i) => {
      const z = relZ(it.s, SPAN, dist); setInst(trunk, i, it.x, 0, z, it.sc, it.sc, it.sc, it.ry);
      blobs.forEach((b, k) => setInst(canopy, i * 3 + k, it.x + b[0] * it.sc, b[1] * it.sc, z + b[2] * it.sc, b[3] * it.sc, b[4] * it.sc, b[3] * it.sc, it.ry));
    });
    trunk.instanceMatrix.needsUpdate = canopy.instanceMatrix.needsUpdate = true; void night;
  });
  const NB = 40, SB = NB * 10, bush = instanced(new THREE.IcosahedronGeometry(0.9, 1), std({ color: "#ffffff", roughness: 0.8, emissive: "#a01847", emissiveIntensity: 0.15 }), NB);
  const pinks = ["#d6336c", "#ff6fa5", "#c2255c", "#f06595"]; const bi = Array.from({ length: NB }, (_, i) => ({ s: i * 10 + rnd(-2, 2), side: i % 2 ? 1 : -1, sc: rnd(0.8, 1.5) }));
  bi.forEach((b, i) => bush.setColorAt(i, new THREE.Color(pick(pinks)))); PROC.bush = bush;
  spanStuff.push(() => { bi.forEach((b, i) => setInst(bush, i, b.side * 8.1, 0.5 * b.sc, relZ(b.s, SB, S_DIST()), b.sc * 1.3, b.sc * 0.8, b.sc * 1.1)); bush.instanceMatrix.needsUpdate = true; });
}

// sodium street lamps with light pools
const lampHeadMat = basic({ color: "#ffb55a" });
const poolMat = basic({ map: radial([[0, "rgba(255,170,80,.9)"], [0.45, "rgba(255,140,50,.28)"], [1, "rgba(255,120,40,0)"]]), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
{
  const per = 12, SP = 36, SPAN = per * SP, N = per * 2;
  const poleG = new THREE.CylinderGeometry(0.07, 0.11, 8.4, 6); poleG.translate(0, 4.2, 0);
  const pole = instanced(poleG, std({ color: "#555a62", metalness: 0.6, roughness: 0.5 }), N);
  const armG = new THREE.BoxGeometry(2.6, 0.1, 0.1);
  const arm = instanced(armG, std({ color: "#555a62", metalness: 0.6, roughness: 0.5 }), N);
  const headG = new THREE.BoxGeometry(0.9, 0.16, 0.38);
  const head = instanced(headG, lampHeadMat, N);
  const poolG = new THREE.PlaneGeometry(12, 12); poolG.rotateX(-Math.PI / 2);
  const pools = instanced(poolG, poolMat, N);
  spanStuff.push((dist) => {
    for (let i = 0; i < N; i++) {
      const side = i % 2 ? 1 : -1, z = relZ(Math.floor(i / 2) * SP + (side > 0 ? SP / 2 : 0), SPAN, dist), x = side * 7.5;
      setInst(pole, i, x, 0, z); setInst(arm, i, x - side * 1.3, 8.35, z); setInst(head, i, x - side * 2.3, 8.25, z);
      setInst(pools, i, x - side * 3.6, 0.05, z);
    }
    for (const m of [pole, arm, head, pools]) m.instanceMatrix.needsUpdate = true;
  });
}

// roadside shops with lit windows
const facade = canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = "#000"; g.fillRect(0, 0, w, h);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) {
    if (Math.random() < 0.7) { g.fillStyle = pick(["#ffd68a", "#ffc46b", "#fff0c4", "#9fd6ff", "#ffb08a"]); g.fillRect(14 + x * 48, 20 + y * 58, 28, 36); }
  }
});
const facadeMat = std({ color: "#b9a58c", roughness: 0.9, emissive: "#ffffff", emissiveMap: facade, emissiveIntensity: 0.2 });
{
  const N = 34, SPAN = N * 12.4;
  const g = new THREE.BoxGeometry(1, 1, 1); g.translate(0, 0.5, 0);
  const shops = instanced(g, facadeMat, N); PROC.shops = shops;
  const cols = ["#d8b98f", "#9fb7c9", "#c98f86", "#b6c99a", "#e0d2a8", "#a99bc2"];
  const items = Array.from({ length: N }, (_, i) => {
    const sc = rnd(0.85, 1.6); return { s: i * 12.4 + rnd(-2, 2), side: i % 2 ? 1 : -1, x: rnd(17, 30), w: 7.5 * sc, h: rnd(4, 9) * sc, d: 7 * sc, c: new THREE.Color(pick(cols)) };
  });
  items.forEach((it, i) => shops.setColorAt(i, it.c));
  spanStuff.push((dist, night) => {
    items.forEach((it, i) => setInst(shops, i, it.side * it.x, 0, relZ(it.s, SPAN, dist), it.w, it.h, it.d));
    shops.instanceMatrix.needsUpdate = true; facadeMat.emissiveIntensity = lerp(0.12, 0.8, night);
  });
}

// Namma Metro: an elevated purple-line viaduct with a train passing
{
  const L = AHEAD + BEHIND + 20, deck = std({ color: "#b8bbc2", roughness: 0.8 }), purple = std({ color: "#6a2c91", roughness: 0.5, emissive: "#3b0d5a", emissiveIntensity: 0.4 });
  const d = new THREE.Mesh(new THREE.BoxGeometry(7, 1.2, L, 1, 1, 160), deck); d.position.set(-17, 9.3, road.position.z); scene.add(d);
  const st = new THREE.Mesh(new THREE.BoxGeometry(7.1, 0.28, L, 1, 1, 160), purple); st.position.set(-17, 8.8, road.position.z); scene.add(st);
  const NP = 18, SPAN = NP * 22, pil = instanced(new THREE.BoxGeometry(1.7, 9, 1.7), deck, NP);
  spanStuff.push((dist) => { for (let i = 0; i < NP; i++) setInst(pil, i, -17, 4.5, relZ(i * 22, SPAN, dist)); pil.instanceMatrix.needsUpdate = true; });
  const body = std({ color: "#f1f2f4", roughness: 0.35, metalness: 0.3 }), win = basic({ color: "#fff2c6" }), band = std({ color: "#7a2fa5", roughness: 0.4, emissive: "#4a1170", emissiveIntensity: 0.5 });
  const tb = new Baker();
  for (let c = 0; c < 3; c++) { const z0 = c * 17.5; tb.add(new THREE.BoxGeometry(3.1, 3.1, 17, 1, 1, 17), body, 0, 2.0, z0).add(new THREE.BoxGeometry(3.14, 0.5, 17, 1, 1, 17), band, 0, 1.2, z0).add(new THREE.BoxGeometry(3.16, 0.8, 16, 1, 1, 16), win, 0, 2.6, z0); }
  const train = tb.build(); train.position.set(-17, 9.9, 0); scene.add(train);
  let ts = 300;
  spanStuff.push((dist, night, st2, dt) => { ts += 24 * (dt || 0.016); if (ts - dist < -90) ts = dist + 330 + rnd(0, 250); train.position.z = -(ts - dist); void night; void st2; });
}
// glass tech-park towers behind the roadside shops
{
  const N = 24, SPAN = N * 17.2;
  const g = new THREE.BoxGeometry(1, 1, 1); g.translate(0, 0.5, 0);
  const tex2 = canvasTex(128, 256, (c, w, h) => { c.fillStyle = "#000"; c.fillRect(0, 0, w, h); for (let y = 0; y < 22; y++) for (let x = 0; x < 7; x++) if (Math.random() < 0.62) { c.fillStyle = pick(["#cfe8ff", "#e9f4ff", "#ffe9b8", "#a9d4ff"]); c.fillRect(6 + x * 17, 6 + y * 11, 12, 6); } });
  const mat = std({ color: "#5f8fb0", metalness: 0.85, roughness: 0.14, emissive: "#ffffff", emissiveMap: tex2, emissiveIntensity: 0.1 });
  const towers = instanced(g, mat, N), beacon = instanced(new THREE.SphereGeometry(0.6, 6, 5), basic({ color: "#ff2a2a" }), N);
  const items = Array.from({ length: N }, (_, i) => ({ s: i * 17.2 + rnd(-3, 3), side: i % 2 ? 1 : -1, x: rnd(40, 72), w: rnd(16, 28), h: rnd(38, 95), d: rnd(16, 26) }));
  spanStuff.push((dist, night) => {
    items.forEach((it, i) => { const z = relZ(it.s, SPAN, dist); setInst(towers, i, it.side * it.x, 0, z, it.w, it.h, it.d); setInst(beacon, i, it.side * it.x, it.h + 0.6, z); });
    towers.instanceMatrix.needsUpdate = beacon.instanceMatrix.needsUpdate = true; mat.emissiveIntensity = lerp(0.12, 1.0, night);
  });
}

// km stones
{
  const N = 8, SPAN = 400;
  const stone = instanced(new THREE.BoxGeometry(0.5, 0.8, 0.22), std({ color: "#f3f1e6", roughness: 0.8 }), N);
  const cap = instanced(new THREE.BoxGeometry(0.52, 0.3, 0.24), std({ color: "#ffc928", roughness: 0.7 }), N);
  spanStuff.push((dist) => {
    for (let i = 0; i < N; i++) { const side = i % 2 ? 1 : -1, z = relZ(i * 50 + 12, SPAN, dist); setInst(stone, i, side * 7.4, 0.4, z); setInst(cap, i, side * 7.4, 0.95, z); }
    stone.instanceMatrix.needsUpdate = cap.instanceMatrix.needsUpdate = true;
  });
}

// overhead gantry with a live distance board
{
  const SPAN = 700;
  const grp = new THREE.Group(); scene.add(grp);
  const steel = std({ color: "#8c929b", metalness: 0.7, roughness: 0.4 });
  for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 7.4, 8), steel); p.position.set(s * 8.2, 3.7, 0); grp.add(p); }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(17.4, 0.5, 0.5), steel); beam.position.y = 7.2; grp.add(beam);
  const cv = document.createElement("canvas"); cv.width = 1024; cv.height = 256;
  const boardTex = new THREE.CanvasTexture(cv); boardTex.colorSpace = THREE.SRGBColorSpace; boardTex.anisotropy = 8;
  const boardMat = basic({ map: boardTex });
  const board = new THREE.Mesh(new THREE.PlaneGeometry(11, 2.75), boardMat); board.position.set(0, 5.3, 0.3); grp.add(board);
  const PLACES = ["Electronic City", "Silk Board", "Hebbal", "Whitefield", "Airport"];
  const paintBoard = (km, k) => {
    const g = cv.getContext("2d");
    g.fillStyle = "#0a6b3c"; g.fillRect(0, 0, 1024, 256); g.strokeStyle = "#fff"; g.lineWidth = 8; g.strokeRect(10, 10, 1004, 236);
    g.fillStyle = "#fff"; g.textBaseline = "middle";
    g.font = `800 70px ${FONT}`; g.fillText("Welcome Home", 50, 84); g.textAlign = "right"; g.fillText(`${km.toFixed(1)} km`, 980, 84);
    g.textAlign = "left"; g.font = `700 56px ${FONT}`; g.fillText(PLACES[k % PLACES.length], 50, 184); g.textAlign = "right"; g.fillText(`${(6 + ((k * 7) % 23)).toFixed(0)} km`, 980, 184); g.textAlign = "left";
    boardTex.needsUpdate = true;
  };
  let lastCycle = -1;
  spanStuff.push((dist, night, st) => {
    const sAbs = dist + mod(SPAN - 40 - dist + BEHIND, SPAN) - BEHIND, cyc = Math.round(sAbs / SPAN);
    if (cyc !== lastCycle) { lastCycle = cyc; paintBoard(Math.max(0.1, (GOAL - sAbs) / 1000), cyc); }
    grp.position.z = -(sAbs - dist); grp.visible = sAbs < GOAL - 80;
    boardMat.color.setScalar(lerp(1, 0.75, night)); void st;
  });
}

// billboards
{
  const texts = [["FILTER COFFEE", "Fresh and hot · Bengaluru", "#ffb703", "#3d1f0a"], ["NAMMA METRO", "Purple Line · every 5 minutes", "#6a2c91", "#ffffff"], ["DRIVE SAFE", "Someone is waiting for you", "#f4f1de", "#c1121f"]];
  texts.forEach(([ta, en, bg, fg], k) => {
    const SPAN = 900, base = 120 + k * 300, side = k % 2 ? 1 : -1;
    const t = canvasTex(1024, 512, (g, w, h) => {
      g.fillStyle = bg; g.fillRect(0, 0, w, h); g.fillStyle = fg; g.textBaseline = "middle"; g.textAlign = "center";
      g.font = `800 96px ${FONT}`; g.fillText(ta, w / 2, h * 0.38); g.font = `700 52px ${FONT}`; g.fillText(en, w / 2, h * 0.68);
      g.fillRect(0, h - 34, w, 34);
    });
    const grp = new THREE.Group(); scene.add(grp);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(10, 5), std({ map: t, emissiveMap: t, emissive: "#ffffff", emissiveIntensity: 0.25, roughness: 0.7 }));
    m.position.y = 7.5; m.rotation.y = side * 0.35; grp.add(m);
    for (const dx of [-3.5, 3.5]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 7.5, 6), std({ color: "#666" })); p.position.set(dx, 3.7, -0.1); grp.add(p); }
    spanStuff.push((dist, night) => { grp.position.set(side * 17, 0, relZ(base, SPAN, dist)); m.material.emissiveIntensity = lerp(0.1, 0.55, night); });
  });
}

/* ------------------------------------------------------------------ vehicles */
const tailMat = basic({ color: "#ff2a2a" });
const glassMat = std({ color: "#0d1219", metalness: 0.9, roughness: 0.08 });
const rubber = std({ color: "#0c0c0d", roughness: 0.95 });
const blackM = std({ color: "#17181c", roughness: 0.6, metalness: 0.3 });
const chromeM = std({ color: "#dfe3ea", metalness: 1, roughness: 0.18 });
const reflectW = basic({ color: "#e8e8e8" });
const shadowTex = radial([[0, "rgba(0,0,0,.7)"], [0.6, "rgba(0,0,0,.35)"], [1, "rgba(0,0,0,0)"]]);
const shadowMat = basic({ map: shadowTex, transparent: true, depthWrite: false });
const plateTex = canvasTex(256, 128, (g, w, h) => { g.fillStyle = "#f4f1e0"; g.fillRect(0, 0, w, h); g.fillStyle = "#111"; g.font = "800 52px Arial"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("TN 30", w / 2, 38); g.fillText(`${(Math.random() * 90 + 10) | 0}  ${(Math.random() * 9000 + 1000) | 0}`, w / 2, 92); });
const plateMat = std({ map: plateTex, roughness: 0.6 });
const bikePlate = std({ map: canvasTex(256, 128, (g, w, h) => { g.fillStyle = "#fff3f6"; g.fillRect(0, 0, w, h); g.fillStyle = "#b0124a"; g.font = "800 46px Arial"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("MR & MRS", w / 2, 40); g.fillText("SOON ♥", w / 2, 92); }), roughness: 0.6 });
const hornTex = canvasTex(512, 256, (g, w, h) => {
  g.fillStyle = "#e63946"; g.fillRect(0, 0, w, h); g.fillStyle = "#ffd60a"; g.fillRect(0, 0, w, 20); g.fillRect(0, h - 20, w, 20);
  g.fillStyle = "#fff"; g.font = "900 52px Arial"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("HORN OK PLEASE", w / 2, h * 0.42);
  g.fillStyle = "#ffd60a"; g.font = "800 42px Arial"; g.fillText("SEE YOU SOON", w / 2, h * 0.72);
});
const hornMat = std({ map: hornTex, roughness: 0.7 });
const busTex = canvasTex(512, 128, (g, w, h) => { g.fillStyle = "#101820"; g.fillRect(0, 0, w, h); g.fillStyle = "#ffcb2e"; g.font = "800 46px Arial"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("WEDDING SPECIAL", w / 2, h / 2); });
const busSignMat = basic({ map: busTex });
const carCols = ["#f2f2f0", "#c9ccd1", "#b32025", "#1f4e8c", "#22262b", "#e0e0e0", "#7a1f2b", "#2f7d4f"];
const lorryCols = [["#2a63b5", "#f4b400"], ["#d95d1f", "#1b4965"], ["#1f8a5b", "#f2f2f2"], ["#b32025", "#fcbf49"]];
const wheelG = new THREE.CylinderGeometry(1, 1, 1, 14);

function finish(b, w, len, amberMat) {
  const grp = b.build();
  const sh = new THREE.Mesh(new THREE.PlaneGeometry(w + 1.2, len + 1.2).rotateX(-Math.PI / 2), shadowMat); sh.position.y = 0.025; grp.add(sh);
  grp.userData = { w, len, amber: amberMat };
  return grp;
}
function amberMaterial() { return basic({ color: "#331a00" }); }
function makeCar() {
  const b = new Baker(), body = std({ color: pick(carCols), metalness: 0.55, roughness: 0.3 }), amber = amberMaterial();
  b.box(body, 1.78, 0.62, 4.1, 0, 0.66, 0).box(glassMat, 1.52, 0.5, 2.05, 0, 1.2, 0.3).box(body, 1.5, 0.07, 1.95, 0, 1.47, 0.3);
  b.box(blackM, 1.8, 0.2, 0.2, 0, 0.42, 2.05);
  for (const sx of [-1, 1]) {
    for (const sz of [-1.3, 1.3]) b.add(wheelG, rubber, sx * 0.88, 0.32, sz, 0, 0, Math.PI / 2, 0.32, 0.22, 0.32);
    b.box(tailMat, 0.42, 0.14, 0.05, sx * 0.6, 0.82, 2.06); b.box(amber, 0.16, 0.12, 0.05, sx * 0.84, 0.82, 2.06);
  }
  b.box(plateMat, 0.5, 0.25, 0.03, 0, 0.62, 2.07);
  return finish(b, 1.8, 4.1, amber);
}
function makeAuto() {
  const b = new Baker(), yellow = std({ color: "#f2b705", metalness: 0.3, roughness: 0.45 }), amber = amberMaterial();
  b.box(yellow, 1.3, 0.55, 2.3, 0, 0.62, 0.1).box(blackM, 1.34, 0.12, 2.0, 0, 1.62, 0.2).box(blackM, 1.25, 0.82, 0.05, 0, 1.12, 1.05);
  for (const sx of [-1, 1]) { b.box(blackM, 0.06, 0.9, 0.06, sx * 0.62, 1.1, -0.7); b.box(blackM, 0.06, 0.9, 0.06, sx * 0.62, 1.1, 1.05); b.add(wheelG, rubber, sx * 0.62, 0.26, 0.9, 0, 0, Math.PI / 2, 0.26, 0.18, 0.26); b.box(tailMat, 0.18, 0.1, 0.04, sx * 0.4, 0.62, 1.26); b.box(amber, 0.1, 0.1, 0.04, sx * 0.55, 0.62, 1.26); }
  b.add(wheelG, rubber, 0, 0.26, -1.05, 0, 0, Math.PI / 2, 0.26, 0.16, 0.26).box(plateMat, 0.42, 0.2, 0.03, 0, 0.42, 1.27);
  return finish(b, 1.45, 2.7, amber);
}
function makeLorry() {
  const b = new Baker(), [c1, c2] = pick(lorryCols), cab = std({ color: c1, metalness: 0.35, roughness: 0.5 }), box = std({ color: c2, roughness: 0.6 }), amber = amberMaterial();
  b.box(cab, 2.4, 2.2, 2.2, 0, 1.75, -3.2).box(glassMat, 2.1, 0.8, 0.05, 0, 2.2, -4.32).box(box, 2.5, 2.6, 6.4, 0, 2.15, 0.45).box(blackM, 2.4, 0.3, 8.8, 0, 0.62, 0);
  b.box(cab, 2.52, 0.16, 6.4, 0, 1.2, 0.45);
  for (const sx of [-1, 1]) {
    for (const z of [-3.2, 1.3, 2.8]) b.add(wheelG, rubber, sx * 1.15, 0.5, z, 0, 0, Math.PI / 2, 0.5, 0.3, 0.5);
    b.box(tailMat, 0.34, 0.2, 0.05, sx * 1.0, 0.95, 4.42); b.box(amber, 0.2, 0.16, 0.05, sx * 1.12, 1.25, 4.42);
  }
  b.box(hornMat, 2.3, 1.15, 0.04, 0, 2.55, 3.66).box(reflectW, 2.3, 0.14, 0.04, 0, 1.55, 3.66).box(plateMat, 0.6, 0.3, 0.03, 0, 0.9, 4.42);
  return finish(b, 2.5, 8.8, amber);
}
function makeBus() {
  const b = new Baker(), col = pick(["#1d5fa8", "#1d5fa8", "#1d5fa8", "#2a8f5d"]), body = std({ color: col, metalness: 0.3, roughness: 0.5 }), cream = std({ color: "#efe9d8", roughness: 0.6 }), amber = amberMaterial();
  b.box(body, 2.5, 2.9, 10.4, 0, 1.85, 0).box(cream, 2.52, 0.9, 10.4, 0, 1.0, 0).box(glassMat, 2.53, 0.85, 9.6, 0, 2.5, 0).box(glassMat, 2.1, 0.8, 0.05, 0, 2.5, 5.22);
  for (const sx of [-1, 1]) {
    for (const z of [-3.6, 3.2]) b.add(wheelG, rubber, sx * 1.15, 0.5, z, 0, 0, Math.PI / 2, 0.5, 0.3, 0.5);
    b.box(tailMat, 0.4, 0.22, 0.05, sx * 0.95, 0.95, 5.22); b.box(amber, 0.2, 0.18, 0.05, sx * 1.1, 1.3, 5.22);
  }
  b.box(busSignMat, 1.5, 0.38, 0.04, 0, 3.12, 5.24).box(plateMat, 0.6, 0.3, 0.03, 0, 0.55, 5.23);
  return finish(b, 2.5, 10.4, amber);
}
const TYPES = {
  car: { make: makeCar, count: 6, v: [13, 24], w: 3 }, auto: { make: makeAuto, count: 4, v: [8, 12.5], w: 2 },
  lorry: { make: makeLorry, count: 3, v: [10, 15], w: 2 }, bus: { make: makeBus, count: 2, v: [14, 19], w: 1.3 },
};
const pool = [];
for (const [type, def] of Object.entries(TYPES)) for (let i = 0; i < def.count; i++) {
  const g = def.make(); g.visible = false; scene.add(g);
  pool.push({ type, g, w: g.userData.w, len: g.userData.len, amber: g.userData.amber, active: false, s: 0, x: 0, v: 0, lane: 0, near: false, blink: 0, change: 0 });
}

/* ------------------------------------------------------------------ the bike */
const paintRed = std({ color: "#c1121f", metalness: 0.65, roughness: 0.25 });
const jacketM = std({ color: "#23252c", roughness: 0.6 }), jacketTrim = std({ color: "#ff7a1a", roughness: 0.5, emissive: "#ff5a00", emissiveIntensity: 0.25 });
const helmetM = std({ color: "#f5f5f2", metalness: 0.2, roughness: 0.2 }), stripeM = std({ color: "#c1121f", roughness: 0.3 });
const headLensM = basic({ color: "#fff4d6" });
const bike = new THREE.Group(), lean = new THREE.Group(); bike.add(lean); scene.add(bike);
const wheelParts = () => {
  const w = new THREE.Group(), tg = new THREE.TorusGeometry(0.27, 0.07, 12, 28).rotateY(Math.PI / 2);
  w.add(new THREE.Mesh(tg, rubber));
  w.add(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.014, 6, 24).rotateY(Math.PI / 2), chromeM));
  for (let k = 0; k < 3; k++) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.44, 0.014), chromeM); sp.rotation.x = (k / 3) * Math.PI; w.add(sp); }
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.012, 20).rotateZ(Math.PI / 2), chromeM); disc.position.x = 0.07; w.add(disc);
  return w;
};
const rearWheel = wheelParts(); rearWheel.position.set(0, 0.34, 0.62); lean.add(rearWheel);
const steer = new THREE.Group(); steer.position.set(0, 0.95, -0.52); lean.add(steer);
const frontWheel = wheelParts(); frontWheel.position.set(0, -0.61, -0.2); steer.add(frontWheel);
{ // frame
  const bk = new Baker();
  bk.box(blackM, 0.34, 0.34, 0.52, 0, 0.5, 0.12).add(new THREE.CapsuleGeometry(0.17, 0.4, 6, 14), paintRed, 0, 0.9, -0.2, Math.PI / 2, 0, 0, 1, 1, 0.9)
    .box(blackM, 0.3, 0.1, 0.66, 0, 0.8, 0.4).box(paintRed, 0.26, 0.12, 0.38, 0, 0.88, 0.76).box(paintRed, 0.2, 0.04, 0.46, 0, 0.7, 0.98)
    .box(tailMat, 0.22, 0.05, 0.04, 0, 0.8, 0.99).box(bikePlate, 0.27, 0.17, 0.02, 0, 0.62, 1.02, 0.25, 0, 0)
    .cyl(chromeM, 0.1, 0.3, 0, 0.62, -0.05, 0, 0, Math.PI / 2, 12).box(blackM, 0.24, 0.16, 0.2, 0, 0.3, 0.1);
  for (const s of [-1, 1]) bk.box(blackM, 0.06, 0.07, 0.72, s * 0.12, 0.38, 0.34);
  bk.cyl(chromeM, 0.045, 1.0, 0.21, 0.4, 0.5, Math.PI / 2 + 0.05, 0, 0, 12).cyl(chromeM, 0.065, 0.34, 0.21, 0.43, 1.0, Math.PI / 2 + 0.05, 0, 0, 12);
  lean.add(bk.build());
  const fb = new Baker();
  for (const s of [-1, 1]) fb.cyl(chromeM, 0.022, 0.78, s * 0.09, -0.3, -0.1, 0.307, 0, 0, 8).cyl(chromeM, 0.014, 0.66, s * 0.35, 0.06, 0.0, 0, 0, Math.PI / 2, 8).box(blackM, 0.03, 0.03, 0.14, s * 0.35, 0.06, -0.06);
  fb.cyl(chromeM, 0.014, 0.72, 0, 0.07, 0.0, 0, 0, Math.PI / 2, 8).add(new THREE.SphereGeometry(0.15, 14, 10), blackM, 0, 0.02, -0.14, 0, 0, 0, 1, 1, 0.9);
  for (const s of [-1, 1]) fb.add(new THREE.SphereGeometry(0.05, 8, 6), chromeM, s * 0.32, 0.19, 0.02, 0, 0, 0, 1.4, 0.9, 0.4);
  steer.add(fb.build());
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 10), headLensM); lens.position.set(0, 0.02, -0.25); lens.scale.set(1, 1, 0.5); steer.add(lens);
}
const flame = new THREE.Mesh(new THREE.ConeGeometry(0.09, 1, 10).rotateX(-Math.PI / 2).translate(0, 0, 0.5),
  new THREE.MeshBasicMaterial({ color: "#ffa21a", transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
flame.position.set(0.21, 0.43, 1.05); flame.scale.z = 0.001; lean.add(flame);
const flame2 = flame.clone(); flame2.material = new THREE.MeshBasicMaterial({ color: "#6fc0ff", transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }); flame2.scale.set(0.5, 0.5, 0.001); lean.add(flame2); flame2.position.copy(flame.position);
const rider = new THREE.Group(); lean.add(rider);
let steerHook = (a) => { steer.rotation.y = a; }, spinHook = (a) => { rearWheel.rotation.x -= a; frontWheel.rotation.x -= a; };
{
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.34, 6, 14), jacketM); torso.position.set(0, 1.22, 0.2); torso.rotation.x = -0.75; torso.scale.set(1.2, 1, 0.9); rider.add(torso);
  const trim = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.3), jacketTrim); trim.position.set(0, 1.05, 0.42); trim.rotation.x = -0.75; rider.add(trim);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 14), helmetM); helmet.position.set(0, 1.55, -0.07); helmet.scale.set(0.95, 1, 1.12); rider.add(helmet);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.02, 0.34), stripeM); stripe.position.set(0, 1.71, -0.07); rider.add(stripe);
  for (const s of [-1, 1]) {
    rider.add(between(new THREE.Vector3(s * 0.2, 1.38, 0.1), new THREE.Vector3(s * 0.2, 1.22, -0.22), 0.05, jacketM));
    rider.add(between(new THREE.Vector3(s * 0.2, 1.22, -0.22), new THREE.Vector3(s * 0.35, 1.02, -0.56), 0.045, jacketM));
    rider.add(between(new THREE.Vector3(s * 0.14, 0.94, 0.42), new THREE.Vector3(s * 0.27, 0.84, 0.0), 0.075, blackM));
    rider.add(between(new THREE.Vector3(s * 0.27, 0.84, 0.0), new THREE.Vector3(s * 0.28, 0.46, 0.2), 0.06, blackM));
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.24), blackM); boot.position.set(s * 0.29, 0.4, 0.14); rider.add(boot);
  }
}
// pillion: the future Mrs, holding on tight, scarf flying
const pinkJ = std({ color: "#d6457f", roughness: 0.6 }), pinkH = std({ color: "#f6c9da", metalness: 0.2, roughness: 0.25 });
const scarfM = bend(new THREE.MeshStandardMaterial({ color: "#ff7aa8", side: THREE.DoubleSide, roughness: 0.7, emissive: "#ff3d7f", emissiveIntensity: 0.25 }));
const pillion = new THREE.Group(); rider.add(pillion);
{
  const tor = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.3, 6, 14), pinkJ); tor.position.set(0, 1.14, 0.72); tor.rotation.x = -0.3; tor.scale.set(1.15, 1, 0.9); pillion.add(tor);
  const hm = new THREE.Mesh(new THREE.SphereGeometry(0.15, 18, 12), pinkH); hm.position.set(0, 1.46, 0.66); hm.scale.set(0.95, 1, 1.1); pillion.add(hm);
  for (const s of [-1, 1]) {
    pillion.add(between(new THREE.Vector3(s * 0.19, 1.27, 0.66), new THREE.Vector3(s * 0.17, 1.04, 0.3), 0.042, pinkJ));
    pillion.add(between(new THREE.Vector3(s * 0.15, 0.92, 0.82), new THREE.Vector3(s * 0.27, 0.84, 0.4), 0.065, blackM));
    pillion.add(between(new THREE.Vector3(s * 0.27, 0.84, 0.4), new THREE.Vector3(s * 0.28, 0.46, 0.52), 0.055, blackM));
  }
}
const scarfGeo = new THREE.PlaneGeometry(0.13, 1.4, 1, 12); scarfGeo.rotateX(-Math.PI / 2); scarfGeo.translate(0, 0, 0.7);
const scarfBase = Float32Array.from(scarfGeo.attributes.position.array);
const scarf = new THREE.Mesh(scarfGeo, scarfM); scarf.position.set(0, 1.3, 0.72); scarf.frustumCulled = false; pillion.add(scarf);
let steerAng = 0;
function updateScarf(t, v) {
  const f = clamp(v / 40, 0.05, 1), p = scarfGeo.attributes.position;
  for (let i = 0; i < p.count; i++) { const z = (scarfBase[i * 3 + 2] - 0.7) / 1.4; p.setXYZ(i, scarfBase[i * 3] + Math.sin(t * 11 + z * 6) * 0.09 * z * f, scarfBase[i * 3 + 1] + (Math.sin(t * 14 + z * 7) * 0.06 + 0.1) * z * f, 0.7 + (scarfBase[i * 3 + 2] - 0.7) * (0.35 + 0.65 * f)); }
  p.needsUpdate = true;
}
const bikeShadow = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 3.4).rotateX(-Math.PI / 2), shadowMat); bikeShadow.position.y = 0.03; bike.add(bikeShadow);
const headlight = new THREE.SpotLight("#fff1d0", 500, 90, 0.5, 0.85, 2); headlight.position.set(0, 3.2, -5.5); headlight.target.position.set(0, 0, -28); bike.add(headlight, headlight.target);
const beamPool = new THREE.Mesh(new THREE.PlaneGeometry(9, 24).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ map: radial([[0, "rgba(255,240,200,.55)"], [0.5, "rgba(255,230,170,.18)"], [1, "rgba(255,220,150,0)"]]), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.3 }));
beamPool.position.set(0, 0.04, -12); bike.add(beamPool);

/* ------------------------------------------------------------------ wind streaks + sparks */
const streaks = (() => {
  const N = 90, m = instanced(new THREE.BoxGeometry(0.025, 0.025, 1), new THREE.MeshBasicMaterial({ color: "#dfe9ff", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }), N);
  const data = Array.from({ length: N }, () => ({ a: rnd(0, TAU), r: rnd(1.4, 7), y: rnd(0.2, 5), z: rnd(-90, 10) }));
  return { m, data, N };
})();
const sparkGeo = new THREE.BufferGeometry(); const SP = 80;
sparkGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SP * 3), 3));
const sparkMat = new THREE.PointsMaterial({ color: "#ffb347", size: 0.12, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 });
const sparks = new THREE.Points(sparkGeo, sparkMat); sparks.frustumCulled = false; scene.add(sparks);
const sparkV = Array.from({ length: SP }, () => new THREE.Vector3());

/* ------------------------------------------------------------------ post FX */
let composer = null, bloom = null, fx = null;
if (!LITE) {
composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.55, 0.6, 0.82);
composer.addPass(bloom);
fx = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uSpeed: { value: 0 }, uFlash: { value: 0 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uSpeed; uniform float uFlash; varying vec2 vUv;
    void main(){
      vec2 d=vUv-0.5; float r=length(d); float s=uSpeed*0.085*smoothstep(0.12,0.8,r); vec3 col=vec3(0.0);
      for(int i=0;i<5;i++){ float k=float(i)/4.0; vec2 uv=vUv-d*s*k; float ab=0.006*uSpeed*r;
        col+=vec3(texture2D(tDiffuse,uv+d*ab).r,texture2D(tDiffuse,uv).g,texture2D(tDiffuse,uv-d*ab).b); }
      col/=5.0; col*=1.0-0.5*smoothstep(0.3,0.95,r*1.25);
      col+=uFlash*vec3(1.0,0.45,0.2); gl_FragColor=vec4(col,1.0); }`,
});
composer.addPass(fx); composer.addPass(new OutputPass());
}
const render3d = () => (LITE ? renderer.render(scene, camera) : composer.render());
const setPR = () => { renderer.setPixelRatio(pr); if (composer) { composer.setPixelRatio(pr); composer.setSize(innerWidth, innerHeight); } };

/* ------------------------------------------------------------------ audio */
const audio = { ctx: null, on: true };
function audioInit() {
  if (audio.ctx) return;
  const ctx = (audio.ctx = new (window.AudioContext || window.webkitAudioContext)());
  const master = (audio.master = ctx.createGain()); master.gain.value = audio.on ? 0.6 : 0;
  const comp = (audio.comp = ctx.createDynamicsCompressor()); comp.threshold.value = -16; comp.knee.value = 20; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.2;
  master.connect(comp); comp.connect(ctx.destination);
  { // a small generated room/street reverb
    const len = Math.floor(ctx.sampleRate * 1.3), ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
    const conv = ctx.createConvolver(); conv.buffer = ir; const wet = ctx.createGain(); wet.gain.value = 0.16; master.connect(wet); wet.connect(conv); conv.connect(comp);
  }
  const lp = (audio.lp = ctx.createBiquadFilter()); lp.type = "lowpass"; lp.frequency.value = 600; lp.Q.value = 2;
  const eg = (audio.eg = ctx.createGain()); eg.gain.value = 0.0; lp.connect(eg); eg.connect(master);
  audio.o1 = ctx.createOscillator(); audio.o1.type = "sawtooth"; audio.o2 = ctx.createOscillator(); audio.o2.type = "square";
  audio.o3 = ctx.createOscillator(); audio.o3.type = "triangle";
  const g2 = ctx.createGain(); g2.gain.value = 0.5; const g3 = ctx.createGain(); g3.gain.value = 0.7;
  audio.o1.connect(lp); audio.o2.connect(g2).connect(lp); audio.o3.connect(g3).connect(lp);
  [audio.o1, audio.o2, audio.o3].forEach((o) => o.start());
  const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  audio.noise = nb;
  const wn = ctx.createBufferSource(); wn.buffer = nb; wn.loop = true; const wf = (audio.wf = ctx.createBiquadFilter()); wf.type = "bandpass"; wf.frequency.value = 900; wf.Q.value = 0.6;
  const wg = (audio.wg = ctx.createGain()); wg.gain.value = 0; wn.connect(wf).connect(wg).connect(master); wn.start();
  { // distant city bed + tyre hum
    const cn = ctx.createBufferSource(); cn.buffer = nb; cn.loop = true; const cf = ctx.createBiquadFilter(); cf.type = "bandpass"; cf.frequency.value = 160; cf.Q.value = 0.5;
    const cg = ctx.createGain(); cg.gain.value = 0.05; cn.connect(cf).connect(cg).connect(master); cn.start();
    const tn = ctx.createBufferSource(); tn.buffer = nb; tn.loop = true; const tf = (audio.tf = ctx.createBiquadFilter()); tf.type = "bandpass"; tf.frequency.value = 220; tf.Q.value = 1.2;
    const tg = (audio.tg = ctx.createGain()); tg.gain.value = 0; tn.connect(tf).connect(tg).connect(master); tn.start();
  }
  { const rn = ctx.createBufferSource(); rn.buffer = nb; rn.loop = true; const rf = ctx.createBiquadFilter(); rf.type = "highpass"; rf.frequency.value = 2400; const rg = (audio.rg = ctx.createGain()); rg.gain.value = 0; rn.connect(rf).connect(rg).connect(master); rn.start(); }
  // sampled engine: four seamless loops (idle .. redline) cross-faded by RPM
  Promise.all([0, 1, 2, 3].map(async (i) => ctx.decodeAudioData(await (await fetch("assets/audio/eng_" + i + ".wav")).arrayBuffer()))).then((bufs) => {
    const bus = ctx.createGain(); bus.gain.value = 1.0; bus.connect(master); const anchors = [1900, 4200, 7000, 10000];
    audio.eng = bufs.map((b, i) => { const src = ctx.createBufferSource(); src.buffer = b; src.loop = true; const g = ctx.createGain(); g.gain.value = 0; src.connect(g).connect(bus); src.start(); return { src, g, rpm: anchors[i] }; });
    audio.eg.gain.value = 0; audio.samples = true;
  }).catch(() => {});
}
const GEARS = [0, 9, 17, 26, 37, 50, 80];
function audioUpdate(v, throttle, nitro, crashed) {
  if (!audio.ctx) return;
  let g = 0; while (g < GEARS.length - 2 && v > GEARS[g + 1]) g++;
  const t = clamp((v - GEARS[g]) / (GEARS[g + 1] - GEARS[g]), 0, 1), rpm = lerp(0.28, 1, t) + throttle * 0.08 + nitro * 0.12;
  const f = 38 + rpm * 82, now = audio.ctx.currentTime;
  if (audio.samples) {
    const rr = 1500 + clamp((rpm - 0.28) / 0.82, 0, 1) * 8800, lvl = crashed ? 0 : 0.5 + throttle * 0.22 + nitro * 0.2;
    for (const e of audio.eng) { const w = clamp(1 - Math.abs(Math.log(rr / e.rpm)) / 0.62, 0, 1); e.g.gain.setTargetAtTime(Math.pow(w, 0.9) * lvl, now, 0.05); e.src.playbackRate.setTargetAtTime(clamp(rr / e.rpm, 0.55, 1.8), now, 0.05); }
    audio.tg.gain.setTargetAtTime(clamp(v / 60, 0, 1) * 0.06, now, 0.1); audio.tf.frequency.setTargetAtTime(160 + v * 9, now, 0.1);
    if (throttle < 0.1 && rpm > 0.62 && Math.random() < 0.05) crackle();
    audio.wg.gain.setTargetAtTime(clamp(v / 70, 0, 1) ** 2 * 0.45, now, 0.1); audio.wf.frequency.setTargetAtTime(500 + v * 22, now, 0.1);
    return;
  }
  audio.o1.frequency.setTargetAtTime(f, now, 0.04); audio.o2.frequency.setTargetAtTime(f * 0.5, now, 0.04); audio.o3.frequency.setTargetAtTime(f * 2, now, 0.04);
  audio.lp.frequency.setTargetAtTime(300 + rpm * 1300 + nitro * 800, now, 0.05);
  audio.eg.gain.setTargetAtTime(crashed ? 0.0 : 0.16 + throttle * 0.05 + nitro * 0.06, now, 0.08);
  audio.wg.gain.setTargetAtTime(clamp(v / 70, 0, 1) ** 2 * 0.5, now, 0.1); audio.wf.frequency.setTargetAtTime(500 + v * 22, now, 0.1);
}
function crackle() {
  const c = audio.ctx, now = c.currentTime, src = c.createBufferSource(); src.buffer = audio.noise; const f = c.createBiquadFilter(), g = c.createGain();
  f.type = "bandpass"; f.frequency.value = rnd(900, 2600); f.Q.value = 2; g.gain.setValueAtTime(rnd(0.2, 0.45), now); g.gain.exponentialRampToValueAtTime(0.001, now + rnd(0.03, 0.07));
  src.connect(f).connect(g).connect(audio.master); src.start(now, rnd(0, 1.5), 0.08);
}
function sfx(kind) {
  const c = audio.ctx; if (!c) return; const now = c.currentTime;
  const src = c.createBufferSource(); src.buffer = audio.noise; const f = c.createBiquadFilter(), gn = c.createGain(); src.connect(f).connect(gn).connect(audio.master);
  if (kind === "heart") { for (const [f, d] of [[880, 0], [1318, 0.09], [1760, 0.18]]) { const o = c.createOscillator(), og = c.createGain(); o.type = "sine"; o.frequency.value = f; og.gain.setValueAtTime(0.0001, now + d); og.gain.linearRampToValueAtTime(0.16, now + d + 0.02); og.gain.exponentialRampToValueAtTime(0.0001, now + d + 0.5); o.connect(og).connect(audio.master); o.start(now + d); o.stop(now + d + 0.55); } return; }
  if (kind === "pop") { f.type = "lowpass"; f.frequency.setValueAtTime(3000, now); f.frequency.exponentialRampToValueAtTime(300, now + 0.4); gn.gain.setValueAtTime(0.35, now); gn.gain.exponentialRampToValueAtTime(0.001, now + 0.45); src.start(now, rnd(0, 1), 0.5); return; }
  if (kind === "cheer") { f.type = "bandpass"; f.frequency.value = 1400; f.Q.value = 0.5; gn.gain.setValueAtTime(0.001, now); gn.gain.linearRampToValueAtTime(0.35, now + 0.6); gn.gain.exponentialRampToValueAtTime(0.001, now + 2.6); src.start(now, 0, 2.7); return; }
  if (kind === "close") { f.type = "bandpass"; f.Q.value = 1.4; f.frequency.setValueAtTime(500, now); f.frequency.exponentialRampToValueAtTime(3600, now + 0.35); gn.gain.setValueAtTime(0.001, now); gn.gain.exponentialRampToValueAtTime(0.5, now + 0.12); gn.gain.exponentialRampToValueAtTime(0.001, now + 0.45); src.start(now, rnd(0, 1), 0.5);
    const o = c.createOscillator(), og = c.createGain(); o.type = "sine"; o.frequency.setValueAtTime(660, now); o.frequency.exponentialRampToValueAtTime(990, now + 0.12); og.gain.setValueAtTime(0.12, now); og.gain.exponentialRampToValueAtTime(0.001, now + 0.22); o.connect(og).connect(audio.master); o.start(now); o.stop(now + 0.25); }
  if (kind === "nitro") { f.type = "highpass"; f.frequency.value = 1200; gn.gain.setValueAtTime(0.001, now); gn.gain.exponentialRampToValueAtTime(0.5, now + 0.08); gn.gain.exponentialRampToValueAtTime(0.001, now + 0.8); src.start(now, rnd(0, 1), 0.9); }
  if (kind === "crash") { f.type = "lowpass"; f.frequency.setValueAtTime(2400, now); f.frequency.exponentialRampToValueAtTime(120, now + 0.9); gn.gain.setValueAtTime(1.1, now); gn.gain.exponentialRampToValueAtTime(0.001, now + 1.1); src.start(now, 0, 1.2);
    const o = c.createOscillator(), og = c.createGain(); o.type = "sine"; o.frequency.setValueAtTime(110, now); o.frequency.exponentialRampToValueAtTime(30, now + 0.5); og.gain.setValueAtTime(1, now); og.gain.exponentialRampToValueAtTime(0.001, now + 0.6); o.connect(og).connect(audio.master); o.start(now); o.stop(now + 0.65); }
}

/* ------------------------------------------------------------------ game state */
const S = { mode: "gate", t: 0, it: 0, dist: 0, v: 20, vx: 0, x: 0, score: 0, close: 0, combo: 0, comboT: 0, nitro: 1, nitroOn: false, crashT: 0, crashDir: 1, crashes: 0, shield: 0,
  hearts: 0, timeScale: 1, spawnS: 60, heartS: 140, bend: new THREE.Vector2(), bendT: new THREE.Vector2(), bendTimer: 0, shake: 0, flash: 0, paused: false, endT: 0, shown: false };
const NOTES = CFGX.notes;
const vibe = (p) => { try { if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(p); } catch {} };
const keys = {}, touch = { dir: 0, brake: false, nitro: false, left: false, right: false };
const fxv = $("#fxv"), fxf = $("#fxf"), cssFx = { v: 0 };
const isTouch = matchMedia("(pointer:coarse)").matches || P.has("touch");
if (isTouch) document.body.classList.add("touch");
if (LITE) document.body.classList.add("lite");
const hud = { score: $("#score"), km: $("#km"), speed: $("#speed"), nitro: $("#nitro"), hearts: $("#hearts"), pop: $("#pop"), note: $("#note") };
const BOT = P.has("bot");

for (const el of document.querySelectorAll("[data-to]")) el.textContent = CFGX.to;
for (const el of document.querySelectorAll("[data-from]")) el.textContent = CFGX.from;
$("#placeName").textContent = CFGX.place;
document.title = `Ride To Us · for ${CFGX.to}`;
$("#msg").innerHTML = CFGX.message.map((m) => `<p>${m.replace(/[<>&]/g, "")}</p>`).join("");
if (CFGX.date) { $("#when").hidden = false; $("#when").textContent = `Our forever begins · ${CFGX.date}`; }

/* ------------------------------------------------------------------ hearts on the road */
const heartTex = canvasTex(128, 128, (g) => {
  g.translate(64, 62); g.shadowColor = "#ff2d6f"; g.shadowBlur = 26;
  const gr = g.createLinearGradient(0, -40, 0, 30); gr.addColorStop(0, "#ff9db5"); gr.addColorStop(1, "#ff2d6f");
  g.fillStyle = gr; g.beginPath(); g.moveTo(0, 30); g.bezierCurveTo(-60, -8, -36, -52, 0, -22); g.bezierCurveTo(36, -52, 60, -8, 0, 30); g.closePath(); g.fill();
  g.shadowBlur = 0; g.fillStyle = "rgba(255,255,255,.55)"; g.beginPath(); g.ellipse(-20, -22, 9, 5, -0.6, 0, TAU); g.fill();
});
const heartMat = bend(new THREE.MeshBasicMaterial({ map: heartTex, transparent: true, depthWrite: false }));
const heartGeo = new THREE.PlaneGeometry(1.7, 1.7);
const HEARTS = Array.from({ length: 8 }, () => { const m = new THREE.Mesh(heartGeo, heartMat); m.visible = false; scene.add(m); return { m, active: false, s: 0, x: 0, ph: rnd(0, 6) }; });
function updateHearts(dt) {
  if (S.mode === "play" && S.dist < GOAL - 260) {
    while (S.heartS < S.dist + AHEAD - 60 && S.heartS < GOAL - 220) {
      const h = HEARTS.find((q) => !q.active); if (!h) break;
      Object.assign(h, { active: true, s: S.heartS, x: pick(LANES) }); h.m.visible = true; S.heartS += rnd(55, 95);
    }
  }
  for (const h of HEARTS) {
    if (!h.active) continue;
    const z = -(h.s - S.dist);
    h.m.position.set(h.x, 1.15 + Math.sin(S.t * 3 + h.ph) * 0.18, z); const sc = 1 + Math.sin(S.t * 5 + h.ph) * 0.08; h.m.scale.set(sc, sc, 1);
    if (z > 14) { h.active = false; h.m.visible = false; continue; }
    if (S.mode === "play" && Math.abs(z) < 1.7 && Math.abs(h.x - S.x) < 1.15) collectHeart(h);
  }
}
function collectHeart(h) {
  h.active = false; h.m.visible = false; S.hearts++; S.score += 250; S.nitro = Math.min(1, S.nitro + 0.2); sfx("heart"); vibe(30); heartBurst(h.m.position); popup("+250 ♥", "");
  const n = S.hearts <= NOTES.length ? NOTES[S.hearts - 1] : null;
  if (n) showNote(n, S.hearts);
  hud.hearts.textContent = S.hearts;
}
function showNote(text, i) {
  hud.note.querySelector("small").textContent = `Love note ${i} of ${NOTES.length}`; hud.note.querySelector("p").textContent = text;
  hud.note.classList.remove("show"); void hud.note.offsetWidth; hud.note.classList.add("show");
  speakNote(text);
}
// cute girl voice-over for each love note (device text-to-speech; picks a female voice, raises the pitch)
let voiceF = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices(); if (!vs.length) return null;
  const f = (re, lang) => vs.find((v) => re.test(v.name) && (!lang || v.lang.toLowerCase().startsWith(lang)));
  return f(/female|heera|zira|samantha|veena|neerja|aria|jenny|google/i, "en-in") || vs.find((v) => v.lang.toLowerCase().startsWith("en-in")) || f(/female|samantha|zira|aria|jenny|karen|google uk english female/i, "en") || vs.find((v) => v.lang.toLowerCase().startsWith("en")) || vs[0];
}
function speakNote(text) {
  try {
    if (!("speechSynthesis" in window) || !audio.on || P.has("novoice")) return;
    speechSynthesis.cancel();
    voiceF = voiceF || pickVoice();
    const u = new SpeechSynthesisUtterance(text);
    if (voiceF) { u.voice = voiceF; u.lang = voiceF.lang; } else u.lang = "en-IN";
    u.pitch = 1.55; u.rate = 1.0; u.volume = 1;
    speechSynthesis.speak(u);
  } catch {}
}
try { if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => { voiceF = pickVoice(); }; } catch {}

/* ------------------------------------------------------------------ the marigold arch at the finish, and fireworks */
const arch = new THREE.Group(); scene.add(arch);
{
  const R = 7.6, H = 8.2, rows = 2, N = 76;
  const geo = new THREE.SphereGeometry(0.24, 8, 6);
  const gar = new THREE.InstancedMesh(geo, bend(new THREE.MeshBasicMaterial({ color: "#ffffff" })), N * rows + 70); gar.frustumCulled = false;
  const cols = ["#ff9f1c", "#ffc107", "#ff8a00", "#fff1c9", "#ff5d8f", "#ffb300"]; let k = 0; const c = new THREE.Color();
  for (let r = 0; r < rows; r++) for (let i = 0; i < N; i++) {
    const a = (i / (N - 1)) * Math.PI; setInst(gar, k, Math.cos(a) * (R + r * 0.18), 0.6 + Math.sin(a) * H + r * 0.1, r * 0.2 - 0.1, 1, 1, 1); gar.setColorAt(k++, c.set(cols[(i + r * 2) % cols.length]));
  }
  for (const s of [-1, 1]) for (let i = 0; i < 35; i++) { setInst(gar, k, s * (R + 0.05), 0.35 + i * 0.07, 0, 1, 1, 1); gar.setColorAt(k++, c.set(cols[i % cols.length])); }
  gar.count = k; arch.add(gar);
  const fair = new THREE.InstancedMesh(new THREE.SphereGeometry(0.09, 6, 5), bend(new THREE.MeshBasicMaterial({ color: "#fff2c8" })), 120); fair.frustumCulled = false;
  for (let i = 0; i < 120; i++) { const a = (i / 119) * Math.PI; setInst(fair, i, Math.cos(a) * (R - 0.45), 0.6 + Math.sin(a) * (H - 0.5), 0.15, 1, 1, 1); }
  arch.add(fair);
  const t = canvasTex(1024, 256, (g, w, h) => {
    g.fillStyle = "#4a0f2a"; g.fillRect(0, 0, w, h); g.strokeStyle = "#ffd9a0"; g.lineWidth = 6; g.strokeRect(12, 12, w - 24, h - 24);
    g.fillStyle = "#ffe9c4"; g.textAlign = "center"; g.textBaseline = "middle"; g.font = `600 96px Georgia, serif`; g.fillText("Welcome Home", w / 2, h * 0.4);
    g.font = `italic 500 54px Georgia, serif`; g.fillStyle = "#ff8fb1"; g.fillText(`${CFGX.to}  ♥  ${CFGX.from}`, w / 2, h * 0.74);
  });
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 2.15), bend(new THREE.MeshBasicMaterial({ map: t }))); banner.position.set(0, 5.6, 0.1); arch.add(banner);
  arch.visible = false;
}
const FW = 420, fwPos = new Float32Array(FW * 3), fwCol = new Float32Array(FW * 3), fwBase = new Float32Array(FW * 3), fwVel = new Float32Array(FW * 3), fwLife = new Float32Array(FW);
const fwGeo = new THREE.BufferGeometry(); fwGeo.setAttribute("position", new THREE.BufferAttribute(fwPos, 3)); fwGeo.setAttribute("color", new THREE.BufferAttribute(fwCol, 3));
const fwPts = new THREE.Points(fwGeo, new THREE.PointsMaterial({ size: 0.55, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); fwPts.frustumCulled = false; scene.add(fwPts);
let fwCursor = 0, fwTimer = 0; const FWC = ["#ffd27a", "#ff5d8f", "#fff1c9", "#ff9f1c", "#8fd3ff"];
function burst(cx, cy, cz) {
  const col = new THREE.Color(pick(FWC));
  for (let n = 0; n < 80; n++) {
    const i = fwCursor++ % FW, th = rnd(0, TAU), ph = Math.acos(rnd(-1, 1)), sp = rnd(7, 15);
    fwPos.set([cx, cy, cz], i * 3); fwVel.set([Math.sin(ph) * Math.cos(th) * sp, Math.cos(ph) * sp, Math.sin(ph) * Math.sin(th) * sp * 0.6], i * 3); fwBase.set([col.r, col.g, col.b], i * 3); fwLife[i] = 1;
  }
  sfx("pop");
}
function updateFireworks(dt, active) {
  if (active) { fwTimer -= dt; if (fwTimer <= 0) { fwTimer = rnd(0.35, 0.9); const az = -(GOAL - S.dist); burst(rnd(-16, 16), rnd(14, 26), az - rnd(14, 34)); } }
  for (let i = 0; i < FW; i++) {
    const l = fwLife[i]; if (l <= 0) { fwCol[i * 3] = fwCol[i * 3 + 1] = fwCol[i * 3 + 2] = 0; continue; }
    fwVel[i * 3 + 1] -= 7 * dt; for (let a = 0; a < 3; a++) { fwVel[i * 3 + a] *= 0.99; fwPos[i * 3 + a] += fwVel[i * 3 + a] * dt; fwCol[i * 3 + a] = fwBase[i * 3 + a] * l * l; }
    fwLife[i] = l - dt * 0.6;
  }
  fwGeo.attributes.position.needsUpdate = true; fwGeo.attributes.color.needsUpdate = true;
}

/* ------------------------------------------------------------------ music: a soft pad and arpeggio, so the ride has a mood */
const music = { gain: null, out: null, timer: 0, step: 0 };
const CH = [[261.63, 329.63, 392, 493.88], [220, 261.63, 329.63, 392], [174.61, 220, 261.63, 329.63], [196, 246.94, 293.66, 392]];
function musicStart() {
  if (!audio.ctx || music.gain) return; const c = audio.ctx;
  music.gain = c.createGain(); music.gain.gain.value = 0; music.gain.connect(audio.master);
  music.out = c.createBiquadFilter(); music.out.type = "lowpass"; music.out.frequency.value = 2200; music.out.connect(music.gain);
  chord(); music.timer = setInterval(chord, 4200);
}
function chord() {
  const c = audio.ctx, now = c.currentTime, ch = CH[music.step++ % 4];
  ch.forEach((f, i) => {
    for (const [type, mul, vol] of [["triangle", i ? 1 : 0.5, 0.07], ["sine", 2, 0.03]]) {
      const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.value = f * mul; o.detune.value = rnd(-6, 6);
      g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(vol, now + 1.3); g.gain.linearRampToValueAtTime(vol * 0.8, now + 3.2); g.gain.linearRampToValueAtTime(0.0001, now + 5.2);
      o.connect(g).connect(music.out); o.start(now); o.stop(now + 5.4);
    }
  });
  for (let k = 0; k < 8; k++) {
    const t0 = now + k * 0.52, o = c.createOscillator(), g = c.createGain(); o.type = "sine"; o.frequency.value = ch[[0, 2, 1, 3, 2, 3, 1, 2][k]] * 2;
    g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.06, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.1);
    o.connect(g).connect(music.out); o.start(t0); o.stop(t0 + 1.2);
  }
}
function musicLevel() {
  if (!music.gain) return;
  const lv = { gate: 0.5, intro: 0.9, menu: 0.6, play: 0.38, crash: 0.25, end: 1.0 }[S.mode] ?? 0.4;
  music.gain.gain.setTargetAtTime(lv, audio.ctx.currentTime, 0.7);
}

/* ------------------------------------------------------------------ flow */
const overlays = ["#gate", "#intro", "#start", "#final"];
function showOnly(id) { for (const k of overlays) $(k).hidden = k !== id; }
const INTRO = [[0.9, 4.4, "Every ride has a destination."], [5.0, 8.8, "Mine has always been wherever you are."], [9.4, 13.4, `${CFGX.to}, this one is for you.`]];
const INTRO_END = 14.2;
function begin() {
  try { if (isTouch) { const f = !document.fullscreenElement ? document.documentElement.requestFullscreen?.({ navigationUI: "hide" }) : null; Promise.resolve(f).then(() => screen.orientation?.lock?.("landscape")).catch(() => {}); } } catch {}
  try { navigator.wakeLock?.request("screen").catch(() => {}); } catch {}
  audioInit(); if (audio.ctx.state === "suspended") audio.ctx.resume(); musicStart();
  const g = $("#gate"); g.classList.add("out"); setTimeout(() => { g.hidden = true; }, 1900);
  S.mode = "intro"; S.it = 0; $("#intro").hidden = false;
}
function skipIntro() { if (S.mode === "intro") S.it = Math.max(S.it, INTRO_END); }
function toMenu() { S.mode = "menu"; $("#introLine").classList.remove("on"); showOnly("#start"); $("#go").focus({ preventScroll: true }); }
function resetRun() {
  Object.assign(S, { mode: "play", t: 0, dist: 0, v: 22, vx: 0, x: 0, score: 0, close: 0, combo: 0, comboT: 0, nitro: 1, crashT: 0, crashes: 0, shield: 0, hearts: 0, timeScale: 1, spawnS: 90, heartS: 140, flash: 0, endT: 0, shown: false });
  for (const p of pool) { p.active = false; p.g.visible = false; } for (const h of HEARTS) { h.active = false; h.m.visible = false; }
  fwLife.fill(0); hud.hearts.textContent = 0;
  bike.rotation.set(0, 0, 0); bike.position.set(0, 0, 0); lean.rotation.set(0, 0, 0); lean.position.set(0, 0, 0); bike.visible = true; sparkMat.opacity = 0;
}
function startGame() {
  audioInit(); if (audio.ctx.state === "suspended") audio.ctx.resume(); musicStart();
  resetRun(); S.t = +(P.get("t") || 0); showOnly(null); $("#hud").hidden = false; $("#touch").hidden = !isTouch;
}
function crash() {
  if (S.mode !== "play") return;
  S.mode = "crash"; S.crashT = 0; S.crashes++; S.crashDir = S.vx >= 0 ? 1 : -1; S.shake = 1; S.flash = 0.6; S.combo = 0; sfx("crash"); vibe([60, 40, 90]);
  const a = sparkGeo.attributes.position; for (let i = 0; i < SP; i++) { sparkV[i].set(rnd(-3, 3), rnd(1, 5), rnd(-6, 2)); a.setXYZ(i, S.x, 0.3, 0); } sparkMat.opacity = 1;
  popup("Hold on tight!", "");
}
function resumeAfterCrash() {
  S.mode = "play"; S.shield = 2.6; S.v = Math.max(S.v, 16);
  for (const p of pool) if (p.active && Math.abs(p.s - S.dist) < 22) { p.active = false; p.g.visible = false; }
}
function startEnd() {
  S.mode = "end"; S.endT = 0; S.shown = false; S.nitroOn = false; hud.nitro.classList.remove("on"); sfx("cheer");
}
function showFinal() {
  S.shown = true; $("#hud").hidden = true; $("#touch").hidden = true;
  const m = Math.floor(S.t / 60), s = Math.floor(S.t % 60);
  $("#f-time").textContent = `${m}:${String(s).padStart(2, "0")}`; $("#f-notes").textContent = `${Math.min(S.hearts, NOTES.length)}/${NOTES.length}`; $("#f-close").textContent = S.close; $("#f-wob").textContent = S.crashes;
  showOnly("#final"); $("#again").focus({ preventScroll: true });
}
function popup(text, sub) {
  hud.pop.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ""}`; hud.pop.classList.remove("show"); void hud.pop.offsetWidth; hud.pop.classList.add("show");
}

/* ------------------------------------------------------------------ traffic */
function spawnRow(diff) {
  const lanesFree = [0, 1, 2].filter((l) => !pool.some((p) => p.active && Math.abs(p.lane - l) < 0.5 && Math.abs(p.s - S.spawnS) < 45));
  if (lanesFree.length < 2) return;
  const n = Math.random() < 0.25 + diff * 0.35 && lanesFree.length > 1 ? 2 : 1;
  for (let k = 0; k < n; k++) {
    const l = lanesFree.splice((Math.random() * lanesFree.length) | 0, 1)[0];
    const types = Object.entries(TYPES).flatMap(([t, d]) => Array(Math.round(d.w * 2)).fill(t));
    const type = pick(types), cand = pool.filter((p) => !p.active && p.type === type); if (!cand.length) continue;
    const p = cand[0], d = TYPES[type];
    Object.assign(p, { active: true, s: S.spawnS + rnd(0, 18), lane: l, x: LANES[l], v: rnd(d.v[0], d.v[1]), near: false, blink: 0, change: rnd(4, 11) });
    p.g.visible = true;
  }
}
function updateTraffic(dt, diff) {
  const dist = S.dist;
  if (S.mode === "play" && S.spawnS < GOAL - 140) while (S.spawnS < dist + AHEAD - 20 && S.spawnS < GOAL - 140) { S.spawnS += lerp(40, 22, diff) * rnd(0.8, 1.3); spawnRow(diff); }
  for (const p of pool) {
    if (!p.active) continue;
    for (const q of pool) if (q !== p && q.active && Math.abs(q.x - p.x) < 1.8 && q.s > p.s && q.s - p.s < (q.len + p.len) / 2 + 9 && q.v < p.v) p.v = q.v;
    if (p.s > GOAL - 70) p.v = Math.min(p.v + 28 * dt, 70);       // traffic clears the road before the arch
    p.s += p.v * dt;
    if (p.type !== "lorry" && p.type !== "bus" && p.s < GOAL - 120) {
      p.change -= dt;
      if (p.change < 0.9 && p.change > 0) p.blink += dt * 9;
      if (p.change <= 0) {
        const nl = clamp(p.lane + (Math.random() < 0.5 ? -1 : 1), 0, 2);
        const blocked = pool.some((q) => q !== p && q.active && Math.abs(q.x - LANES[nl]) < 1.5 && Math.abs(q.s - p.s) < (q.len + p.len) / 2 + 7);
        if (!blocked) p.lane = nl; p.change = rnd(5, 12); p.blink = 0;
      }
    }
    p.x = damp(p.x, LANES[p.lane], 2.2, dt);
    p.amber.color.set(p.change < 0.9 && p.change > 0 && Math.sin(p.blink) > 0 ? "#ff9d00" : "#331a00");
    const z = -(p.s - dist); p.g.position.set(p.x, 0, z);
    if (z > BEHIND + 14 || z < -(AHEAD + 60)) { p.active = false; p.g.visible = false; }
  }
}
function collide() {
  if (S.mode !== "play" || S.shield > 0 || S.dist > GOAL - 150) return;
  for (const p of pool) {
    if (!p.active) continue;
    const dz = p.s - S.dist, half = p.len / 2 + 1.0;
    if (Math.abs(dz) > half) continue;
    const gap = Math.abs(p.x - S.x) - (p.w / 2 + 0.38);
    if (gap < 0) { crash(); return; }
    if (!p.near && gap < 0.8 && S.v - p.v > 3) {
      p.near = true; S.close++; S.combo = Math.min(S.combo + 1, 9); S.comboT = 3.2;
      const pts = 100 * S.combo * (S.nitroOn ? 2 : 1); S.score += pts; S.nitro = Math.min(1, S.nitro + 0.14);
      popup(S.combo > 1 ? `CLOSE CALL ×${S.combo}` : "CLOSE CALL", `+${pts}`); sfx("close"); S.shake = Math.max(S.shake, 0.35);
    }
  }
}

/* ------------------------------------------------------------------ input */
addEventListener("keydown", (e) => {
  keys[e.code] = true;
  if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  if (e.code === "Enter" || e.code === "Space") {
    if (S.mode === "gate") begin(); else if (S.mode === "intro") skipIntro(); else if (S.mode === "menu") startGame(); else if (S.mode === "end" && S.shown) startGame();
  }
  if (e.code === "Escape" && (S.mode === "play" || S.mode === "crash")) setPaused(!S.paused);
  if (e.code === "KeyM") toggleMute();
});
addEventListener("keyup", (e) => { keys[e.code] = false; });
$("#begin").addEventListener("click", begin); $("#go").addEventListener("click", startGame); $("#again").addEventListener("click", startGame); $("#skip").addEventListener("click", skipIntro);
addEventListener("pointerdown", () => { if (S.mode === "intro") skipIntro(); });
function toggleMute() { audio.on = !audio.on; $("#mute").classList.toggle("off", !audio.on); if (audio.master) audio.master.gain.value = audio.on ? 0.55 : 0; }
$("#mute").addEventListener("click", toggleMute); $("#mute").style.pointerEvents = "auto";
function setPaused(p) { S.paused = p; $("#paused").hidden = !p; if (audio.ctx) p ? audio.ctx.suspend() : audio.ctx.resume(); }
document.addEventListener("visibilitychange", () => { if (document.hidden && S.mode === "play") setPaused(true); });
for (const z of document.querySelectorAll(".zone")) {
  const d = +z.dataset.d;
  z.addEventListener("pointerdown", (e) => { touch.dir = d; z.setPointerCapture(e.pointerId); });
  z.addEventListener("pointerup", () => { if (touch.dir === d) touch.dir = 0; }); z.addEventListener("pointercancel", () => { touch.dir = 0; });
}
for (const b of document.querySelectorAll(".tb")) {
  b.addEventListener("pointerdown", (e) => { touch[b.dataset.k] = true; b.setPointerCapture(e.pointerId); });
  b.addEventListener("pointerup", () => { touch[b.dataset.k] = false; }); b.addEventListener("pointercancel", () => { touch[b.dataset.k] = false; });
}
function botSteer() {
  let best = 0, bestScore = -1;
  for (let l = 0; l < 3; l++) {
    let clear = 140; for (const p of pool) if (p.active && Math.abs(p.x - LANES[l]) < 1.8) { const d = p.s - p.len / 2 - S.dist - 1.5; if (d > -p.len - 2 && d < clear) clear = d; }
    let heart = 0; for (const h of HEARTS) if (h.active && Math.abs(h.x - LANES[l]) < 1 && h.s - S.dist > 0 && h.s - S.dist < 70) heart = 25;
    const sc = clear + heart - Math.abs(LANES[l] - S.x) * 4; if (sc > bestScore) { bestScore = sc; best = l; }
  }
  return clamp((LANES[best] - S.x) * 0.9, -1, 1);
}

/* ------------------------------------------------------------------ main loop */
const clock = new THREE.Timer(); let frames = 0, accT = 0;
const camPos = new THREE.Vector3(0, 2, 6), tmpV = new THREE.Vector3(), tmpL = new THREE.Vector3();
const FOG_DUSK = new THREE.Color("#e39a78"), FOG_NIGHT = new THREE.Color("#0c1230"), MTN_DUSK = new THREE.Color("#3d3050"), MTN_NIGHT = new THREE.Color("#0a0e24");
const INTRO_KEYS = [[0, [4.6, 0.85, 6.5], [0, 0.8, -3], 46], [4.6, [-3.4, 0.95, -5.5], [0, 0.95, 0], 42], [9.4, [2.6, 5.5, 10], [0, 0.5, -14], 55], [INTRO_END, [0, 1.85, 4.9], [0, 1.15, -9], 60]];
function introCam(it, pos, look) {
  let i = 0; while (i < INTRO_KEYS.length - 2 && it > INTRO_KEYS[i + 1][0]) i++;
  const a = INTRO_KEYS[i], b = INTRO_KEYS[i + 1], t = smooth(0, 1, (it - a[0]) / (b[0] - a[0]));
  pos.set(lerp(a[1][0], b[1][0], t), lerp(a[1][1], b[1][1], t), lerp(a[1][2], b[1][2], t)); look.set(lerp(a[2][0], b[2][0], t), lerp(a[2][1], b[2][1], t), lerp(a[2][2], b[2][2], t));
  return lerp(a[3], b[3], t);
}
const introEl = $("#introLine");

function frame() {
  requestAnimationFrame(frame);
  clock.update(); let dt = Math.min(clock.getDelta(), 0.05);
  if (S.paused) { render3d(); return; }
  const raw = dt; dt *= S.timeScale; S.t += dt;
  const mode = S.mode, scene3d = mode === "gate" || mode === "intro" || mode === "menu";

  /* intro script */
  if (mode === "intro") {
    S.it += raw;
    const cur = INTRO.find((l) => S.it >= l[0] && S.it < l[1]);
    if (cur) { if (introEl.textContent !== cur[2]) introEl.textContent = cur[2]; introEl.classList.add("on"); } else introEl.classList.remove("on");
    if (S.it >= INTRO_END) toMenu();
  }

  /* input */
  let axis = 0, push = 0, brake = false, wantNitro = false;
  const finale = mode === "play" && S.dist > GOAL - 170;
  if (mode === "play") {
    axis = (keys.ArrowRight || keys.KeyD ? 1 : 0) - (keys.ArrowLeft || keys.KeyA ? 1 : 0) + touch.dir + (touch.right ? 1 : 0) - (touch.left ? 1 : 0) + (TILT ? tiltAxis : 0); axis = clamp(axis, -1, 1);
    if (BOT) axis = botSteer();
    push = keys.ArrowUp || keys.KeyW ? 1 : 0; brake = !!(keys.ArrowDown || keys.KeyS || touch.brake);
    wantNitro = !!(keys.Space || keys.ShiftLeft || keys.ShiftRight || touch.nitro) || (BOT && S.nitro > 0.6);
    if (finale) { axis = clamp(-S.x * 0.6, -1, 1); wantNitro = false; push = 0; brake = false; }
  }
  const diff = clamp(S.t / 180, 0, 1), top = 24 + diff * 22;
  S.nitroOn = wantNitro && S.nitro > 0.02 && mode === "play";
  if (S.nitroOn) { if (!hud.nitro.classList.contains("on")) sfx("nitro"); S.nitro = Math.max(0, S.nitro - 0.3 * dt); } else S.nitro = Math.min(1, S.nitro + 0.035 * dt);
  hud.nitro.classList.toggle("on", S.nitroOn);

  let target = scene3d ? 20 : top + push * 9 - (brake ? 15 : 0) + (S.nitroOn ? 22 : 0);
  if (mode === "crash") target = 5;
  if (mode === "end") target = 0;
  if (finale) target = clamp((GOAL - 4.5 - S.dist) * 0.5, 0, top);
  const accel = S.nitroOn ? 30 : mode === "crash" ? 24 : mode === "end" ? 8 : 12;
  S.v = S.v + clamp(target - S.v, -accel * dt * (brake ? 1.6 : 1), accel * dt);
  if (mode === "end") S.v = Math.max(0, S.v - 6 * dt);

  /* lateral */
  const maxLat = lerp(9.5, 7, clamp(S.v / 60, 0, 1));
  S.vx = damp(S.vx, mode === "crash" || mode === "end" ? 0 : axis * maxLat, 9, dt);
  S.x += S.vx * dt;
  if (Math.abs(S.x) > X_LIMIT) { S.x = Math.sign(S.x) * X_LIMIT; S.vx *= 0.2; }
  if (scene3d) { S.x = Math.sin(S.t * 0.4) * 1.2; S.vx = Math.cos(S.t * 0.4) * 0.48; }
  if (mode === "end") S.x = damp(S.x, 0, 3, dt);

  S.dist += S.v * dt;
  if (mode === "play") {
    S.score += S.v * dt * 0.1 * (S.nitroOn ? 1.5 : 1);
    S.comboT -= dt; if (S.comboT <= 0) S.combo = 0; S.shield = Math.max(0, S.shield - dt);
    if (S.dist > GOAL - 6 && S.v < 2.5) startEnd();
  }
  if (mode === "crash") { S.crashT += raw; S.timeScale = lerp(0.4, 1, smooth(0.3, 1.1, S.crashT)); if (S.crashT > 1.3) resumeAfterCrash(); }
  if (mode === "end") { S.endT += raw; if (S.endT > 3.2 && !S.shown) showFinal(); }

  /* sky & light: dusk to night over the first ~85 s of a ride */
  const night = scene3d ? 0.12 : mode === "end" ? 1 : smooth(25, 85, S.t);
  fogColor.copy(FOG_DUSK).lerp(FOG_NIGHT, night); scene.fog.color.copy(fogColor); skyU.haze.value.copy(fogColor); skyU.n.value = night;
  ridge.material.color.copy(MTN_DUSK).lerp(MTN_NIGHT, night).lerp(fogColor, 0.3);
  sun.intensity = lerp(2.4, 0.1, night); hemi.intensity = lerp(0.9, 0.35, night); moon.intensity = night * 0.55; scene.environmentIntensity = lerp(0.6, 0.22, night);
  lampHeadMat.color.setScalar(lerp(0.35, 1.6, night)); poolMat.opacity = lerp(0.05, 0.8, night);
  paintMat.color.setScalar(lerp(0.85, 0.6, night)); renderer.toneMappingExposure = lerp(1.1, 1.0, night);
  headlight.intensity = lerp(90, 560, night); beamPool.material.opacity = lerp(0.08, 0.5, night);
  sky.position.copy(camera.position); ridge.position.set(camera.position.x, 0, camera.position.z);

  /* road bend (relaxes to a straight road for the finale) */
  S.bendTimer -= dt;
  if (S.bendTimer <= 0) { S.bendTimer = rnd(7, 13); S.bendT.set(rnd(-0.00085, 0.00085), rnd(-0.0006, 0.0003)); if (Math.random() < 0.3) S.bendT.x *= 0.15; }
  if (S.dist > GOAL - 450 || mode === "end") S.bendT.set(0, 0);
  S.bend.x = damp(S.bend.x, S.bendT.x, 0.45, dt); S.bend.y = damp(S.bend.y, S.bendT.y, 0.45, dt); bendU.value.copy(S.bend);

  /* world */
  paint.offset.y = mod(S.dist / PERIOD, 1);
  asphalt.offset.y = asphaltN.offset.y = mod(S.dist / ((AHEAD + BEHIND + 20) / 130), 1);
  _dist = S.dist; for (const f of spanStuff) f(S.dist, night, S, dt);
  updateTraffic(dt, diff); collide(); updateHearts(dt);
  const az = -(GOAL - S.dist); arch.position.set(0, 0, az); arch.visible = az > -(AHEAD + 20) && az < 30;
  updateFireworks(dt, mode === "end"); updateScarf(S.t, S.v);

  /* bike pose */
  bike.position.set(S.x, 0, 0);
  bike.visible = !(S.shield > 0 && mode === "play" && Math.floor(S.t * 12) % 2 === 0);
  if (mode !== "crash") {
    lean.rotation.z = damp(lean.rotation.z, clamp(-S.vx * 0.062, -0.55, 0.55), 12, dt);
    bike.rotation.y = damp(bike.rotation.y, -S.vx * 0.018, 8, dt); steerAng = damp(steerAng, -S.vx * 0.035, 10, dt); steerHook(steerAng);
    lean.rotation.x = damp(lean.rotation.x, S.nitroOn ? -0.07 : 0, 6, dt);
    rider.rotation.x = damp(rider.rotation.x, S.nitroOn ? -0.18 : 0, 6, dt); rider.position.z = damp(rider.position.z, S.nitroOn ? -0.1 : 0, 6, dt);
  } else {
    const k = Math.sin(clamp(S.crashT / 1.3, 0, 1) * Math.PI);      // a skid that rights itself
    lean.rotation.z = damp(lean.rotation.z, S.crashDir * -0.95 * k, 14, dt); bike.rotation.y = S.crashDir * -0.55 * k; bike.position.x = S.x + S.crashDir * k * 0.6;
    const pa = sparkGeo.attributes.position; for (let i = 0; i < SP; i++) { sparkV[i].y -= 14 * dt; pa.setXYZ(i, pa.getX(i) + sparkV[i].x * dt, Math.max(0.02, pa.getY(i) + sparkV[i].y * dt), pa.getZ(i) + (sparkV[i].z + S.v) * dt); }
    pa.needsUpdate = true; sparkMat.opacity = Math.max(0, 1 - S.crashT * 0.8);
  }
  const spin = (S.v * dt) / 0.34; spinHook(spin);
  const fl = S.nitroOn ? 1 : 0; flame.scale.z = damp(flame.scale.z, fl ? rnd(1.1, 1.6) : 0.001, 20, raw); flame2.scale.z = flame.scale.z * 0.55; flame.scale.x = flame.scale.y = fl ? rnd(0.9, 1.3) : 0.01; flame2.scale.x = flame2.scale.y = flame.scale.x * 0.5;

  /* wind streaks */
  const sv = clamp((S.v - 28) / 40, 0, 1); streaks.m.material.opacity = sv * 0.5;
  streaks.data.forEach((d, i) => {
    d.z += S.v * dt * 1.1; if (d.z > 12) { d.z = rnd(-110, -60); d.a = rnd(0, TAU); d.r = rnd(1.6, 7); d.y = rnd(0.3, 5); }
    setInst(streaks.m, i, S.x * 0.8 + Math.cos(d.a) * d.r, d.y, d.z, 1, 1, clamp(S.v * 0.05, 0.4, 4));
  }); streaks.m.instanceMatrix.needsUpdate = true;

  /* camera */
  const shakeAmp = S.shake * 0.12 + sv * 0.012 + (S.nitroOn ? 0.015 : 0); S.shake = Math.max(0, S.shake - raw * 1.8);
  let wantPos = tmpV, wantLook = tmpL, fov; const fpv = VIEW === "fp" && !!REAL.man && (mode === "play" || mode === "crash");
  if (mode === "intro") fov = introCam(S.it, wantPos, wantLook);
  else if (VIEW === "fp" && REAL.man && (mode === "play" || mode === "crash")) { wantPos.set(bike.position.x, 1.42, 0.12); wantLook.set(S.x * 0.9 + S.bend.x * 4200, 1.25 + S.bend.y * 1500, -20); fov = 72 + sv * 16 + (S.nitroOn ? 8 : 0); }
  else if (P.has("closecam")) { const cm = P.get("closecam"); if (cm === "2") wantPos.set(-1.4, 2.2, 3.0); else if (cm === "3") wantPos.set(0.01, 3.6, 0.8); else if (cm === "4") wantPos.set(5, 1.2, -5); else wantPos.set(2.6, 1.5, -0.6); wantLook.set(0, cm === "3" ? 0 : 0.95, cm === "4" ? -8 : 0.1); fov = 42; }
  else if (scene3d) { const a = S.t * 0.25; wantPos.set(Math.sin(a) * 3.6 + 1.4, 1.15 + Math.sin(a * 1.3) * 0.2, 3.3 + Math.cos(a) * 1.2); wantLook.set(S.x, 0.95, -1.5); fov = 52; }
  else if (mode === "end") { const a = S.endT * 0.18; wantPos.set(Math.sin(a) * 5.2 - 1.2, 2.0 + Math.sin(a * 0.8) * 0.5, 7.0 + Math.cos(a) * 1.6); wantLook.set(0, 3.2, -4); fov = 58; }
  else { wantPos.set(S.x * 0.72, 1.85 - sv * 0.22, 4.9 - sv * 0.3 + (S.nitroOn ? 0.7 : 0)); wantLook.set(S.x * 0.9 + S.bend.x * 4200, 1.15 + S.bend.y * 1500, -9); fov = 60 + sv * 20 + (S.nitroOn ? 9 : 0); }
  if (REAL.man) { const hide = fpv; REAL.man.g.visible = !hide; REAL.woman.g.visible = !hide; scarf.visible = !hide; }
  const portrait = innerWidth / innerHeight < 0.85 && !fpv;
  if (portrait && mode !== "intro") { const k = clamp((0.85 - innerWidth / innerHeight) * 2.6, 0, 1.2); if (scene3d) wantPos.z += 2.2 * k; else if (mode === "end") { wantPos.z += 3.5 * k; wantPos.y += 0.8 * k; } else { wantPos.z += 1.9 * k; wantPos.y += 0.5 * k; wantLook.z -= 2 * k; } fov = Math.min(fov + 13 * k, 82); }
  const follow = mode === "intro" || fpv ? 40 : scene3d ? 3 : mode === "end" ? 2.5 : 7;
  camPos.x = damp(camPos.x, wantPos.x, follow, raw); camPos.y = damp(camPos.y, wantPos.y, mode === "intro" || fpv ? 40 : 5, raw); camPos.z = damp(camPos.z, wantPos.z, mode === "intro" || fpv ? 40 : 5, raw);
  camera.position.set(camPos.x + (Math.random() - 0.5) * shakeAmp, camPos.y + (Math.random() - 0.5) * shakeAmp, camPos.z);
  camera.lookAt(wantLook.x, wantLook.y, wantLook.z); camera.rotation.z += -S.vx * 0.006 + (fpv ? lean.rotation.z * 0.3 : 0) + (Math.random() - 0.5) * shakeAmp * 0.04;
  camera.fov = damp(camera.fov, fov, mode === "intro" ? 20 : 4, raw); camera.updateProjectionMatrix();

  /* post */
  const spd = clamp((S.v - 26) / 40, 0, 1) * 0.9 + (S.nitroOn ? 0.5 : 0); S.flash = Math.max(0, S.flash - raw * 2.2);
  if (fx) { fx.uniforms.uSpeed.value = damp(fx.uniforms.uSpeed.value, spd, 5, raw); fx.uniforms.uFlash.value = S.flash * 0.6; bloom.strength = lerp(0.5, 0.85, night) + (mode === "end" ? 0.2 : 0); }
  else { cssFx.v = damp(cssFx.v, spd, 5, raw); fxv.style.opacity = (0.35 + cssFx.v * 0.55).toFixed(3); fxf.style.opacity = (S.flash * 0.6).toFixed(3); }

  /* HUD */
  if (!scene3d) {
    hud.score.textContent = Math.floor(S.score).toLocaleString("en-IN"); hud.km.textContent = Math.max(0, (GOAL - S.dist) / 1000).toFixed(1);
    hud.speed.textContent = Math.round(S.v * 3.6); hud.nitro.style.transform = `scaleX(${S.nitro.toFixed(3)})`;
  }
  audioUpdate(S.v, push + (mode === "play" ? 0.3 : 0), S.nitroOn ? 1 : 0, false); musicLevel();
  if (FXREADY) { updateHeartFx(raw); updateRain(raw); }

  render3d();

  /* adaptive resolution: protect the frame rate on weaker GPUs */
  frames++; accT += raw;
  if (accT > 2) {
    const fps = frames / accT; window.__fps = Math.round(fps);
    const minPr = LITE ? 0.85 : 0.7, maxPr = LITE ? MAXPR : Math.min(MAXPR, 1.5);
    if (fps < (LITE ? 46 : 42) && pr > minPr) { pr = Math.max(minPr, pr - 0.15); setPR(); }
    else if (fps > 57 && pr < maxPr - 0.01) { pr = Math.min(maxPr, pr + 0.1); setPR(); }
    frames = 0; accT = 0;
  }
}
function resize() {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight, false); setPR(); bloom?.resolution.set(innerWidth / 2, innerHeight / 2);
}
addEventListener("resize", resize); resize();
window.__game = S; window.__r = renderer; window.__start = startGame; window.__goal = (m) => { S.dist = GOAL - m; };
if (P.has("play") || BOT) { $("#gate").hidden = true; startGame(); }
else if (P.has("intro")) { $("#gate").hidden = true; S.mode = "intro"; S.it = 0; $("#intro").hidden = false; }
frame();

/* ---- swap the placeholder bike + people for the real models as soon as they have loaded (and when the garage changes the bike) ---- */
function mountRig() {
  if (mounting) return; mounting = true;
  return loadRig({ bend, bikeUrl: "assets/models/" + bikeName + ".glb", manUrl: "assets/models/man.glb", womanUrl: "assets/models/woman.glb" }).then((r) => {
    if (REAL.group) lean.remove(REAL.group);
    for (const c of [...lean.children]) if (c !== flame && c !== flame2 && c !== rider && c !== REAL.group && c !== pillion && c !== r.group) c.visible = false;
    rider.visible = false; pillion.visible = true;
    steerHook = r.steer; spinHook = r.spin;
    lean.add(r.group);
    if (pillion.parent === rider) { rider.remove(pillion); lean.add(pillion); pillion.children.slice().forEach((c) => { if (c !== scarf) pillion.remove(c); }); }
    scarf.position.set(r.neck.x, r.neck.y - 0.04, r.neck.z - 0.02);
    Object.assign(REAL, r); window.__real = r; if (bikeCol) r.setBikeColor(bikeCol);
  }).catch((e) => console.warn("real models failed, using placeholder", e)).finally(() => { mounting = false; });
}
mountRig();
/* ---- real roadside: trees, flowering shrubs, brick apartment blocks, utility poles, and real cars in the traffic ---- */
loadEnv(["oak-tree", "fan-palm", "acacia-tree", "flowering-shrub", "apartment-block-01", "apartment-block-02", "utility-pole"]).then((E) => {
  const phone = PHONE, glassMats = [];
  const kinds = [["oak-tree", 11], ["acacia-tree", 9.5], ["fan-palm", 12], ["oak-tree", 9]].filter((k) => E[k[0]]);
  if (kinds.length) {
    const T = phone ? 22 : 30, SPAN = T * 8.4, per = Math.ceil(T / kinds.length);
    const sets = kinds.map(([n, h]) => instance(scene, E[n], per, { height: h, bend, baseCenter: true }));
    const items = Array.from({ length: T }, (_, i) => ({ s: i * 8.4 + rnd(-1.5, 1.5), x: (i % 2 ? 1 : -1) * rnd(10.5, 17), sc: rnd(0.8, 1.25), ry: rnd(0, TAU), k: i % kinds.length, slot: Math.floor(i / kinds.length) }));
    spanStuff.push((dist) => { items.forEach((it) => sets[it.k].set(it.slot, it.x, 0, relZ(it.s, SPAN, dist), it.sc, it.ry)); sets.forEach((q) => q.update()); });
    PROC.t1.visible = PROC.t2.visible = false;
  }
  if (E["flowering-shrub"]) {
    const NB = phone ? 18 : 28, SB = NB * 14, sh = instance(scene, E["flowering-shrub"], NB, { height: 1.5, bend });
    const bi = Array.from({ length: NB }, (_, i) => ({ s: i * 14 + rnd(-2, 2), side: i % 2 ? 1 : -1, sc: rnd(0.9, 1.7), ry: rnd(0, TAU) }));
    spanStuff.push((dist) => { bi.forEach((b, i) => sh.set(i, b.side * 8.2, 0, relZ(b.s, SB, dist), b.sc, b.ry)); sh.update(); });
    PROC.bush.visible = false;
  }
  const apts = ["apartment-block-01", "apartment-block-02"].filter((n) => E[n]);
  if (apts.length) {
    const per = phone ? 4 : 6, SPAN = per * apts.length * 24;
    const sets = apts.map((n) => instance(scene, E[n], per, { width: 15, bend, onMaterial: (m) => { if (/Glass/i.test(m.name)) { m.emissive = new THREE.Color("#ffcf8a"); m.emissiveIntensity = 0; glassMats.push(m); } } }));
    const items = Array.from({ length: per * apts.length }, (_, i) => ({ s: i * 24 + rnd(-2, 2), side: i % 2 ? 1 : -1, x: rnd(22, 28), sc: rnd(0.95, 1.35), k: i % apts.length, slot: Math.floor(i / apts.length) }));
    spanStuff.push((dist, night) => { items.forEach((it) => sets[it.k].set(it.slot, it.side * it.x, 0, relZ(it.s, SPAN, dist), it.sc, it.side > 0 ? -Math.PI / 2 : Math.PI / 2)); sets.forEach((q) => q.update()); glassMats.forEach((m) => { m.emissiveIntensity = lerp(0.0, 0.9, night); }); });
    PROC.shops.visible = false;
  }
  if (E["utility-pole"]) {
    const NP = 14, SP = NP * 30, up = instance(scene, E["utility-pole"], NP, { height: 9, bend });
    spanStuff.push((dist) => { for (let i = 0; i < NP; i++) up.set(i, (i % 2 ? 1 : -1) * 9.2, 0, relZ(i * 30 + 9, SP, dist), 1, i % 2 ? Math.PI : 0); up.update(); });
  }
  console.warn("real roadside ready");
}).catch((e) => console.warn("real roadside failed", e));

/* ---- garage: bike, colour, camera view, tilt steering ---- */
addEventListener("deviceorientation", (e) => {
  if (!TILT || e.gamma == null) return;
  const ang = (screen.orientation && screen.orientation.angle) || 0;
  const t = ang === 90 ? -e.beta : ang === 270 || ang === -90 ? e.beta : e.gamma;
  tiltAxis = Math.abs(t) < 4 ? 0 : clamp(t / 20, -1, 1);
});
function syncGarage() {
  for (const b of document.querySelectorAll("[data-bike]")) b.setAttribute("aria-pressed", String(b.dataset.bike === bikeName));
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", String(b.dataset.view === VIEW));
  for (const b of document.querySelectorAll("[data-col]")) b.setAttribute("aria-pressed", String(b.dataset.col === bikeCol));
  const t = $("#tiltBtn"); t.setAttribute("aria-pressed", String(TILT)); t.textContent = "Tilt steer: " + (TILT ? "on" : "off");
}
for (const b of document.querySelectorAll("[data-bike]")) b.addEventListener("click", () => { if (b.dataset.bike === bikeName) return; bikeName = b.dataset.bike; LS.set("bike", bikeName); syncGarage(); mountRig(); });
for (const b of document.querySelectorAll("[data-col]")) b.addEventListener("click", () => { bikeCol = b.dataset.col; LS.set("col", bikeCol); REAL.setBikeColor?.(bikeCol); syncGarage(); });
for (const b of document.querySelectorAll("[data-view]")) b.addEventListener("click", () => { VIEW = b.dataset.view; LS.set("view", VIEW); syncGarage(); });
$("#tiltBtn").addEventListener("click", async () => {
  if (!TILT && typeof DeviceOrientationEvent !== "undefined" && DeviceOrientationEvent.requestPermission) { try { if ((await DeviceOrientationEvent.requestPermission()) !== "granted") return; } catch { return; } }
  TILT = !TILT; tiltAxis = 0; syncGarage();
});
function cycleView() { VIEW = VIEW === "fp" ? "chase" : "fp"; LS.set("view", VIEW); syncGarage(); }
$("#view").addEventListener("click", cycleView); $("#view").style.pointerEvents = "auto";
addEventListener("keydown", (e) => { if (e.code === "KeyC" && !e.repeat) cycleView(); });
syncGarage();

/* ---- phones: ride in landscape; if the phone is upright, ask to turn it and pause the ride ---- */
let rotatePaused = false;
function checkRotate() {
  if (!isTouch) return;
  const portrait = innerHeight > innerWidth * 1.05;
  if (portrait && (S.mode === "play" || S.mode === "crash") && !S.paused) { rotatePaused = true; setPaused(true); }
  else if (!portrait && rotatePaused) { rotatePaused = false; if (S.paused) setPaused(false); }
}
addEventListener("resize", checkRotate); addEventListener("orientationchange", () => setTimeout(checkRotate, 200));

/* ---- cute heart particles: a burst when you collect one, a gentle trail from the pillion ---- */
const heartTex2 = canvasTex(64, 64, (g) => { g.fillStyle = "#fff"; g.beginPath(); g.moveTo(32, 56); g.bezierCurveTo(4, 36, 4, 12, 20, 10); g.bezierCurveTo(28, 9, 32, 15, 32, 19); g.bezierCurveTo(32, 15, 36, 9, 44, 10); g.bezierCurveTo(60, 12, 60, 36, 32, 56); g.fill(); });
const HP = Array.from({ length: 48 }, () => { const m = new THREE.SpriteMaterial({ map: heartTex2, color: "#ff6fa5", transparent: true, depthWrite: false, opacity: 0 }); const sp = new THREE.Sprite(m); sp.visible = false; sp.frustumCulled = false; scene.add(sp); return { sp, life: 0, max: 1, vx: 0, vy: 0, vz: 0, size: 0.3 }; });
let hpI = 0;
function emitHeart(x, y, z, vx, vy, vz, life, size, color) {
  const p = HP[hpI++ % HP.length]; p.sp.position.set(x, y, z); p.vx = vx; p.vy = vy; p.vz = vz; p.life = p.max = life; p.size = size; p.sp.material.color.set(color || "#ff6fa5"); p.sp.visible = true; p.sp.scale.set(size, size, 1);
}
function heartBurst(pos) {
  for (let i = 0; i < 14; i++) { const a = (i / 14) * TAU + rnd(-0.2, 0.2), sp = rnd(1.4, 3.2); emitHeart(pos.x, pos.y, pos.z, Math.cos(a) * sp, rnd(0.8, 2.6) + Math.sin(a) * 0.8, rnd(-1.5, 0.5) , rnd(0.8, 1.2), rnd(0.22, 0.4), pick(["#ff6fa5", "#ff4d79", "#ffb3cd", "#ffd1e0"])); }
}
let trailT = 0;
function updateHeartFx(dt) {
  for (const p of HP) {
    if (p.life <= 0) continue; p.life -= dt; if (p.life <= 0) { p.sp.visible = false; continue; }
    const k = p.life / p.max; p.sp.position.x += p.vx * dt; p.sp.position.y += p.vy * dt; p.sp.position.z += (p.vz + S.v) * dt; p.vy *= 0.985; p.vx *= 0.985;
    p.sp.material.opacity = Math.min(1, k * 2.2) * 0.95; const sc = p.size * (0.7 + 0.5 * (1 - k)); p.sp.scale.set(sc, sc, 1);
  }
  if (S.mode === "play" && S.v > 8) { trailT -= dt; if (trailT <= 0) { trailT = rnd(0.28, 0.5); emitHeart(S.x + rnd(-0.12, 0.12), 1.35, 0.9, rnd(-0.15, 0.15), rnd(0.45, 0.8), 0, rnd(1.2, 1.8), rnd(0.14, 0.22), pick(["#ff9ec0", "#ffc2d6", "#ff7aa8"])); } }
}

/* ---- rain: streaks around the camera, a wet road, a soft rain bed in the audio ---- */
let RAIN = P.get("rain") === "1" || LS.get("rain", "0") === "1";
const RN = 520, rainPos = new Float32Array(RN * 6), rainSeed = Array.from({ length: RN }, () => ({ x: rnd(-16, 16), y: rnd(0, 15), z: rnd(-48, 6) }));
const rainGeo = new THREE.BufferGeometry(); rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPos, 3));
const rainMesh = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: "#c9d6e8", transparent: true, opacity: 0.38, depthWrite: false })); rainMesh.frustumCulled = false; rainMesh.visible = false; scene.add(rainMesh);
const roadDry = { r: roadMat.roughness, c: roadMat.color.clone() };
let rainK = 0;
function updateRain(dt) {
  rainK = damp(rainK, RAIN ? 1 : 0, 2, dt);
  rainMesh.visible = rainK > 0.02;
  roadMat.roughness = lerp(roadDry.r, 0.32, rainK); roadMat.color.copy(roadDry.c).multiplyScalar(lerp(1, 0.62, rainK));
  if (audio.rg) audio.rg.gain.setTargetAtTime(rainK * 0.16, audio.ctx.currentTime, 0.2);
  if (!rainMesh.visible) return;
  rainMesh.material.opacity = 0.38 * rainK;
  const cx = camera.position.x, v = S.v;
  for (let i = 0; i < RN; i++) {
    const d = rainSeed[i]; d.y -= 24 * dt; d.z += v * 0.55 * dt; if (d.y < 0 || d.z > 6) { d.y = 15 + rnd(0, 3); d.x = rnd(-16, 16); d.z = rnd(-48, -2); }
    const o = i * 6; rainPos[o] = cx + d.x; rainPos[o + 1] = d.y; rainPos[o + 2] = d.z; rainPos[o + 3] = cx + d.x; rainPos[o + 4] = d.y + 0.7; rainPos[o + 5] = d.z - 0.05 - v * 0.012;
  }
  rainGeo.attributes.position.needsUpdate = true;
}
function setRain(on) { RAIN = on; LS.set("rain", on ? "1" : "0"); syncGarage2(); }

/* ---- horn ---- */
function honk() {
  if (!audio.ctx || !audio.on) return; const c = audio.ctx, now = c.currentTime;
  for (const f of [392, 494]) { const o = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter(); o.type = "sawtooth"; o.frequency.value = f; lp.type = "lowpass"; lp.frequency.value = 1400;
    g.gain.setValueAtTime(0.001, now); g.gain.exponentialRampToValueAtTime(0.22, now + 0.02); g.gain.setValueAtTime(0.22, now + 0.3); g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    o.connect(lp).connect(g).connect(audio.master); o.start(now); o.stop(now + 0.45); }
  vibe(20);
}
addEventListener("keydown", (e) => { if (e.code === "KeyH" && !e.repeat) honk(); });
document.querySelector("#hornBtn")?.addEventListener("pointerdown", (e) => { e.preventDefault(); honk(); });
for (const b of document.querySelectorAll("[data-rain]")) b.addEventListener("click", () => setRain(b.dataset.rain === "1"));
function syncGarage2() { for (const b of document.querySelectorAll("[data-rain]")) b.setAttribute("aria-pressed", String((b.dataset.rain === "1") === RAIN)); }
syncGarage2(); FXREADY = true;
