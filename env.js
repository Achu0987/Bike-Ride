// Real roadside models (vinish.dev, CC BY 4.0) and a real car (Khronos "Car Concept", CC BY 4.0), instanced along the road.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const loader = new GLTFLoader();
const load = (u) => new Promise((res, rej) => loader.load(u, res, undefined, rej));
const Y = new THREE.Vector3(0, 1, 0), tmpQ = new THREE.Quaternion(), tmpP = new THREE.Vector3(), tmpS = new THREE.Vector3(), place = new THREE.Matrix4(), tmp = new THREE.Matrix4();

export async function loadEnv(names, base = "assets/env/") {
  const out = {};
  await Promise.all(names.map(async (n) => { try { out[n] = (await load(`${base}${n}.glb`)).scene; } catch (e) { console.warn("env model missing", n, e); } }));
  return out;
}

// many copies of one model, normalised so that `height` metres tall (or `width` wide) at scale 1
export function instance(scene3d, root, N, { height, width, bend, onMaterial, baseCenter }) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root), size = box.getSize(new THREE.Vector3());
  const k = height ? height / size.y : width / Math.max(size.x, size.z);
  let cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2; const y0 = box.min.y;
  if (baseCenter) { // trees: put the trunk, not the canopy, at the origin
    let sx = 0, sz = 0, n = 0; const v = new THREE.Vector3(), lim = y0 + size.y * 0.06;
    root.traverse((o) => { if (!o.isMesh) return; const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i += 1) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); if (v.y < lim) { sx += v.x; sz += v.z; n++; } } });
    if (n) { cx = sx / n; cz = sz / n; }
  }
  const parts = [], seen = new Map();
  root.traverse((o) => {
    if (!o.isMesh) return;
    let m = o.material; if (!seen.has(m)) { bend?.(m); onMaterial?.(m, o); seen.set(m, true); }
    const im = new THREE.InstancedMesh(o.geometry, m, N); im.frustumCulled = false; scene3d.add(im);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0); for (let i = 0; i < N; i++) im.setMatrixAt(i, zero);
    parts.push({ im, local: o.matrixWorld.clone() });
  });
  const norm = new THREE.Matrix4().makeScale(k, k, k).multiply(new THREE.Matrix4().makeTranslation(-cx, -y0, -cz));
  return {
    parts, size: size.clone().multiplyScalar(k), k,
    set(i, x, y, z, sc = 1, ry = 0) {
      place.compose(tmpP.set(x, y, z), tmpQ.setFromAxisAngle(Y, ry), tmpS.set(sc, sc, sc));
      for (const p of parts) { tmp.multiplyMatrices(place, norm).multiply(p.local); p.im.setMatrixAt(i, tmp); }
    },
    update() { for (const p of parts) p.im.instanceMatrix.needsUpdate = true; },
    setVisible(v) { for (const p of parts) p.im.visible = v; },
  };
}

// a single cloned object (for traffic): returns a group facing -Z (away from the player), about `length` metres long
export function makeVehicle(root, length, paint, bend) {
  const g = root.clone(true); g.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(g), size = box.getSize(new THREE.Vector3());
  // ground = the lowest point of the wheels (the full box can include loose parts that would lift the car off the road)
  const wb = new THREE.Box3(); let hasW = false;
  g.traverse((o) => { if (o.isMesh && /wheel|tire|tyre|rim/i.test(o.name + " " + (o.parent?.name || ""))) { wb.expandByObject(o); hasW = true; } });
  const groundY = hasW ? wb.min.y : box.min.y;
  const long = Math.max(size.x, size.z), k = length / long, alongX = size.x > size.z;
  const wrap = new THREE.Group(), inner = new THREE.Group(); inner.add(g);
  g.position.set(-(box.min.x + box.max.x) / 2, -groundY, -(box.min.z + box.max.z) / 2);
  inner.scale.setScalar(k); inner.rotation.y = alongX ? -Math.PI / 2 : Math.PI; wrap.add(inner);
  const mats = new Map();
  g.traverse((o) => {
    if (!o.isMesh) return;
    if (!mats.has(o.material)) { const m = o.material.clone(); bend?.(m); if (/^Paint/i.test(m.name) && paint) m.color.set(paint); mats.set(o.material, m); }
    o.material = mats.get(o.material); o.frustumCulled = false;
  });
  const dim = new THREE.Box3().setFromObject(wrap).getSize(new THREE.Vector3());
  return { group: wrap, w: dim.x, len: dim.z };
}
