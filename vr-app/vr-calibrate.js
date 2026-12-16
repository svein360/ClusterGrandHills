import * as THREE from './vendor/three.module.min.js';

/**
 * Hidden Quest 3 Height Calibration Helper (active ONLY when `?calibrate=1` is in URL).
 * - Displays a compact frosted-white floating badge in VR & 2D Web mode.
 * - Auto-saves per-scene `viewerEyeHeight` directly to `tour.json` via local `server.mjs`.
 */
export class HeightCalibrator {
  constructor(scene, tour, { onApplyHeight }) {
    this.scene = scene;
    this.tour = tour;
    this.onApplyHeight = onApplyHeight;

    // Detect repo folder from URL path (e.g. /ClusterEmeraldHills4b/ -> ClusterEmeraldHills4b)
    const segs = window.location.pathname.split('/').filter(Boolean);
    this.repo = segs[0] || '';

    this.currentScene = null;
    this.currentHeight = 1.5;
    this.statusText = 'Stik Kiri ↑↓ atur tinggi · Klik stik = Reset';
    this.saveTimer = null;
    this.vrVisible = false;

    // 3D Floating VR HUD badge
    this.canvas = document.createElement('canvas');
    this.canvas.width = 760;
    this.canvas.height = 180;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.58, 0.138),
      new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthTest: false,
      })
    );
    this.mesh.renderOrder = 65;
    this.mesh.visible = false;
    this.scene.add(this.mesh);

    this._camPos = new THREE.Vector3();
    this._camFwd = new THREE.Vector3();
    this._pos = new THREE.Vector3();

    this.init2DBar();
    this.redrawVRBadge();
  }

  init2DBar() {
    const bar = document.createElement('div');
    bar.id = 'calibrate-bar';
    bar.style.cssText = [
      'position:fixed',
      'left:50%',
      'bottom:22px',
      'transform:translateX(-50%)',
      'z-index:40',
      'display:flex',
      'align-items:center',
      'gap:10px',
      'padding:10px 16px',
      'border-radius:999px',
      'background:rgba(255,255,255,0.78)',
      'backdrop-filter:blur(16px)',
      '-webkit-backdrop-filter:blur(16px)',
      'border:1px solid rgba(255,255,255,0.92)',
      'box-shadow:0 0 24px rgba(255,255,255,0.45),0 6px 20px rgba(15,23,42,0.12)',
      'color:#0f172a',
      'font:600 13px/1.2 system-ui,sans-serif',
      'user-select:none',
    ].join(';');

    const btnCss =
      'border:1px solid rgba(15,23,42,0.16);background:rgba(255,255,255,0.85);color:#0f172a;border-radius:999px;padding:6px 12px;font:600 12px system-ui,sans-serif;cursor:pointer;';

    bar.innerHTML = `
      <span id="cal-label">Kalibrasi</span>
      <button id="cal-down" style="${btnCss}">-5 cm</button>
      <strong id="cal-val" style="min-width:58px;text-align:center;font-size:14px;">1.50 m</strong>
      <button id="cal-up" style="${btnCss}">+5 cm</button>
      <button id="cal-reset" style="${btnCss}">Reset</button>
      <span id="cal-status" style="font-weight:500;font-size:12px;color:#334155;">Siap</span>
    `;
    document.body.appendChild(bar);
    this.barEl = bar;
    this.labelEl = bar.querySelector('#cal-label');
    this.valEl = bar.querySelector('#cal-val');
    this.statusEl = bar.querySelector('#cal-status');

    bar.querySelector('#cal-down').addEventListener('click', () => this.stepHeight(-0.05));
    bar.querySelector('#cal-up').addEventListener('click', () => this.stepHeight(0.05));
    bar.querySelector('#cal-reset').addEventListener('click', () => this.resetCurrentScene());

    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        this.stepHeight(0.05);
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        this.stepHeight(-0.05);
      }
    });
  }

  setVRVisible(visible) {
    this.vrVisible = Boolean(visible);
    this.mesh.visible = this.vrVisible;
    if (this.barEl) {
      this.barEl.style.display = this.vrVisible ? 'none' : 'flex';
    }
  }

  setScene(scene, eyeHeight) {
    this.currentScene = scene;
    this.currentHeight = Number(eyeHeight.toFixed(2));
    this.statusText = 'Stik Kiri ↑↓ atur tinggi · Klik stik = Reset';
    this.updateDisplays();
  }

  getDefaultHeight(scene) {
    return scene?.roomGeometry?.type === 'exterior' ? 2.3 : 1.5;
  }

  stepHeight(delta) {
    if (!this.currentScene) return;
    const next = THREE.MathUtils.clamp(this.currentHeight + delta, 0.5, 3.8);
    this.onHeightAdjusted(next);
  }

  resetCurrentScene() {
    if (!this.currentScene) return;
    this.onHeightAdjusted(this.getDefaultHeight(this.currentScene));
  }

  onHeightAdjusted(rawHeight) {
    if (!this.currentScene) return;
    const rounded = Number(THREE.MathUtils.clamp(rawHeight, 0.5, 3.8).toFixed(2));
    this.currentHeight = rounded;
    if (this.currentScene.roomGeometry) {
      this.currentScene.roomGeometry.viewerEyeHeight = rounded;
    }
    this.onApplyHeight?.(rounded);
    this.statusText = 'Menyimpan ke tour.json...';
    this.updateDisplays();
    this.scheduleSave(this.currentScene.id, rounded);
  }

  scheduleSave(sceneId, viewerEyeHeight) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.persistToServer(sceneId, viewerEyeHeight);
    }, 350);
  }

  async persistToServer(sceneId, viewerEyeHeight) {
    // Always store backup in localStorage
    try {
      const key = `svein360_cal_${this.repo}`;
      const saved = JSON.parse(localStorage.getItem(key) || '{}');
      saved[sceneId] = viewerEyeHeight;
      localStorage.setItem(key, JSON.stringify(saved));
    } catch {
      // ignore storage errors
    }

    try {
      const res = await fetch('/__calibrate/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo: this.repo,
          sceneId,
          viewerEyeHeight,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.statusText = `Tersimpan ke tour.json (${viewerEyeHeight.toFixed(2)} m) ✓`;
    } catch {
      this.statusText = `Tersimpan lokal (${viewerEyeHeight.toFixed(2)} m) — server dev tidak aktif`;
    }
    this.updateDisplays();
  }

  updateDisplays() {
    const idx = this.currentScene
      ? this.tour.scenes.findIndex((s) => s.id === this.currentScene.id) + 1
      : 0;
    const total = this.tour.scenes.length;
    const title = this.currentScene?.title || '-';

    if (this.labelEl) {
      this.labelEl.textContent = `${idx}/${total} · ${title}`;
    }
    if (this.valEl) {
      this.valEl.textContent = `${this.currentHeight.toFixed(2)} m`;
    }
    if (this.statusEl) {
      this.statusEl.textContent = this.statusText;
    }
    this.redrawVRBadge(idx, total, title);
  }

  redrawVRBadge(idx = 0, total = this.tour.scenes.length, title = this.currentScene?.title || '-') {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Frosted white pill with soft white glow
    const r = 28;
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.55)';
    ctx.shadowBlur = 18;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
    ctx.beginPath();
    ctx.roundRect(14, 14, w - 28, h - 28, r);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(14, 14, w - 28, h - 28, r);
    ctx.stroke();

    // Header: scene index + name
    ctx.fillStyle = '#334155';
    ctx.font = '600 24px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const header = `KALIBRASI ${idx}/${total} · ${title}`;
    ctx.fillText(header.length > 42 ? header.slice(0, 41) + '…' : header, 40, 52);

    // Big height readout on right
    ctx.fillStyle = '#0f172a';
    ctx.font = '800 44px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${this.currentHeight.toFixed(2)} m`, w - 40, 74);

    // Status line
    ctx.fillStyle = this.statusText.includes('✓') ? '#0f766e' : '#475569';
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(this.statusText, 40, 128);

    this.texture.needsUpdate = true;
  }

  updateVRPose(xrCamera) {
    if (!this.vrVisible) return;
    xrCamera.getWorldPosition(this._camPos);
    xrCamera.getWorldDirection(this._camFwd);
    this._camFwd.y = 0;
    if (this._camFwd.lengthSq() < 0.0001) this._camFwd.set(0, 0, -1);
    this._camFwd.normalize();

    // Position gently below eye level, just above the floating VR menu dock
    this._pos.copy(this._camPos).addScaledVector(this._camFwd, 1.28);
    this._pos.y = this._camPos.y - 0.22;
    this.mesh.position.lerp(this._pos, 0.14);
    this.mesh.lookAt(this._camPos);
  }
}
