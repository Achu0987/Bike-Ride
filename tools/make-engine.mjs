// Offline engine-sound synthesis: firing pulses through an exhaust model, rendered as seamless loops at four RPMs.
// node tools/make-engine.mjs  -> assets/audio/eng_0..3.wav
import fs from "fs";
const SR = 24000, DUR = 2.0, N = Math.round(SR * DUR);
const RPMS = [1900, 4200, 7000, 10000];
let seed = 7; const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = () => (rand() + rand() + rand() + rand() - 2) / 0.58;

function render(rpm) {
  const out = new Float32Array(N), cyl = 2;
  const K = Math.max(4, Math.round((DUR * rpm) / 60 / 2 * cyl));            // firing events in the loop (4-stroke)
  const base = N / K, loadK = 0.6 + 0.4 * (rpm / 10000);
  const tau = SR * (0.0075 - 0.0042 * (rpm / 10000));                       // pulse decay: shorter when it spins faster
  const f1 = 95 + rpm * 0.06;
  for (let k = 0; k < K; k++) {
    // V-twin lope: uneven spacing at low rpm
    const skew = (k % 2 ? 1 : -1) * 0.13 * (1 - rpm / 12000);
    const t0 = ((k + 0.5 + skew * 0.5) * base) | 0, amp = (k % 2 ? 0.85 : 1.0) * (0.9 + 0.2 * rand());
    const L = Math.min(N, (tau * 8) | 0);
    for (let i = 0; i < L; i++) {
      const e = Math.exp(-i / tau), ph = (2 * Math.PI * f1 * i) / SR;
      const s = amp * e * (0.8 * Math.sin(ph) + 0.35 * Math.sin(ph * 2.01 + 0.6) + 0.5 * gauss() * Math.exp(-i / (tau * 0.35)));
      out[(t0 + i) % N] += s * loadK;
    }
  }
  // intake roar + mechanical valve tick
  let lp = 0; const roar = 0.05 + 0.1 * (rpm / 10000);
  for (let i = 0; i < N; i++) { lp += (gauss() * roar - lp) * 0.12; out[i] += lp * (0.6 + 0.4 * Math.sin((2 * Math.PI * i * K) / N)); }
  const tick = Math.round((DUR * rpm) / 60);
  for (let k = 0; k < tick; k++) { const t0 = ((k + rand() * 0.2) * N / tick) | 0; for (let i = 0; i < 40; i++) out[(t0 + i) % N] += gauss() * 0.05 * Math.exp(-i / 9); }
  // exhaust: two comb resonators (header + silencer) and a low-pass, run twice around the loop so it is seamless
  const combs = [[(SR * 2 * 0.62) / 343 | 0, 0.58], [(SR * 2 * 1.35) / 343 | 0, 0.42]];
  const lpA = Math.min(0.9, (2 * Math.PI * (1500 + rpm * 0.55)) / SR);
  let buf = Float64Array.from(out), res;
  for (let pass = 0; pass < 2; pass++) {
    res = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      let x = buf[i];
      for (const [d, g] of combs) x += g * res[(i - d + N) % N] * 0.5;
      res[i] = x;
    }
    let y = res[N - 1]; for (let i = 0; i < N; i++) { y += (res[i] - y) * lpA; res[i] = y; }
    buf = res;
  }
  // soft saturation, normalise
  let peak = 0; for (let i = 0; i < N; i++) { buf[i] = Math.tanh(buf[i] * 1.6); peak = Math.max(peak, Math.abs(buf[i])); }
  const o = new Int16Array(N); for (let i = 0; i < N; i++) o[i] = Math.round((buf[i] / peak) * 0.9 * 32767);
  return o;
}
function wav(data) {
  const b = Buffer.alloc(44 + data.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + data.length * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(data.length * 2, 40);
  Buffer.from(data.buffer).copy(b, 44); return b;
}
fs.mkdirSync("assets/audio", { recursive: true });
RPMS.forEach((r, i) => { const d = render(r); fs.writeFileSync(`assets/audio/eng_${i}.wav`, wav(d)); console.log("eng", i, r, "rpm", d.length / SR, "s"); });
