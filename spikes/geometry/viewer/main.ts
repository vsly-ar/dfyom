import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1e1f22);
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 1, 2000);
camera.up.set(0, 0, 1);
camera.position.set(-40, -110, 120);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(50, 30, -10);
controls.update();
scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(-50, -80, 150);
scene.add(sun);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const colorOf = (name: string): THREE.Color => {
  if (name === 'stock' || name === '(unknown)') return new THREE.Color(0x9a9a9a);
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return new THREE.Color().setHSL((h % 360) / 360, 0.65, 0.55);
};

let mesh: THREE.Mesh | undefined;
let triSurface: Int32Array = new Int32Array();
let names: string[] = [];
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const $ = (id: string) => document.getElementById(id)!;

function request() {
  $('stats').textContent = 'building…';
  worker.postMessage({ tol: Number(($('tol') as HTMLSelectElement).value), pocketMethod: ($('method') as HTMLSelectElement).value, eager: true });
}
$('tol').addEventListener('change', request);
$('method').addEventListener('change', request);

worker.onmessage = (e) => {
  const d = e.data;
  if (!d.ok) { $('stats').textContent = d.error; return; }
  triSurface = d.triSurface;
  names = d.surfaceNames;
  // Non-indexed so every triangle gets a flat colour from its surface id.
  const pos = d.positions as Float32Array, idx = d.indices as Uint32Array;
  const nt = idx.length / 3;
  const p = new Float32Array(nt * 9), c = new Float32Array(nt * 9);
  for (let t = 0; t < nt; t++) {
    const col = colorOf(names[triSurface[t]!] ?? '(unknown)');
    for (let k = 0; k < 3; k++) {
      const v = idx[3 * t + k]!;
      p.set(pos.subarray(3 * v, 3 * v + 3), 9 * t + 3 * k);
      c.set([col.r, col.g, col.b], 9 * t + 3 * k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.computeVertexNormals();
  if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); }
  mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, metalness: 0, roughness: 0.8 }));
  scene.add(mesh);
  $('stats').innerHTML = `tris ${d.stats.numTri} · ${d.stats.status}<br>build ${d.timingsMs.total.toFixed(1)} ms (wasm init ${d.initMs.toFixed(1)} ms)<br>volume ${d.stats.volume.toFixed(1)} (analytic ${d.stats.analyticVolume.toFixed(1)})`;
  const counts = new Map<number, number>();
  for (const s of triSurface) counts.set(s, (counts.get(s) ?? 0) + 1);
  $('legend').innerHTML = [...counts.entries()]
    .map(([s, n]) => { const name = names[s] ?? '(unknown)'; return `<div><span class="sw" style="background:#${colorOf(name).getHexString()}"></span>${name} (${n})</div>`; })
    .join('');
};

const ray = new THREE.Raycaster();
renderer.domElement.addEventListener('click', (ev) => {
  if (!mesh) return;
  ray.setFromCamera(new THREE.Vector2((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1), camera);
  const hit = ray.intersectObject(mesh)[0];
  $('pick').textContent = hit?.faceIndex != null ? (names[triSurface[hit.faceIndex]!] ?? '(unknown)') : '—';
});

renderer.setAnimationLoop(() => renderer.render(scene, camera));
request();
