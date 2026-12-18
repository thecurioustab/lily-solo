import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/* ------------------------------------------------------------------ */
/* States: one lily under three lights                                 */
/* ------------------------------------------------------------------ */

const STATE_SECONDS = 5;    // one growth stage (hold + grow into the next)
const HOLD = 0.4;           // fraction held before growing into the next

const COLOR_KEYS = ['petal', 'stripe', 'edge', 'throat', 'spot', 'glow', 'leaf', 'grass',
  'sky', 'horizon', 'ground', 'key', 'rim', 'mote', 'anther'];
const NUM_KEYS = ['open', 'size', 'frameR', 'centerY', 'spots', 'keyI', 'hemiI', 'rimI', 'glowAmt',
  'stars', 'motes', 'mist', 'fog', 'exposure'];

// shared look; each stage overrides what changes
const BASE = {
  spot: '#c9607f', glow: '#000000', glowAmt: 0,
  leaf: '#3f6d47', grass: '#2f4a3c', ground: '#1d2033',
  key: '#f4eeff', rim: '#b4b8ff', mote: '#fff0f5', anther: '#c4572a',
  keyI: 2.5, hemiI: 0.9, rimI: 1.5, stars: 0, motes: 0, mist: 0.5, fog: 0.028, exposure: 1.0,
};

// open: 0 closed bud → 1 fully open · size: head scale · frameR: world radius the camera frames
const STATES = [
  {
    name: 'Bud', note: 'A tight green bud, sealed shut', ui: '#b6d27a',
    open: 0, size: 0.5, frameR: 0.7, centerY: 0.95, spots: 0,
    petal: '#8fae5a', stripe: '#7c9c48', edge: '#a9c46e', throat: '#6b9043',
    sky: '#0f152a', horizon: '#3a4363', stars: 0.35, mist: 1,
  },
  {
    name: 'Swelling', note: 'It fattens and the green pales', ui: '#d6d79a',
    open: 0.015, size: 0.66, frameR: 0.85, centerY: 0.95, spots: 0,
    petal: '#c4cc8a', stripe: '#d8b0b4', edge: '#b5ca7e', throat: '#84a853',
    sky: '#11182f', horizon: '#434c6c', stars: 0.25, mist: 0.9,
  },
  {
    name: 'Blush', note: 'Pink floods the closed petals', ui: '#f4b4c8',
    open: 0.05, size: 0.8, frameR: 1.08, centerY: 0.93, spots: 0,
    petal: '#efb2c4', stripe: '#e098b0', edge: '#f5cad7', throat: '#a2c077',
    sky: '#141a34', horizon: '#4f5474', stars: 0.15, mist: 0.75, motes: 0.1,
  },
  {
    name: 'Opening', note: 'The tips part into a cup', ui: '#f7b0c6',
    open: 0.33, size: 0.9, frameR: 1.35, centerY: 0.88, spots: 0.2,
    petal: '#f3b9ca', stripe: '#e68fac', edge: '#fbdce6', throat: '#c2d688',
    sky: '#171a35', horizon: '#5a5677', mist: 0.5, motes: 0.3, keyI: 2.7,
  },
  {
    name: 'Unfurling', note: 'Petals curl back, stamens show', ui: '#f7a8c2',
    open: 0.66, size: 0.96, frameR: 1.75, centerY: 0.8, spots: 0.6,
    petal: '#f5bccc', stripe: '#e486a6', edge: '#fde3eb', throat: '#d0de8a',
    sky: '#19182f', horizon: '#64526f', mist: 0.3, motes: 0.6, keyI: 2.9,
  },
  {
    name: 'Bloom', note: 'Fully open, pollen in the air', ui: '#ff9fbd',
    open: 1, size: 1, frameR: 2.1, centerY: 0.75, spots: 0.85,
    petal: '#f6bfce', stripe: '#e07f9f', edge: '#ffeef3', throat: '#dfe48c',
    sky: '#1b1527', horizon: '#6a4a5a', mist: 0.2, motes: 1, keyI: 3.0, hemiI: 0.8, rimI: 1.7,
  },
].map((st) => {
  const s = { ...BASE, ...st };
  const o = { ...s };
  for (const k of COLOR_KEYS) o[k] = new THREE.Color(s[k]);
  return o;
});
const N_STATES = STATES.length;

const cur = {};
for (const k of NUM_KEYS) cur[k] = 0;
for (const k of COLOR_KEYS) cur[k] = new THREE.Color();
const weights = new Array(N_STATES).fill(0);

function blendStates(a, b, k) {
  for (const n of NUM_KEYS) cur[n] = a[n] + (b[n] - a[n]) * k;
  for (const c of COLOR_KEYS) cur[c].lerpColors(a[c], b[c], k);
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const UP = new THREE.Vector3(0, 1, 0);
const WHITE = new THREE.Color(1, 1, 1);
const dummy = new THREE.Object3D();
const tmpColor = new THREE.Color();

function glowTexture(inner = 'rgba(255,255,255,1)') {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, inner);
  grd.addColorStop(0.25, inner.replace(/[\d.]+\)$/, '0.55)'));
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ------------------------------------------------------------------ */
/* Renderer, scene, camera                                             */
/* ------------------------------------------------------------------ */

