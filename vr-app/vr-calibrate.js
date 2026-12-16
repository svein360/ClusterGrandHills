import * as THREE from './vendor/three.module.min.js';

/**
 * Returns the storage key & detected GitHub Pages repo info from the current URL.
 */
export function getCalibrationContext() {
  const segs = window.location.pathname.split('/').filter(Boolean);
  const repo = segs[0] || 'default';
  const host = window.location.hostname || '';
  const ghMatch = host.match(/^([^.]+)\.github\.io$/i);
  const isGitHubPages = Boolean(ghMatch);
  const owner = ghMatch ? ghMatch[1] : '';
  const storageKey = `svein360_cal_${repo}`;
  return { repo, owner, isGitHubPages, storageKey };
}

/**
 * Loads any locally persisted calibration overrides from localStorage into `tour.scenes`.
 * Makes calibration persistent across page reloads on GitHub Pages (per browser/Quest).
 */
export function applySavedLocalCalibration(tour) {
  const { storageKey } = getCalibrationContext();
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return 0;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return 0;
    let applied = 0;
    for (const scene of tour.scenes || []) {
      const h = Number(saved[scene.id]);
      if (Number.isFinite(h) && h >= 0.5 && h <= 4.5) {
        scene.roomGeometry = scene.roomGeometry || {};
        scene.roomGeometry.viewerEyeHeight = Number(h.toFixed(2));
        applied++;
      }
    }
    return applied;
  } catch {
    return 0;
  }
}

/**
 * Hidden Quest 3 Height Calibration Helper (active ONLY when `?calibrate=1` is in URL).
 * - Displays a compact frosted-white floating badge in VR & 2D Web mode.
 * - Persists per-scene `viewerEyeHeight` automatically to:
 *   1. Local `server.mjs` (`POST /__calibrate/save`) when running locally,
 *   2. Browser `localStorage` (persistent across reloads on GitHub Pages),
 *   3. Direct GitHub Contents API commit (`Simpan ke GitHub`) or `Download tour.json`
 *      for global persistence across all GitHub Pages visitors.
 */
export class HeightCalibrator {
  constructor(scene, tour, { onApplyHeight }) {
    this.scene = scene;
    this.tour = tour;
    this.onApplyHeight = onApplyHeight;

    const ctx = getCalibrationContext();
    this.repo = ctx.repo;
    this.owner = ctx.owner;
    this.isGitHubPages = ctx.isGitHubPages;
    this.storageKey = ctx.storageKey;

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
      'flex-wrap:wrap',
      'justify-content:center',
      'align-items:center',
      'gap:8px',
      'max-width:94vw',
      'padding:10px 16px',
      'border-radius:20px',
      'background:rgba(255,255,255,0.82)',
      'backdrop-filter:blur(16px)',
      '-webkit-backdrop-filter:blur(16px)',
      'border:1px solid rgba(255,255,255,0.95)',
      'box-shadow:0 0 24px rgba(255,255,255,0.45),0 6px 20px rgba(15,23,42,0.12)',
      'color:#0f172a',
      'font:600 13px/1.2 system-ui,sans-serif',
      'user-select:none',
    ].join(';');

    const btnCss =
      'border:1px solid rgba(15,23,42,0.16);background:rgba(255,255,255,0.9);color:#0f172a;border-radius:999px;padding:6px 11px;font:600 12px system-ui,sans-serif;cursor:pointer;';
    const primaryBtnCss =
      'border:1px solid rgba(15,23,42,0.22);background:#0f172a;color:#ffffff;border-radius:999px;padding:6px 12px;font:600 12px system-ui,sans-serif;cursor:pointer;';

