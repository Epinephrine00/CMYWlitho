// three.js viewer: filament model view + backlight view.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class Viewer {
  constructor(host) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.localClippingEnabled = true;
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.bgModel = new THREE.Color(css('--surface'));
    this.bgLit = new THREE.Color(css('--bg'));
    this.scene.background = this.bgModel;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envMap;

    this.camera = new THREE.PerspectiveCamera(32, 1, 0.5, 5000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.addEventListener('change', () => this.requestRender());

    this.key = new THREE.DirectionalLight(0xffffff, 1.1);
    this.key.position.set(-1.6, 1.1, 0.9); // grazing light from the viewing side shows the relief
    this.scene.add(this.key);

    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.meshes = [];
    this.geoms = [];

    this.clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);
    this.colors = ['#00a3e0', '#e5007e', '#ffe500', '#f7f7f2'];
    this.modelMats = this.colors.map(
      (c) =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(c),
          roughness: 0.55,
          metalness: 0,
          flatShading: true,
          clippingPlanes: [this.clip],
          side: THREE.DoubleSide,
        })
    );
    this.transTex = null;
    this.litMat = new THREE.MeshBasicMaterial({ color: 0xffffff, clippingPlanes: [this.clip], side: THREE.DoubleSide });

    // light panel + glow behind the plate
    this.panel = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: true })
    );
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeGlowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.panel.visible = this.glow.visible = false;
    this.scene.add(this.panel, this.glow);

    this.mode = 'model';
    this.visible = [true, true, true, true];
    this.explode = 0;
    this.light = { rgb: [1, 1, 1], intensity: 1 };
    this.size = { w: 100, h: 100, t: 3 };

    this._dirty = true;
    this._running = true;
    this._onScreen = true;
    new ResizeObserver(() => this.resize()).observe(host);
    new IntersectionObserver((e) => {
      this._onScreen = e[0].isIntersecting;
      if (this._onScreen) this.requestRender();
    }).observe(host);
    this.resize();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  requestRender() { this._dirty = true; }

  _loop() {
    requestAnimationFrame(this._loop);
    if (!this._onScreen) return;
    const moved = this.controls.update();
    if (this._dirty || moved) {
      this._dirty = false;
      this.renderer.render(this.scene, this.camera);
    }
  }

  resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  setColors(colors) {
    this.colors = colors.slice();
    colors.forEach((c, i) => this.modelMats[i].color.set(c));
    this.requestRender();
  }

  /** data from the worker */
  setModel(data) {
    const first = this.meshes.length === 0;
    this.meshes.forEach((m) => this.root.remove(m));
    this.geoms.forEach((g) => g.dispose());
    this.meshes = [];
    this.geoms = [];
    data.meshes.forEach((m, i) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
      g.setIndex(new THREE.BufferAttribute(m.indices, 1));
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, this.mode === 'lit' ? this.litMat : this.modelMats[i]);
      mesh.visible = this.visible[i] && m.indices.length > 0;
      this.geoms.push(g);
      this.meshes.push(mesh);
      this.root.add(mesh);
    });

    if (this.transTex) this.transTex.dispose();
    this.transTex = new THREE.DataTexture(data.trans, data.NX, data.NY, THREE.RGBAFormat);
    this.transTex.colorSpace = THREE.SRGBColorSpace;
    this.transTex.magFilter = THREE.LinearFilter;
    this.transTex.minFilter = THREE.LinearFilter;
    this.transTex.needsUpdate = true;
    this.litMat.map = this.transTex;
    this.litMat.needsUpdate = true;

    const w = data.NX * data.pitch, h = data.NY * data.pitch, t = data.zLv[data.zLv.length - 1] || 1;
    const sizeChanged = Math.abs(w - this.size.w) > 1e-3 || Math.abs(h - this.size.h) > 1e-3;
    this.size = { w, h, t };
    this.zMax = t;
    this.panel.scale.set(w * 1.18, h * 1.18, 1);
    this.panel.position.set(w / 2, h / 2, -Math.max(w, h) * 0.12); // light under the flat side
    this.glow.scale.set(w * 2.2, h * 2.2, 1);
    this.glow.position.set(w / 2, h / 2, -Math.max(w, h) * 0.125);
    this.controls.target.set(w / 2, h / 2, t / 2);
    if (first || sizeChanged) this.resetCamera();
    this.applyExplode();
    this.requestRender();
  }

  resetCamera() {
    const { w, h, t } = this.size;
    const r = Math.hypot(w, h) * 0.5;
    const d = r / Math.tan((this.camera.fov * Math.PI) / 360) * 1.25;
    this.controls.target.set(w / 2, h / 2, t / 2);
    // look at the viewing side (relief, +z), slightly from the side
    this.camera.position.set(w / 2 + d * 0.28, h / 2 - d * 0.18, t + d * 0.94);
    this.camera.near = d / 100;
    this.camera.far = d * 20;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  setMode(mode) {
    this.mode = mode;
    const lit = mode === 'lit';
    this.meshes.forEach((m, i) => (m.material = lit ? this.litMat : this.modelMats[i]));
    this.panel.visible = this.glow.visible = lit;
    this.scene.background = lit ? this.bgLit : this.bgModel;
    this.scene.environment = lit ? null : this.envMap;
    this.key.visible = !lit;
    this.renderer.toneMapping = lit ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
    this.applyLight();
  }

  setLight(rgb, intensity) {
    this.light = { rgb, intensity };
    this.applyLight();
  }

  applyLight() {
    const [r, g, b] = this.light.rgb;
    const k = this.light.intensity;
    // srgb → linear for the material colors
    const lin = (v) => Math.pow(v, 2.2);
    this.litMat.color.setRGB(lin(r) * k * 1.6, lin(g) * k * 1.6, lin(b) * k * 1.6, THREE.LinearSRGBColorSpace);
    this.panel.material.color.setRGB(lin(r) * k * 2.2, lin(g) * k * 2.2, lin(b) * k * 2.2, THREE.LinearSRGBColorSpace);
    this.glow.material.color.setRGB(lin(r) * 0.6 * k, lin(g) * 0.6 * k, lin(b) * 0.6 * k, THREE.LinearSRGBColorSpace);
    this.renderer.toneMappingExposure = this.mode === 'lit' ? 1.0 : 1.0;
    this.requestRender();
  }

  setVisible(i, v) {
    this.visible[i] = v;
    if (this.meshes[i]) this.meshes[i].visible = v && this.meshes[i].geometry.index.count > 0;
    this.requestRender();
  }

  setExplode(v) {
    this.explode = v;
    this.applyExplode();
  }

  // explode lays the four bodies out side by side so each can be inspected
  applyExplode() {
    const step = this.size.w * 1.08 * this.explode;
    this.meshes.forEach((m, i) => (m.position.x = (i - 1.5) * step));
    this.requestRender();
  }

  /** f ∈ [0,1]: show material up to that fraction of the height (layer cut) */
  setCut(z) {
    this.clip.constant = z >= this.zMax - 1e-6 ? 1e6 : z + 1e-4;
    this.requestRender();
  }

  screenshot() {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }
}

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(128, 128, 10, 128, 128, 128);
  grd.addColorStop(0, 'rgba(255,255,255,0.9)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.35)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