// Optional host config: { capture, pixelRatio, distance, startT, seed }
const CFG = window.LILY_CONFIG || {};
const CAPTURE = !!CFG.capture;
const host = document.getElementById('app');
const W = () => host.clientWidth || window.innerWidth;
const H = () => host.clientHeight || window.innerHeight;

const renderer = new THREE.WebGLRenderer({ antialias: true });
const PR = CFG.pixelRatio || Math.min(window.devicePixelRatio, 1.5);
renderer.setPixelRatio(PR);
renderer.setSize(W(), H());
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
host.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x000000, 0.025);

const FOV = 35;
const camera = new THREE.PerspectiveCamera(FOV, W() / H(), 0.1, 400);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.enablePan = false;
controls.minPolarAngle = 0.35;
controls.maxPolarAngle = 1.52;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(W(), H()), 0.5, 0.5, 0.82);
composer.addPass(bloom);
composer.addPass(new OutputPass());

/* ------------------------------------------------------------------ */
/* Sky and stars                                                       */
/* ------------------------------------------------------------------ */

const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: false,
  fog: false,
  uniforms: { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() } },
  vertexShader: /* glsl */ `
    varying vec3 vP;
    void main() {
      vP = normalize(position);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 top;
    uniform vec3 bottom;
    varying vec3 vP;
    void main() {
      float h = clamp(vP.y * 1.6 + 0.05, 0.0, 1.0);
      gl_FragColor = vec4(mix(bottom, top, pow(h, 0.55)), 1.0);
    }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(150, 32, 16), skyMat);
sky.renderOrder = -1;
scene.add(sky);

const starGeo = new THREE.BufferGeometry();
{
  const n = 900;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = Math.random() * Math.PI * 2;
    const v = Math.acos(1 - Math.random() * 0.9);
    pos[i * 3] = 120 * Math.sin(v) * Math.cos(u);
    pos[i * 3 + 1] = 120 * Math.cos(v) + 6;
    pos[i * 3 + 2] = 120 * Math.sin(v) * Math.sin(u);
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
}
const starMat = new THREE.PointsMaterial({
  size: 0.6, color: 0xdfe6ff, transparent: true, depthWrite: false, fog: false,
  map: glowTexture(), blending: THREE.AdditiveBlending,
});
const stars = new THREE.Points(starGeo, starMat);
scene.add(stars);

/* ------------------------------------------------------------------ */
/* Lights                                                              */
/* ------------------------------------------------------------------ */

const hemi = new THREE.HemisphereLight(0xffffff, 0x222222, 1);
scene.add(hemi);

// key: front-left and above, so the inside of the flower is lit
const key = new THREE.DirectionalLight(0xffffff, 2.5);
key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
Object.assign(key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 40 });
key.shadow.bias = -0.0005;
key.shadow.normalBias = 0.03;
scene.add(key, key.target);

// rim: from behind, outlines the petals against the sky
const rim = new THREE.DirectionalLight(0xffffff, 1.5);
scene.add(rim, rim.target);

/* ------------------------------------------------------------------ */
/* Ground, grass, mist                                                 */
/* ------------------------------------------------------------------ */

const groundMat = new THREE.MeshStandardMaterial({ roughness: 1 });
const ground = new THREE.Mesh(new THREE.CircleGeometry(140, 64).rotateX(-Math.PI / 2), groundMat);
ground.receiveShadow = true;
scene.add(ground);

const grassMat = new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true });
const grass = (() => {
  const geo = new THREE.ConeGeometry(0.035, 1, 3).translate(0, 0.5, 0);
  const n = 1400;
  const m = new THREE.InstancedMesh(geo, grassMat, n);
  const rnd = mulberry32(7);
  for (let i = 0; i < n; i++) {
    const r = 0.5 + Math.sqrt(rnd()) * 17;
    const a = rnd() * Math.PI * 2;
    dummy.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
    dummy.rotation.set((rnd() - 0.5) * 0.5, rnd() * Math.PI, (rnd() - 0.5) * 0.5);
    const h = 0.35 + rnd() * 0.9;
    dummy.scale.set(1, h, 1);
    dummy.updateMatrix();
    m.setMatrixAt(i, dummy.matrix);
    m.setColorAt(i, tmpColor.setScalar(0.65 + rnd() * 0.55));
  }
  m.receiveShadow = true;
  return m;
})();
scene.add(grass);

const mistMat = new THREE.SpriteMaterial({
  map: glowTexture('rgba(255,255,255,0.9)'), transparent: true, depthWrite: false, opacity: 0,
});
const mist = [];
{
  const rnd = mulberry32(11);
  for (let i = 0; i < 10; i++) {
    const s = new THREE.Sprite(mistMat);
    s.position.set(-14 + rnd() * 28, 0.5 + rnd() * 1.6, -16 + rnd() * 18);
    s.scale.set(9 + rnd() * 6, 3 + rnd() * 2, 1);
    s.userData.speed = 0.12 + rnd() * 0.2;
    mist.push(s);
    scene.add(s);
  }
}

/* ------------------------------------------------------------------ */
/* The lily                                                            */
/* ------------------------------------------------------------------ */

const leafMat = new THREE.MeshStandardMaterial({ roughness: 0.7, flatShading: true, side: THREE.DoubleSide });
const petalMat = new THREE.MeshPhysicalMaterial({
  vertexColors: true, side: THREE.DoubleSide, roughness: 0.5,
  sheen: 0.6, sheenRoughness: 0.45, sheenColor: new THREE.Color(1, 1, 1), fog: false,
});
const spotMat = new THREE.MeshStandardMaterial({ roughness: 0.6, fog: false });
const filamentMat = new THREE.MeshStandardMaterial({ color: 0xe9f1d6, roughness: 0.6, fog: false });
const antherMat = new THREE.MeshStandardMaterial({ roughness: 0.8, fog: false });
const pistilMat = new THREE.MeshStandardMaterial({ color: 0xd8ecc4, roughness: 0.55, fog: false });
const stigmaMat = new THREE.MeshStandardMaterial({ color: 0x5b7a3a, roughness: 0.5, fog: false });

const head = new THREE.Group();     // flower head, tilted toward the viewer
scene.add(head);

// petal surface resolution
const NU = 30, NV = 14;
const VPP = (NU + 1) * (NV + 1);
const N_PETALS = 6;

const petalGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(N_PETALS * VPP * 3);
const pCol = new Float32Array(N_PETALS * VPP * 3);
const wEdge = new Float32Array(N_PETALS * VPP);
const wStripe = new Float32Array(N_PETALS * VPP);
const wThroat = new Float32Array(N_PETALS * VPP);
{
  const idx = [];
  for (let p = 0; p < N_PETALS; p++) {
    const base = p * VPP;
    for (let i = 0; i < NU; i++) {
      for (let j = 0; j < NV; j++) {
        const a = base + i * (NV + 1) + j;
        const b = a + NV + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  }
  petalGeo.setIndex(idx);
  petalGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
  petalGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3).setUsage(THREE.DynamicDrawUsage));
  petalGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 4);
}
const petalMesh = new THREE.Mesh(petalGeo, petalMat);
petalMesh.castShadow = true;
petalMesh.frustumCulled = false;
head.add(petalMesh);

// papillae: the small raised spots on the inner face of each tepal
const SPOTS_PER = 34;
const spots = new THREE.InstancedMesh(
  new THREE.IcosahedronGeometry(1, 1), spotMat, N_PETALS * SPOTS_PER);
spots.frustumCulled = false;
head.add(spots);

// stamens: 6 curved filaments + versatile anthers, one InstancedMesh each
const FIL_END = new THREE.Vector3(0.34, 1.42, 0);
const filaments = new THREE.InstancedMesh(
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.03, 0.5, 0),
    new THREE.Vector3(0.15, 1.0, 0), FIL_END.clone(),
  ]), 14, 0.016, 5), filamentMat, 6);
const anthers = new THREE.InstancedMesh(
  new THREE.CapsuleGeometry(0.045, 0.2, 3, 8).rotateX(Math.PI / 2), antherMat, 6);
filaments.castShadow = anthers.castShadow = true;
filaments.frustumCulled = anthers.frustumCulled = false;
head.add(filaments, anthers);

// pistil (style + three-lobed stigma) and the green ovary below
const pistil = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.7, 0.02),
  new THREE.Vector3(0.03, 1.35, 0.07), new THREE.Vector3(0.08, 1.8, 0.14),
]), 16, 0.028, 6), pistilMat);
const stigma = new THREE.Mesh(mergeGeometries([0, 1, 2].map((k) => {
  const a = (k / 3) * Math.PI * 2;
  return new THREE.SphereGeometry(0.055, 10, 8).translate(0.08 + Math.cos(a) * 0.04, 1.83, 0.14 + Math.sin(a) * 0.04);
})), stigmaMat);
const ovary = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.075, 0.4, 6).translate(0, -0.12, 0), leafMat);
pistil.castShadow = stigma.castShadow = true;
head.add(pistil, stigma, ovary);

// stem + leaves live in world space
let stemMesh = null;
let stemCurve = null;
const LEAVES = 18;
const leaves = new THREE.InstancedMesh(leafGeometry(), leafMat, LEAVES);
leaves.castShadow = true;
leaves.receiveShadow = true;
scene.add(leaves);

function leafGeometry() {
  // a lance leaf along +X, arching down, folded at the midrib
  const n = 10;
  const pos = [];
  const idx = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const w = 0.11 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.6)), 0.9) + 0.012 * (1 - s);
    const y = -0.3 * s * s;
    pos.push(s, y - 0.025, -w, s, y + 0.01, 0, s, y - 0.025, w);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 3, b = a + 3;
    idx.push(a, a + 1, b, a + 1, b + 1, b, a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

let petals = [];
let spotData = [];
let stamenData = [];
let leafData = [];
const flowerCenter = new THREE.Vector3();
const _fc = new THREE.Vector3();

function buildLily(seed) {
  const rnd = mulberry32(seed);
  const R = (a, b) => a + (b - a) * rnd();

  // --- tepals: 3 outer (sepals) + 3 inner (petals), alternating
  const rot0 = R(0, Math.PI * 2);
  petals = [];
  for (let k = 0; k < N_PETALS; k++) {
    const inner = k % 2 === 1;
    petals.push({
      phi: rot0 + (k * Math.PI) / 3 + R(-0.07, 0.07),
      inner,
      L: inner ? R(2.0, 2.2) : R(1.9, 2.08),
      W: inner ? R(0.36, 0.42) : R(0.28, 0.33),
      spread: inner ? R(0.78, 0.9) : R(0.92, 1.04),
      curl: R(1.05, 1.5),
      ruffA: inner ? R(0.07, 0.11) : R(0.03, 0.06),
      ruffF: R(11, 17),
      ruffP: R(0, Math.PI * 2),
      baseY: inner ? 0.035 : 0,
      lag: inner ? R(0.06, 0.14) : R(0, 0.05),
      sway: R(0, Math.PI * 2),
      stripeK: inner ? 1 : 0.75,
      C: new Float32Array((NU + 1) * 3),
      N: new Float32Array((NU + 1) * 3),
      R: new Float32Array(NU + 1),
      B: new THREE.Vector3(),
      o: 0, ws: 1, cup: 0,
    });
  }

  // per-vertex colour weights depend only on (s, v)
  for (let p = 0; p < N_PETALS; p++) {
    const pe = petals[p];
    for (let i = 0; i <= NU; i++) {
      const s = i / NU;
      for (let j = 0; j <= NV; j++) {
        const v = -1 + (2 * j) / NV;
        const q = p * VPP + i * (NV + 1) + j;
        wEdge[q] = Math.pow(Math.abs(v), 2.4) * smooth(0.15, 0.85, s) * 0.85 + smooth(0.9, 1, s) * 0.35;
        wStripe[q] = Math.exp(-(v * v) / 0.09) * smooth(0.04, 0.32, s) * (1 - smooth(0.72, 1, s)) * pe.stripeK;
        wThroat[q] = 1 - smooth(0.03, 0.27, s);
      }
    }
  }

  // --- papillae, clustered toward the middle of the lower half
  spotData = [];
  for (let p = 0; p < N_PETALS; p++) {
    for (let k = 0; k < SPOTS_PER; k++) {
      spotData.push({
        p,
        s: R(0.12, 0.58),
        v: (rnd() + rnd() - 1) * 0.75,
        r: R(0.012, 0.028),
        h: R(0.4, 0.9),
      });
    }
  }

  // --- stamens sit between the tepals' midlines
  stamenData = [];
  for (let k = 0; k < 6; k++) {
    stamenData.push({
      phi: rot0 + (k * Math.PI) / 3 + Math.PI / 6 + R(-0.12, 0.12),
      tilt: R(0.26, 0.4),
      len: R(0.92, 1.06),
      swing: R(-0.5, 0.5),
      sway: R(0, Math.PI * 2),
    });
  }

  // --- stem: gentle S-curve ending in a head that leans toward the viewer
  const top = new THREE.Vector3(R(-0.1, 0.1), 4.0, 0.35);
  stemCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(R(-0.12, 0.12), 1.3, -0.05),
    new THREE.Vector3(R(-0.1, 0.1), 2.7, 0.05),
    new THREE.Vector3(top.x * 0.6, 3.6, 0.2),
    top,
  ]);
  if (stemMesh) { scene.remove(stemMesh); stemMesh.geometry.dispose(); }
  stemMesh = new THREE.Mesh(new THREE.TubeGeometry(stemCurve, 48, 0.05, 7), leafMat);
  stemMesh.castShadow = stemMesh.receiveShadow = true;
  scene.add(stemMesh);

  head.position.copy(top);
  head.rotation.set(R(0.38, 0.5), 0, R(-0.08, 0.08));
  head.updateMatrixWorld(true);
  flowerCenter.copy(head.localToWorld(new THREE.Vector3(0, 0.75, 0)));

  // --- leaves spiral up the stem, smaller toward the top
  leafData = [];
  for (let i = 0; i < LEAVES; i++) {
    const u = i / (LEAVES - 1);
    leafData.push({
      pos: stemCurve.getPoint(lerp(0.06, 0.8, u)),
      phi: i * 2.4 + R(-0.3, 0.3),
      up: lerp(0.75, 0.5, u) + R(-0.12, 0.12),
      scale: lerp(1.25, 0.6, u) * R(0.9, 1.1),
      sway: R(0, Math.PI * 2),
    });
  }

  // aim lights at the flower
  key.target.position.copy(flowerCenter);
  key.position.copy(flowerCenter).add(new THREE.Vector3(-6, 9, 9));
  rim.target.position.copy(flowerCenter);
  rim.position.copy(flowerCenter).add(new THREE.Vector3(4, 5, -10));

  controls.target.copy(flowerCenter);
  if (!CAPTURE) { t = 0; target = null; }   // every new lily grows from the bud
}

/* ---- petal surface ------------------------------------------------ */

const _c = new THREE.Vector3();
const _n = new THREE.Vector3();
const _t = new THREE.Vector3();
const _p = new THREE.Vector3();

const widthAt = (s) => Math.pow(Math.sin(Math.PI * Math.pow(s, 0.72)), 0.75) + 0.06 * (1 - s);

// centreline of one tepal: angle from vertical grows toward the tip (recurve)
function buildCenterline(pe, time) {
  const o = pe.o;
  const closed = 1 - smooth(0, 0.4, o);   // 1 = sealed bud
  const th0 = lerp(0.05, pe.spread, o) - 0.04 * closed;
  const k = lerp(0.04, pe.curl, Math.pow(o, 1.2));
  // bud: angle runs from outward (base) to inward (tip), so the petal bows out and meets at a point
  const bulge = 0.46 * closed * (pe.inner ? 0.86 : 1);
  const breathe = Math.sin(time * 0.6 + pe.sway) * 0.025 * o;
  const dx = Math.cos(pe.phi), dz = Math.sin(pe.phi);
  pe.B.set(-dz, 0, dx);
  let r = pe.inner ? lerp(0.07, 0.08, o) : 0.08, y = pe.baseY;
  const ds = pe.L / NU;
  for (let i = 0; i <= NU; i++) {
    const s = i / NU;
    const th = th0 + k * Math.pow(s, 2.2) + bulge * (1 - 2 * s) + breathe * s;
    const st = Math.sin(th), ct = Math.cos(th);
    // bud: pull the tip in to the axis so the petals seal into one point
    const re = r * (1 - closed * 0.92 * smooth(0.5, 1, s));
    pe.R[i] = re;
    pe.C[i * 3] = dx * re; pe.C[i * 3 + 1] = y; pe.C[i * 3 + 2] = dz * re;
    // T = dir*sin + up*cos ; N = B x T (points inward / up: the inner face)
    _t.set(dx * st, ct, dz * st);
    _n.crossVectors(pe.B, _t);
    pe.N[i * 3] = _n.x; pe.N[i * 3 + 1] = _n.y; pe.N[i * 3 + 2] = _n.z;
    r += st * ds; y += ct * ds;
  }
}

// point on the tepal at (s along, v across in [-1,1]); writes position + inner normal
function petalPoint(pe, s, v, out, outN) {
  const f = s * NU;
  const i = Math.min(NU - 1, Math.floor(f));
  const t = f - i;
  const a = i * 3, b = a + 3;
  _c.set(lerp(pe.C[a], pe.C[b], t), lerp(pe.C[a + 1], pe.C[b + 1], t), lerp(pe.C[a + 2], pe.C[b + 2], t));
  _n.set(lerp(pe.N[a], pe.N[b], t), lerp(pe.N[a + 1], pe.N[b + 1], t), lerp(pe.N[a + 2], pe.N[b + 2], t)).normalize();
  const w = widthAt(s) * pe.W * pe.ws;
  const av = Math.abs(v);
  // closed: edges wrap around the bud's axis (circle of radius r); open: a gentle cup
  const rr = Math.max(0.05, lerp(pe.R[i], pe.R[i + 1], t));
  const x = v * w;
  const wrap = Math.min((x * x) / (2 * rr), rr * 0.95);
  const cupK = smooth(0, 0.4, pe.o);
  const off = lerp(wrap, pe.cup * v * v * w, cupK)
    + pe.ruffA * pe.o * av * av * av * Math.sin(s * pe.ruffF + pe.ruffP + v * 1.7) * (0.3 + s)
    - 0.05 * pe.W * cupK * Math.exp(-(v * v) / 0.0256) * Math.sin(Math.PI * s);
  out.copy(_c).addScaledVector(pe.B, v * w).addScaledVector(_n, off);
  if (outN) outN.copy(_n);
}

function updatePetals(open, time) {
  for (let p = 0; p < N_PETALS; p++) {
    const pe = petals[p];
    pe.o = clamp01(open * (1 + pe.lag) - pe.lag);
    pe.ws = 1;
    pe.cup = lerp(0.5, 0.2, pe.o);
    buildCenterline(pe, time);
    for (let i = 0; i <= NU; i++) {
      const s = i / NU;
      for (let j = 0; j <= NV; j++) {
        const v = -1 + (2 * j) / NV;
        petalPoint(pe, s, v, _p);
        const q = (p * VPP + i * (NV + 1) + j) * 3;
        pPos[q] = _p.x; pPos[q + 1] = _p.y; pPos[q + 2] = _p.z;
      }
    }
  }
  petalGeo.attributes.position.needsUpdate = true;
  petalGeo.computeVertexNormals();

  // colours from the current state
  for (let q = 0; q < N_PETALS * VPP; q++) {
    tmpColor.copy(cur.petal)
      .lerp(cur.stripe, wStripe[q])
      .lerp(cur.edge, wEdge[q])
      .lerp(cur.throat, wThroat[q]);
    pCol[q * 3] = tmpColor.r; pCol[q * 3 + 1] = tmpColor.g; pCol[q * 3 + 2] = tmpColor.b;
  }
  petalGeo.attributes.color.needsUpdate = true;

  // papillae ride on the surface
  const show = smooth(0.25, 0.6, open) * cur.spots;
  for (let k = 0; k < spotData.length; k++) {
    const d = spotData[k];
    const pe = petals[d.p];
    petalPoint(pe, d.s, d.v, _p, _n);
    dummy.position.copy(_p).addScaledVector(_n, d.r * 0.35);
    dummy.quaternion.setFromUnitVectors(UP, _n);
    const r = d.r * show;
    dummy.scale.set(r, r * d.h, r);
    dummy.updateMatrix();
    spots.setMatrixAt(k, dummy.matrix);
  }
  spots.instanceMatrix.needsUpdate = true;
}

const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _end = new THREE.Vector3();

function updateStamens(open, time) {
  // inside the bud everything is smaller, so nothing pokes through the closed petals
  const grow = lerp(0.58, 1, smooth(0, 0.5, open));
  pistil.scale.setScalar(grow);
  stigma.scale.setScalar(grow);
  for (let k = 0; k < 6; k++) {
    const d = stamenData[k];
    const tilt = lerp(0.0, d.tilt, smooth(0.1, 0.7, open)) + Math.sin(time * 0.9 + d.sway) * 0.015 * open;
    _e.set(0, -d.phi, -tilt, 'YZX');
    _q.setFromEuler(_e);
    dummy.position.set(0, 0.02, 0);
    dummy.quaternion.copy(_q);
    dummy.scale.set(grow, d.len * grow, grow);
    dummy.updateMatrix();
    filaments.setMatrixAt(k, dummy.matrix);

    // anther at the filament tip, lying across it and swinging a little
    _end.copy(FIL_END).applyMatrix4(dummy.matrix);
    _m.copy(dummy.matrix);
    dummy.position.copy(_end);
    _e.set(0, -d.phi + d.swing + Math.sin(time * 1.3 + d.sway) * 0.08, 0, 'YXZ');
    dummy.quaternion.setFromEuler(_e);
    dummy.scale.setScalar(grow * lerp(0.7, 1, open));
    dummy.updateMatrix();
    anthers.setMatrixAt(k, dummy.matrix);
  }
  filaments.instanceMatrix.needsUpdate = true;
  anthers.instanceMatrix.needsUpdate = true;
}

function updateLeaves(time) {
  for (let i = 0; i < leafData.length; i++) {
    const d = leafData[i];
    dummy.position.copy(d.pos);
    dummy.rotation.set(0, d.phi, d.up + Math.sin(time * 0.8 + d.sway) * 0.04, 'YZX');
    dummy.scale.setScalar(d.scale);
    dummy.updateMatrix();
    leaves.setMatrixAt(i, dummy.matrix);
  }
  leaves.instanceMatrix.needsUpdate = true;
}

/* ------------------------------------------------------------------ */
/* Floating motes: pollen by day, glow-motes by night                  */
/* ------------------------------------------------------------------ */

const MOTES = 240;
const motePos = new Float32Array(MOTES * 3);
const moteSize = new Float32Array(MOTES);
const moteAlpha = new Float32Array(MOTES);
const moteData = [];
const moteGeo = new THREE.BufferGeometry();
moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3).setUsage(THREE.DynamicDrawUsage));
moteGeo.setAttribute('aSize', new THREE.BufferAttribute(moteSize, 1));
moteGeo.setAttribute('aAlpha', new THREE.BufferAttribute(moteAlpha, 1).setUsage(THREE.DynamicDrawUsage));
const moteMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  uniforms: {
    uColor: { value: new THREE.Color() },
    uOpacity: { value: 0 },
    uTex: { value: glowTexture() },
    uScale: { value: 1 },
  },
  vertexShader: /* glsl */ `
    attribute float aSize;
    attribute float aAlpha;
    uniform float uScale;
    varying float vA;
    void main() {
      vA = aAlpha;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = aSize * uScale / -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uColor;
    uniform float uOpacity;
    uniform sampler2D uTex;
    varying float vA;
    void main() {
      vec4 t = texture2D(uTex, gl_PointCoord);
      gl_FragColor = vec4(uColor * t.rgb, t.a * vA * uOpacity);
    }`,
});
const motes = new THREE.Points(moteGeo, moteMat);
motes.frustumCulled = false;
scene.add(motes);

const moteRnd = mulberry32(99);
function spawnMote(i, anyAge) {
  const d = moteData[i] || (moteData[i] = { p: new THREE.Vector3() });
  // anywhere in a soft shell around the flower
  const r = 0.6 + Math.pow(moteRnd(), 0.7) * 3.4;
  const a = moteRnd() * Math.PI * 2;
  const y = (moteRnd() - 0.45) * 3.2;
  d.p.set(flowerCenter.x + Math.cos(a) * r, flowerCenter.y + y, flowerCenter.z + Math.sin(a) * r * 0.8);
  d.life = anyAge ? moteRnd() : 0;
  d.span = 5 + moteRnd() * 6;
  d.ph = moteRnd() * 100;
  d.rise = 0.04 + moteRnd() * 0.1;
  moteSize[i] = 0.05 + moteRnd() * 0.08;
}
for (let i = 0; i < MOTES; i++) spawnMote(i, true);
moteGeo.attributes.aSize.needsUpdate = true;

function updateMotes(dt, time) {
  for (let i = 0; i < MOTES; i++) {
    const d = moteData[i];
    d.life += dt / d.span;
    if (d.life >= 1) { spawnMote(i, false); moteGeo.attributes.aSize.needsUpdate = true; }
    d.p.x += Math.sin(time * 0.5 + d.ph) * 0.12 * dt;
    d.p.z += Math.cos(time * 0.43 + d.ph * 1.3) * 0.12 * dt;
    d.p.y += (d.rise + Math.sin(time * 0.8 + d.ph) * 0.05) * dt;
    motePos[i * 3] = d.p.x; motePos[i * 3 + 1] = d.p.y; motePos[i * 3 + 2] = d.p.z;
    const fade = Math.pow(Math.sin(Math.PI * d.life), 1.5);
    moteAlpha[i] = fade * (0.6 + 0.4 * Math.sin(time * 2.6 + d.ph));
  }
  moteGeo.attributes.position.needsUpdate = true;
  moteGeo.attributes.aAlpha.needsUpdate = true;
}

/* ------------------------------------------------------------------ */
/* Look: copy `cur` into materials and lights                          */
/* ------------------------------------------------------------------ */

function applyLook(time) {
  skyMat.uniforms.top.value.copy(cur.sky);
  skyMat.uniforms.bottom.value.copy(cur.horizon);
  scene.fog.color.copy(cur.horizon);
  scene.fog.density = cur.fog;
  groundMat.color.copy(cur.ground);
  grassMat.color.copy(cur.grass);
  leafMat.color.copy(cur.leaf);
  spotMat.color.copy(cur.spot);
  antherMat.color.copy(cur.anther);
  antherMat.emissive.copy(cur.anther);
  antherMat.emissiveIntensity = 0.12 + cur.glowAmt * 2.2;
  petalMat.emissive.copy(cur.glow);
  petalMat.emissiveIntensity = cur.glowAmt;

  hemi.color.copy(cur.horizon).lerp(WHITE, 0.45);
  hemi.groundColor.copy(cur.ground);
  hemi.intensity = cur.hemiI;
  key.color.copy(cur.key);
  key.intensity = cur.keyI;
  rim.color.copy(cur.rim);
  rim.intensity = cur.rimI;
  renderer.toneMappingExposure = cur.exposure;

  starMat.opacity = cur.stars * (0.85 + Math.sin(time * 0.8) * 0.1);
  moteMat.uniforms.uColor.value.copy(cur.mote);
  moteMat.uniforms.uOpacity.value = cur.motes;
  mistMat.color.copy(cur.horizon).lerp(WHITE, 0.35);
  mistMat.opacity = cur.mist * 0.2;
}

/* ------------------------------------------------------------------ */
/* Timeline + HUD                                                      */
/* ------------------------------------------------------------------ */

let t = CFG.startT ?? 0;      // in stage units: 0 Bud … 5 Bloom, then back to Bud
let playing = true;
let target = null;
let shown = -1;
let simTime = 0;
let userZoom = 1;             // wheel zoom, relative to the auto-framed distance
let lastInteract = -99;

const el = {
  name: document.getElementById('stateName'),
  note: document.getElementById('stateNote'),
  play: document.getElementById('play'),
  regen: document.getElementById('regen'),
  pills: [...document.querySelectorAll('#states button')],
};
const hudText = [el.name, el.note].filter(Boolean);

const FADE = 0.45;
let fade = null;

function setHud(s) {
  if (el.name) el.name.textContent = s.name;
  if (el.note) el.note.textContent = s.note;
  document.documentElement.style.setProperty('--accent', s.ui);
}

function showState(i) {
  if (i === shown) return;
  const first = shown === -1;
  shown = i;
  el.pills.forEach((b, k) => b.classList.toggle('active', k === i));
  if (first) { setHud(STATES[i]); return; }
  fade = { start: simTime, i, swapped: false };
}

function updateHudFade() {
  if (!fade) return;
  const e = simTime - fade.start;
  let op;
  if (e < FADE) op = 1 - e / FADE;
  else {
    if (!fade.swapped) { setHud(STATES[fade.i]); fade.swapped = true; }
    op = Math.min(1, (e - FADE) / FADE);
    if (op >= 1) fade = null;
  }
  hudText.forEach((n) => { n.style.opacity = op; });
}

function jumpTo(k) {
  const T = k + 0.02 + N_STATES * Math.ceil((t - k - 0.02) / N_STATES);
  if (T - t < 0.03) return;
  target = T;
}

function setPlaying(p) {
  playing = p;
  if (!el.play) return;
  el.play.textContent = p ? 'Pause' : 'Play';
  el.play.setAttribute('aria-label', p ? 'Pause' : 'Play');
}

const newLily = () => buildLily((Math.random() * 1e9) | 0);

if (!CAPTURE) {
  el.pills.forEach((b) => b.addEventListener('click', () => jumpTo(+b.dataset.i)));
  el.play?.addEventListener('click', () => setPlaying(!playing));
  el.regen?.addEventListener('click', newLily);
  window.addEventListener('keydown', (e) => {
    if (e.key >= '1' && e.key <= String(N_STATES)) jumpTo(+e.key - 1);
    else if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing); }
    else if (e.key === 'n' || e.key === 'N' || e.key === 'r' || e.key === 'R') newLily();
  });
  controls.addEventListener('start', () => { lastInteract = Infinity; });
  controls.addEventListener('end', () => { lastInteract = simTime; });
}

/* ------------------------------------------------------------------ */
/* Camera framing: keep the flower large in frame                      */
/* ------------------------------------------------------------------ */

function fitDistance(R) {
  if (CFG.distance) return CFG.distance * (R / 2.1);
  const aspect = W() / H();
  const per = 2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2));  // visible height per unit distance
  const byH = (2 * R) / (0.72 * per);           // flower ≈ 72% of the height
  const byW = (2 * R) / (0.94 * per * aspect);  // and ≤ 94% of the width
  return Math.max(byH, byW);
}

const sph = new THREE.Spherical();
const _off = new THREE.Vector3();
const BASE_PHI = 1.2;   // ~21° above the flower, looking slightly down into it

function placeCamera() {
  controls.minDistance = 0.5;
  controls.maxDistance = 120;
  sph.set(fitDistance(STATES[0].frameR), BASE_PHI, 0.25);
  camera.position.setFromSpherical(sph).add(controls.target);
}

// follow the flower as it grows: re-aim at its centre and scale the distance to its size
function frameFlower() {
  head.scale.setScalar(cur.size);
  head.updateMatrixWorld(true);
  flowerCenter.copy(head.localToWorld(_fc.set(0, cur.centerY, 0)));
  _off.copy(camera.position).sub(controls.target);
  controls.target.copy(flowerCenter);
  _off.setLength(fitDistance(cur.frameR) * userZoom);
  camera.position.copy(flowerCenter).add(_off);
}

// when idle, drift back to the front and sway gently from side to side
function idleCamera(dt) {
  if (simTime - lastInteract < 3) return;
  _off.copy(camera.position).sub(controls.target);
  sph.setFromVector3(_off);
  const want = 0.42 * Math.sin(simTime * 0.13);
  let dth = want - sph.theta;
  dth = Math.atan2(Math.sin(dth), Math.cos(dth));
  const k = Math.min(1, dt * 0.5);
  sph.theta += dth * k;
  sph.phi += (BASE_PHI - sph.phi) * k * 0.5;
  camera.position.setFromSpherical(sph).add(controls.target);
}

/* ------------------------------------------------------------------ */
/* Loop                                                                */
/* ------------------------------------------------------------------ */

buildLily(CFG.seed ?? 20261218);
placeCamera();

window.__lily = { cur, weights, petals, get t() { return t; }, set t(v) { t = v; }, newLily };

function tick(dt) {
  simTime += dt;
  const time = simTime;

  if (!CAPTURE) {
    if (target !== null) {
      t = Math.min(target, t + dt / 1.1);
      if (t >= target) target = null;
    } else if (playing) {
      t += dt / STATE_SECONDS;
    }
  }

  const tt = ((t % N_STATES) + N_STATES) % N_STATES;
  const idx = Math.floor(tt);
  const f = tt - idx;
  const next = (idx + 1) % N_STATES;
  const k = smooth(HOLD, 1, f);
  weights.fill(0);
  weights[idx] = 1 - k;
  weights[next] += k;
  blendStates(STATES[idx], STATES[next], k);

  showState(k < 0.5 ? idx : next);
  updateHudFade();
  el.pills.forEach((b, i) => {
    const bar = b.querySelector('i');
    if (bar) bar.style.transform = `scaleX(${i === idx ? f : 0})`;
  });

  const open = cur.open;
  frameFlower();
  applyLook(time);
  updatePetals(open, time);
  updateStamens(open, time);
  updateLeaves(time);
  updateMotes(dt, time);
  for (const s of mist) {
    s.position.x += s.userData.speed * dt;
    if (s.position.x > 16) s.position.x = -16;
  }

  idleCamera(dt);
  sky.position.copy(camera.position);
  stars.position.copy(camera.position);
  controls.update(dt);
  userZoom = THREE.MathUtils.clamp(camera.position.distanceTo(controls.target) / fitDistance(cur.frameR), 0.45, 1.8);
  composer.render();
}

function resize() {
  camera.aspect = W() / H();
  camera.updateProjectionMatrix();
  renderer.setSize(W(), H());
  composer.setSize(W(), H());
  moteMat.uniforms.uScale.value = (H() * PR) / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));
}
resize();
window.addEventListener('resize', resize);

if (CAPTURE) {
  //   dt: seconds per frame, stageT: position in stage units (0 Bud … 5 Bloom)
  window.lilyStep = (dt, stageT) => {
    t = stageT;
    tick(dt);
  };
  window.lilyReady = true;
} else {
  const clock = new THREE.Clock();
  const loop = () => {
    tick(Math.min(clock.getDelta(), 0.05));
    requestAnimationFrame(loop);
  };
  loop();
}