    bar.innerHTML = `
      <span id="cal-label">Kalibrasi</span>
      <button id="cal-down" style="${btnCss}">-5 cm</button>
      <strong id="cal-val" style="min-width:56px;text-align:center;font-size:14px;">1.50 m</strong>
      <button id="cal-up" style="${btnCss}">+5 cm</button>
      <button id="cal-reset" style="${btnCss}">Reset</button>
      <button id="cal-gh-save" style="${primaryBtnCss}" title="Commit langsung ke tour.json di GitHub agar permanen untuk semua user">Simpan ke GitHub</button>
      <button id="cal-download" style="${btnCss}" title="Unduh file tour.json hasil kalibrasi">Download JSON</button>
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
    bar.querySelector('#cal-gh-save').addEventListener('click', () => this.commitToGitHub());
    bar.querySelector('#cal-download').addEventListener('click', () => this.downloadTourJson());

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
    const next = THREE.MathUtils.clamp(this.currentHeight + delta, 0.5, 4.5);
    this.onHeightAdjusted(next);
  }

  resetCurrentScene() {
    if (!this.currentScene) return;
    this.onHeightAdjusted(this.getDefaultHeight(this.currentScene));
  }

  onHeightAdjusted(rawHeight) {
    if (!this.currentScene) return;
    const rounded = Number(THREE.MathUtils.clamp(rawHeight, 0.5, 4.5).toFixed(2));
    this.currentHeight = rounded;
    if (this.currentScene.roomGeometry) {
      this.currentScene.roomGeometry.viewerEyeHeight = rounded;
    }
    this.onApplyHeight?.(rounded);
    this.statusText = 'Menyimpan...';
    this.updateDisplays();
    this.scheduleSave(this.currentScene.id, rounded);
  }

  scheduleSave(sceneId, viewerEyeHeight) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.persist(sceneId, viewerEyeHeight);
    }, 350);
  }

  saveToLocalStorage(sceneId, viewerEyeHeight) {
    try {
      const saved = JSON.parse(localStorage.getItem(this.storageKey) || '{}');
      saved[sceneId] = viewerEyeHeight;
      localStorage.setItem(this.storageKey, JSON.stringify(saved));
    } catch {
      // ignore storage errors
    }
  }

  async persist(sceneId, viewerEyeHeight) {
    // 1. Always persist locally in browser/Quest localStorage (survives reload on GitHub Pages)
    this.saveToLocalStorage(sceneId, viewerEyeHeight);

    // 2. If running on GitHub Pages, localStorage is active immediately; user can commit globally via "Simpan ke GitHub"
    if (this.isGitHubPages) {
      this.statusText = `Tersimpan di perangkat (${viewerEyeHeight.toFixed(2)} m) ✓ · Klik "Simpan ke GitHub" untuk permanen global`;
      this.updateDisplays();
      return;
    }

    // 3. When running on local dev server.mjs, also write straight into tour.json on PC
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
      this.statusText = `Tersimpan di perangkat (${viewerEyeHeight.toFixed(2)} m) ✓`;
    }
    this.updateDisplays();
  }

  downloadTourJson() {
    const json = JSON.stringify(this.tour, null, 2) + '\n';
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tour.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.statusText = 'tour.json berhasil diunduh ✓';
    this.updateDisplays();
  }

  async commitToGitHub() {
    let owner = this.owner || localStorage.getItem('svein360_gh_owner') || '';
    let repo = this.repo && this.repo !== 'default' ? this.repo : localStorage.getItem('svein360_gh_repo') || '';

    if (!owner || !repo) {
      const slug = window.prompt(
        'Masukkan target repo GitHub (format: owner/repo, misal svein360/ClusterGrandHills):',
        owner && repo ? `${owner}/${repo}` : 'svein360/ClusterGrandHills'
      );
      if (!slug || !slug.includes('/')) return;
      [owner, repo] = slug.trim().split('/');
      localStorage.setItem('svein360_gh_owner', owner);
      localStorage.setItem('svein360_gh_repo', repo);
    }

    const tokenKey = `svein360_gh_pat_${owner}`;
    let token = localStorage.getItem(tokenKey) || '';
    if (!token) {
      token = window.prompt(
        `Masukkan GitHub Fine-Grained PAT (izin Contents: Read & Write) untuk ${owner}/${repo}.\nToken hanya disimpan di browser ini (localStorage), tidak pernah di-commit:`
      );
      if (!token) return;
      token = token.trim();
      localStorage.setItem(tokenKey, token);
    }

    this.statusText = `Menyimpan ke GitHub (${owner}/${repo})...`;
    this.updateDisplays();

    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/tour.json`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    };

    try {
      const getRes = await fetch(apiUrl, { headers });
      if (getRes.status === 401 || getRes.status === 403) {
        localStorage.removeItem(tokenKey);
        throw new Error('Token tidak valid atau kurang izin Contents: Write (token dihapus, silakan coba lagi).');
      }
      if (!getRes.ok) throw new Error(`Gagal baca tour.json (HTTP ${getRes.status})`);
      const meta = await getRes.json();

      const jsonText = JSON.stringify(this.tour, null, 2) + '\n';
      const bytes = new TextEncoder().encode(jsonText);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const contentB64 = btoa(binary);

      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          message: 'chore(vr): update calibrated Quest 3 eye heights from GitHub Pages',
          content: contentB64,
          sha: meta.sha,
        }),
      });
      if (!putRes.ok) {
        const errData = await putRes.json().catch(() => ({}));
        throw new Error(errData.message || `HTTP ${putRes.status}`);
      }

      // Clear local overrides since repo tour.json is now the source of truth
      localStorage.removeItem(this.storageKey);
      this.statusText = `Tersimpan permanen di GitHub (${owner}/${repo}) ✓ — deploy ~30 dtk`;
      this.updateDisplays();
    } catch (err) {
      this.statusText = `Gagal simpan ke GitHub: ${err.message}`;
      this.updateDisplays();
    }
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
    const statusShort =
      this.statusText.length > 52 ? this.statusText.slice(0, 51) + '…' : this.statusText;
    ctx.fillText(statusShort, 40, 128);

    this.texture.needsUpdate = true;
  }

  updateVRPose(xrCamera) {
    if (!this.vrVisible) return;
    xrCamera.getWorldPosition(this._camPos);
    xrCamera.getWorldDirection(this._camFwd);
    this._camFwd.y = 0;
    if (this._camFwd.lengthSq() < 0.0001) this._camFwd.set(0, 0, -1);
    this._camFwd.normalize();

    // Position gently below eye level
    this._pos.copy(this._camPos).addScaledVector(this._camFwd, 1.28);
    this._pos.y = this._camPos.y - 0.24;
    this.mesh.position.lerp(this._pos, 0.14);
    this.mesh.lookAt(this._camPos);
  }
}
