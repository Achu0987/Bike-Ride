// Real models: a photographic-PBR motorcycle (vinish.dev, CC BY 4.0) with two skinned human characters
// (three.js example characters) posed on it with a small two-bone IK solver.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const loader = new GLTFLoader();
const load = (u) => new Promise((res, rej) => loader.load(u, res, undefined, rej));

function findBone(root, re) { let f = null; root.traverse((o) => { if (!f && o.isBone && re.test(o.name.replace(/[:_]/g, ""))) f = o; }); return f; }
const wp = (o) => o.getWorldPosition(V());

// rotate `bone` (world space) so the direction bone -> child points along `dir`
function aim(bone, child, dir) {
  bone.updateWorldMatrix(true, true);
  const cur = wp(child).sub(wp(bone)).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(cur, dir.clone().normalize());
  const bw = bone.getWorldQuaternion(new THREE.Quaternion());
  const pw = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  bone.quaternion.copy(pw.multiply(q.multiply(bw)));
  bone.updateWorldMatrix(false, true);
}

// two-bone limb: root -> mid -> end reaches `target`, bending towards `hint`
function ik2(root, mid, end, target, hint) {
  root.updateWorldMatrix(true, true);
  const a = wp(root), b = wp(mid), c = wp(end);
  const l1 = a.distanceTo(b), l2 = b.distanceTo(c);
  const toT = target.clone().sub(a); let d = toT.length(); const dir = toT.clone().normalize();
  d = Math.min(d, (l1 + l2) * 0.999);
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(l1 * l1 - x * x, 0));
  const perp = hint.clone().sub(dir.clone().multiplyScalar(hint.dot(dir))).normalize();
  const elbow = a.clone().addScaledVector(dir, x).addScaledVector(perp, h);
  aim(root, mid, elbow.clone().sub(a));
  aim(mid, end, a.clone().addScaledVector(dir, d).sub(elbow));
}


/* ---- traditional outfit: a kurta, churidar and juttis cut from the woman's own skinned mesh (fitted shells) ---- */
function cloth(c, gold) {
  const cv = document.createElement("canvas"); cv.width = 8; cv.height = 256; const x = cv.getContext("2d");
  x.fillStyle = c; x.fillRect(0, 0, 8, 256);
  if (gold) { x.fillStyle = gold; x.fillRect(0, 226, 8, 30); x.fillStyle = c; x.fillRect(0, 218, 8, 5); x.fillStyle = gold; x.fillRect(0, 210, 8, 3); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return new THREE.MeshStandardMaterial({ map: t, roughness: 0.82, metalness: 0.0, side: THREE.DoubleSide });
}
function dressWoman(g, bend) {
  let sm; g.traverse((o) => { if (o.isSkinnedMesh && !sm) sm = o; });
  g.updateWorldMatrix(true, true);
  const geo = sm.geometry, pos = geo.attributes.position, nor = geo.attributes.normal, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, bones = sm.skeleton.bones;
  const by = (re) => { const b = bones.find((o) => re.test(o.name)); return b ? wp(b).y : 0; };
  const kneeY = by(/LeftLeg$/), ankleY = by(/LeftFoot$/), hipY = by(/Hips$/), neckY = by(/neck$/i);
  const hemY = kneeY - 0.02;
  // metres per geometry unit, measured from a few vertex pairs (rest pose)
  let s; { const a = V(), b = V(), c = V(), d = V(); let num = 0, den = 0; const N = pos.count;
    for (let q = 1; q <= 6; q++) { const i = Math.floor((N * q) / 7), j = Math.floor((N * (q + 1)) / 7) % N;
      sm.getVertexPosition(i, a).applyMatrix4(sm.matrixWorld); sm.getVertexPosition(j, b).applyMatrix4(sm.matrixWorld);
      c.fromBufferAttribute(pos, i); d.fromBufferAttribute(pos, j); num += a.distanceTo(b); den += c.distanceTo(d); }
    s = num / den; }
  const n = pos.count, cls = new Uint8Array(n), v = V(), wy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let bi = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; bi = si.getComponent(i, k); } }
    const nm = bones[bi].name; sm.getVertexPosition(i, v).applyMatrix4(sm.matrixWorld); const y = v.y; wy[i] = y;
    if (/Hand|Head|neck|Eye/i.test(nm)) cls[i] = 0;
    else if (/Foot|Toe/.test(nm)) cls[i] = 3;
    else if (/UpLeg/.test(nm)) cls[i] = y > hemY ? 1 : 2;
    else if (/Leg$/.test(nm)) cls[i] = y > ankleY + 0.02 ? 2 : 0;
    else if (/Spine|Hips|Shoulder|Arm/.test(nm)) cls[i] = y > neckY + 0.0 ? 0 : 1;
  }
  const mats = { 1: cloth("#a8204f", "#d9a441"), 2: cloth("#efe3cc", null), 3: cloth("#7a4a24", null) };
  const idx = geo.index.array, lists = { 1: [], 2: [], 3: [] };
  for (let t = 0; t < idx.length; t += 3) { const a = idx[t], b = idx[t + 1], c = idx[t + 2]; if (cls[a] && cls[a] === cls[b] && cls[a] === cls[c]) lists[cls[a]].push(a, b, c); }
  const base = { 1: 0.016, 2: 0.007, 3: 0.01 };
  for (const k of [1, 2, 3]) {
    if (!lists[k].length) continue;
    const gg = new THREE.BufferGeometry(), p2 = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      let off = base[k]; if (k === 1 && wy[i] < hipY) off += (hipY - wy[i]) * 0.1;
      off /= s;
      p2[i * 3] = pos.getX(i) + nor.getX(i) * off; p2[i * 3 + 1] = pos.getY(i) + nor.getY(i) * off; p2[i * 3 + 2] = pos.getZ(i) + nor.getZ(i) * off;
      uv[i * 2] = 0.5; uv[i * 2 + 1] = clamp01((wy[i] - (hemY - 0.01)) / 0.24);
    }
    gg.setAttribute("position", new THREE.BufferAttribute(p2, 3)); gg.setAttribute("normal", nor.clone()); gg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    gg.setAttribute("skinIndex", si.clone()); gg.setAttribute("skinWeight", sw.clone()); gg.setIndex(lists[k]);
    const m = new THREE.SkinnedMesh(gg, mats[k]); m.frustumCulled = false; m.position.copy(sm.position); m.quaternion.copy(sm.quaternion); m.scale.copy(sm.scale); m.bind(sm.skeleton, sm.bindMatrix);
    sm.parent.add(m);
  }
}
const clamp01 = (x) => Math.min(1, Math.max(0, x));

