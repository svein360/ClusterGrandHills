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
 * - Detects every height change automatically (no manual save button required).
 * - On local `server.mjs`: auto-saves directly to `tour.json` (`POST /__calibrate/save`).
 * - On GitHub Pages (`*.github.io/<repo>/`): auto-commits every change via a serialized
 *   GitHub Contents API queue directly to `tour.json` so ALL viewers worldwide get the
 *   updated calibration persistently.
 * - One-time token setup: open `?calibrate=1&token=<FineGrainedPAT>` once (token is saved
 *   to browser localStorage and stripped from URL immediately), or click "Set Token" once.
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
    this.tokenKey = `svein360_gh_pat_${this.owner || 'default'}`;

    // One-time token capture from URL (?calibrate=1&token=...) -> save to localStorage & strip from URL
    const url = new URL(window.location.href);
    const urlToken = url.searchParams.get('token');
    if (urlToken && urlToken.trim()) {
      try {
        localStorage.setItem(this.tokenKey, urlToken.trim());
      } catch {
        // ignore
      }
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }

    this.currentScene = null;
    this.currentHeight = 1.5;
    this.statusText = this.getIdleStatusText();
    this.saveTimer = null;
    this.ghTimer = null;
    this.ghSha = null;
    this.ghInFlight = false;
    this.ghDirty = false;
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

  getStoredToken() {
    try {
      return localStorage.getItem(this.tokenKey) || '';
    } catch {
      return '';
    }
  }

  getIdleStatusText() {
    if (this.isGitHubPages && !this.getStoredToken()) {
      return 'Set Token GitHub sekali untuk auto-save global ke semua viewer';
    }
    return 'Auto-save aktif · Stik Kiri ↑↓ atur tinggi · Klik stik = Reset';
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
      <button id="cal-token" style="${primaryBtnCss};display:none;">Set Token GitHub</button>
      <span id="cal-status" style="font-weight:500;font-size:12px;color:#334155;">Siap</span>
    `;
    document.body.appendChild(bar);
    this.barEl = bar;
    this.labelEl = bar.querySelector('#cal-label');
    this.valEl = bar.querySelector('#cal-val');
    this.statusEl = bar.querySelector('#cal-status');
    this.tokenBtnEl = bar.querySelector('#cal-token');

    bar.querySelector('#cal-down').addEventListener('click', () => this.stepHeight(-0.05));
    bar.querySelector('#cal-up').addEventListener('click', () => this.stepHeight(0.05));
    bar.querySelector('#cal-reset').addEventListener('click', () => this.resetCurrentScene());
    this.tokenBtnEl.addEventListener('click', () => this.promptTokenOnce());

    this.refreshTokenButton();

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

  refreshTokenButton() {
    if (!this.tokenBtnEl) return;
    const needsToken = this.isGitHubPages && !this.getStoredToken();
    this.tokenBtnEl.style.display = needsToken ? 'inline-block' : 'none';
  }

  promptTokenOnce() {
    const token = window.prompt(
      `Masukkan GitHub Fine-Grained PAT (izin Contents: Read & Write) untuk ${this.owner}/${this.repo}.\nSetelah disimpan sekali, setiap perubahan tinggi otomatis tersimpan global untuk semua viewer:`
    );
    if (!token || !token.trim()) return;
    try {
      localStorage.setItem(this.tokenKey, token.trim());
    } catch {
      // ignore
    }
    this.refreshTokenButton();
    this.statusText = 'Token tersimpan · Auto-save global aktif ✓';
    this.updateDisplays();
    // If there are already local edits, auto-sync them immediately
    if (localStorage.getItem(this.storageKey)) {
      this.ghDirty = true;
      this.flushGitHubAutoSave();
    }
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
    if (!this.ghInFlight) {
      this.statusText = this.getIdleStatusText();
    }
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
    this.saveToLocalStorage(this.currentScene.id, rounded);

    if (this.isGitHubPages) {
      this.ghDirty = true;
      this.statusText = this.getStoredToken()
        ? 'Menyimpan otomatis ke GitHub...'
        : 'Tersimpan lokal · Set Token GitHub agar global';
      this.updateDisplays();
      clearTimeout(this.ghTimer);
      this.ghTimer = setTimeout(() => this.flushGitHubAutoSave(), 1500);
    } else {
      this.statusText = 'Menyimpan ke tour.json...';
      this.updateDisplays();
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.persistLocalServer(this.currentScene.id, rounded), 350);
    }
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

  async persistLocalServer(sceneId, viewerEyeHeight) {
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

  async flushGitHubAutoSave(retryCount = 0) {
    if (this.ghInFlight || !this.ghDirty) return;

    const token = this.getStoredToken();
    if (!token || !this.owner || !this.repo || this.repo === 'default') {
      this.refreshTokenButton();
      return;
    }

    this.ghInFlight = true;
    this.ghDirty = false;
    this.statusText = 'Auto-saving ke GitHub (semua viewer)...';
    this.updateDisplays();

    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/tour.json`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    };

    try {
      if (!this.ghSha) {
        const getRes = await fetch(apiUrl, { headers, cache: 'no-store' });
        if (getRes.status === 401 || getRes.status === 403) {
          localStorage.removeItem(this.tokenKey);
          this.refreshTokenButton();
          throw new Error('Token GitHub tidak valid / kurang izin Contents: Write');
        }
        if (!getRes.ok) throw new Error(`GET tour.json HTTP ${getRes.status}`);
        const meta = await getRes.json();
        this.ghSha = meta.sha;
      }

      const jsonText = JSON.stringify(this.tour, null, 2) + '\n';
      const bytes = new TextEncoder().encode(jsonText);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const contentB64 = btoa(binary);

      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          message: `chore(vr): auto-save calibrated eye height (${this.currentScene?.title || 'scene'})`,
          content: contentB64,
          sha: this.ghSha,
        }),
      });

      if (putRes.status === 409 && retryCount < 2) {
        // SHA changed remotely — refresh SHA and retry once
        this.ghSha = null;
        this.ghInFlight = false;
        this.ghDirty = true;
        await this.flushGitHubAutoSave(retryCount + 1);
        return;
      }

      if (putRes.status === 401 || putRes.status === 403) {
        localStorage.removeItem(this.tokenKey);
        this.refreshTokenButton();
        throw new Error('Token GitHub tidak valid / kurang izin Contents: Write');
      }

      if (!putRes.ok) {
        const errData = await putRes.json().catch(() => ({}));
        throw new Error(errData.message || `HTTP ${putRes.status}`);
      }

      const putData = await putRes.json();
      if (putData?.content?.sha) {
        this.ghSha = putData.content.sha;
      }

      if (!this.ghDirty) {
        localStorage.removeItem(this.storageKey);
      }
      this.statusText = `Tersimpan global ke GitHub (${this.currentHeight.toFixed(2)} m) ✓`;
      this.updateDisplays();
    } catch (err) {
      this.statusText = `Gagal auto-save GitHub: ${err.message}`;
      this.updateDisplays();
    } finally {
      this.ghInFlight = false;
      if (this.ghDirty) {
        clearTimeout(this.ghTimer);
        this.ghTimer = setTimeout(() => this.flushGitHubAutoSave(), 900);
      }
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

    this._pos.copy(this._camPos).addScaledVector(this._camFwd, 1.28);
    this._pos.y = this._camPos.y - 0.24;
    this.mesh.position.lerp(this._pos, 0.14);
    this.mesh.lookAt(this._camPos);
  }
}
