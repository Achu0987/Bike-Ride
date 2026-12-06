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
  out.setBikeColor = (hex) => { mats.forEach((m) => { if (/^Paint_Orange/.test(m.name)) m.color.set(hex); }); };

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
  const wom = seatPerson(wm, 1.64, { hip: V(0, seatTop + 0.06, seatFront + 0.55), lean: 0.38 });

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