function prep(gltf, height) {
  const g = new THREE.Group(); const m = gltf.scene; g.add(m);
  m.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.castShadow = false; } });
  m.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(m); const k = height / (box.max.y - box.min.y);
  g.scale.setScalar(k); g.updateWorldMatrix(true, true);
  return g;
}

export async function loadRig({ bend, bikeUrl, manUrl, womanUrl, onProgress }) {
  const [bk, mn, wm] = await Promise.all([load(bikeUrl), load(manUrl), load(womanUrl)]);
  const out = { group: new THREE.Group() };

  /* ---------------- bike ---------------- */
  const bikeHolder = new THREE.Group(); bikeHolder.rotation.y = Math.PI; bikeHolder.add(bk.scene);
  out.group.add(bikeHolder);
  const mats = new Set();
  bk.scene.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; [].concat(o.material).forEach((m) => mats.add(m)); } });
  mats.forEach((m) => { bend(m); m.envMapIntensity = 1.1; });
  const fork = bk.scene.getObjectByName("Fork"), wf = bk.scene.getObjectByName("Wheel_Front"), wr = bk.scene.getObjectByName("Wheel_Rear");
  const forkQ = fork.quaternion.clone(), qy = new THREE.Quaternion(), Y = V(0, 1, 0);
  out.steer = (a) => { fork.quaternion.copy(forkQ).multiply(qy.setFromAxisAngle(Y, a)); };
  out.spin = (a) => { wf.rotateX(-a); wr.rotateX(-a); };
  out.setBikeColor = (hex) => { mats.forEach((m) => { if (/^Paint_(Orange|Crimson|Green)/.test(m.name)) m.color.set(hex); }); };

  // measure the parts we need to sit on
  out.group.updateWorldMatrix(true, true);
  const boxOf = (re) => { const b = new THREE.Box3(); let any = false; bk.scene.traverse((o) => { if (o.isMesh && re.test(o.material.name || "")) { b.expandByObject(o); any = true; } }); return any ? b : null; };
  const seat = boxOf(/^Seat/), grip = boxOf(/^Grip/) || boxOf(/^Bar/);
  out.dbg = { seat: seat && [seat.min.toArray(), seat.max.toArray()], grip: grip && [grip.min.toArray(), grip.max.toArray()] };
  const seatTop = seat ? seat.max.y : 0.8, seatMidZ = seat ? (seat.min.z + seat.max.z) / 2 : 0.1, seatFront = seat ? seat.min.z : -0.15;
  const gY = grip ? (grip.min.y + grip.max.y) / 2 : 1.0, gZ = grip ? (grip.min.z + grip.max.z) / 2 : -0.35;
  const gX = grip ? Math.max(0.2, grip.max.x - 0.06) : 0.34;

  /* ---------------- people ---------------- */
  const rig = new THREE.Group(); out.group.add(rig);
  function seatPerson(gltf, height, o) {
    const g = prep(gltf, height); rig.add(g);
    if (o.dress) { g.updateWorldMatrix(true, true); dressWoman(g, bend); }
    const B = (r) => findBone(g, r);
    const hips = B(/Hips$/), sp = [B(/Spine$/), B(/Spine01$/), B(/Spine02$/)], neck = B(/neck$/i), head = B(/Head$/);
    const S = (s) => ({ sh: B(new RegExp(s + "Arm$")), el: B(new RegExp(s + "ForeArm$")), hd: B(new RegExp(s + "Hand$")), th: B(new RegExp(s + "UpLeg$")), kn: B(new RegExp(s + "Leg$")), ft: B(new RegExp(s + "Foot$")), to: B(new RegExp(s + "ToeBase$")) });
    // these characters face +Z; the bike faces -Z
    { g.updateWorldMatrix(true, true); const fl = S("Left"); if (wp(fl.to).z - wp(fl.ft).z > 0) { g.rotation.y = Math.PI; g.updateWorldMatrix(true, true); } }
    const L = S("Left"), R = S("Right");
    // pelvis: move the whole character so the hips land on the seat
    g.updateWorldMatrix(true, true);
    const delta = o.hip.clone().sub(wp(hips)); g.position.add(delta); g.updateWorldMatrix(true, true);
    // upright body first (T-pose arms down is handled by IK below), then lean the spine
    const lean = o.lean, fwd = V(0, Math.cos(lean), -Math.sin(lean));
    aim(hips, sp[0], fwd); aim(sp[0], sp[1], fwd); aim(sp[1], sp[2], fwd);
    aim(sp[2], neck, V(0, Math.cos(lean * 0.55), -Math.sin(lean * 0.55)));
    aim(neck, head, V(0, 1, -0.15));
    return { g, L, R, hips, sp, neck, head };
  }
  const man = seatPerson(mn, 1.78, { hip: V(0, seatTop + 0.02, seatFront + 0.25), lean: 0.6 });
  const wom = seatPerson(wm, 1.64, { hip: V(0, seatTop + 0.06, seatFront + 0.55), lean: 0.38, dress: true });

  // which character side is nearer +x? (after the model turned to face -z, Left is at +x or -x; measure it)
  const side = (p) => (wp(p.L.sh).x > wp(p.R.sh).x ? { pos: p.L, neg: p.R } : { pos: p.R, neg: p.L });
  const ms = side(man), ws = side(wom);
  const footY = Math.max(seatTop - 0.45, 0.3);
  for (const [limbs, sx] of [[ms.pos, 1], [ms.neg, -1]]) {
    ik2(limbs.th, limbs.kn, limbs.ft, V(sx * 0.27, footY, seatFront + 0.38), V(sx * 0.6, 0.2, -1));
    ik2(limbs.sh, limbs.el, limbs.hd, V(sx * gX, gY, gZ), V(sx * 0.5, -0.5, 0.3));
  }
  // pillion: thighs round the rider's hips, hands on his waist
  const waist = wp(man.sp[0]);
  for (const [limbs, sx] of [[ws.pos, 1], [ws.neg, -1]]) {
    ik2(limbs.th, limbs.kn, limbs.ft, V(sx * 0.3, footY + 0.04, seatFront + 0.7), V(sx * 0.5, 0.35, -1));
    ik2(limbs.sh, limbs.el, limbs.hd, V(sx * 0.21, waist.y + 0.03, waist.z + 0.02), V(sx * 0.8, -0.4, 0.4));
  }
  for (const l of [ms.pos, ms.neg, ws.pos, ws.neg]) if (l.to) aim(l.ft, l.to, V(0, -0.25, -1));
  man.g.updateWorldMatrix(true, true); wom.g.updateWorldMatrix(true, true);

  out.dbg.pos = { seat: [seatTop, seatFront, seatMidZ], manHips: wp(man.hips).toArray(), manSpine: wp(man.sp[0]).toArray(), womHips: wp(wom.hips).toArray(), womHandPos: wp(ws.pos.hd).toArray(), womHandNeg: wp(ws.neg.hd).toArray(), womFootPos: wp(ws.pos.ft).toArray(), manHandPos: wp(ms.pos.hd).toArray(), gX, gY, gZ };
  out.man = man; out.woman = wom;
  out.neck = wp(wom.neck);
  out.headTop = wp(man.head);
  const mm = new Set();
  [man.g, wom.g].forEach((g) => g.traverse((o) => { if (o.isMesh) [].concat(o.material).forEach((m) => mm.add(m)); }));
  mm.forEach((m) => { bend(m); m.envMapIntensity = 0.9; });
  return out;
}
