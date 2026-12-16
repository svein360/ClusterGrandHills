import * as THREE from './vendor/three.module.min.js';

const PANEL_W = 1600;
const PANEL_H = 1040;

function drawImageCover(ctx, img, x, y, w, h) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * Minimalist Frosted-White Semi-Transparent 3D Spatial Menu for Meta Quest 3 VR.
 * - Tab 1: Ruangan (4x2 visual thumbnail cards grouped by unit/floor)
 * - Tab 2: Denah / Floorplan (interactive clickable room pins & live viewing radar)
 * - Raised ergonomic floating dock pill at -16.8° below eye level
 */
export class VRSpatialMenu {
  constructor(renderer, scene, { tour, onSelectScene, onToggleAudio, onExitVR }) {
    this.renderer = renderer;
    this.scene = scene;
    this.tour = tour;
    this.callbacks = { onSelectScene, onToggleAudio, onExitVR };

    this.open = false;
    this.activeTab = 'rooms';
    this.activeGroupIndex = 0;
    this.activeMapIndex = 0;
    this.buttons = [];
    this.hoverBtnId = null;

    this.state = {
      sceneId: tour.defaultSceneId,
      audioOn: false,
      cameraYawDeg: 0,
    };

    this.thumbImages = new Map();
    for (const sc of tour.scenes || []) {
      const src = sc.thumbnail || sc.smallThumbnail;
      if (!src) continue;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.thumbImages.set(sc.id, img);
        if (this.open && this.activeTab === 'rooms') this.redraw();
      };
      img.src = src;
    }

    this.mapImages = new Map();
    for (const m of tour.maps || []) {
      if (!m.image) continue;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.mapImages.set(m.id, img);
        if (this.open && this.activeTab === 'map') this.redraw();
      };
      img.src = m.image;
    }

    this.canvas = document.createElement('canvas');
    this.canvas.width = PANEL_W;
    this.canvas.height = PANEL_H;
    this.ctx = this.canvas.getContext('2d');

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());

    const slateGeom = new THREE.PlaneGeometry(1.36, 1.36 * (PANEL_H / PANEL_W));
    const slateMat = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.panelMesh = new THREE.Mesh(slateGeom, slateMat);
    this.panelMesh.visible = false;
    this.panelMesh.renderOrder = 60;
    this.panelMesh.userData = { type: 'vr-menu-panel' };
    scene.add(this.panelMesh);

    // Raised ergonomic frosted-white floating dock pill
    this.dockCanvas = document.createElement('canvas');
    this.dockCanvas.width = 560;
    this.dockCanvas.height = 120;
    this.dockTex = new THREE.CanvasTexture(this.dockCanvas);
    this.dockTex.colorSpace = THREE.SRGBColorSpace;
    this.drawDock(false);

    this.dockMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.32, 0.32 * (120 / 560)),
      new THREE.MeshBasicMaterial({
        map: this.dockTex,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        side: THREE.DoubleSide,
      })
    );
    this.dockMesh.visible = false;
    this.dockMesh.renderOrder = 55;
    this.dockMesh.userData = { type: 'vr-menu-dock' };
    scene.add(this.dockMesh);

    this.dockYaw = null;
    this.panelYaw = null;
    this._camPos = new THREE.Vector3();
    this._forward = new THREE.Vector3();
  }

  drawDock(hovered) {
    const c = this.dockCanvas;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);

    ctx.save();
    ctx.shadowColor = hovered ? 'rgba(255, 255, 255, 0.9)' : 'rgba(255, 255, 255, 0.6)';
    ctx.shadowBlur = hovered ? 22 : 14;
    ctx.fillStyle = hovered ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    ctx.roundRect(18, 18, c.width - 36, c.height - 36, 42);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(18, 18, c.width - 36, c.height - 36, 42);
    ctx.stroke();

    ctx.fillStyle = '#18181b';
    ctx.font = '600 30px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.open ? 'Tutup Menu' : 'Menu Ruangan & Denah', c.width / 2, c.height / 2 + 1);
    this.dockTex.needsUpdate = true;
  }

  setVRVisible(isPresenting) {
    this.dockMesh.visible = isPresenting;
    if (!isPresenting) {
      this.open = false;
      this.panelMesh.visible = false;
      this.dockYaw = null;
      this.panelYaw = null;
    }
  }

  toggle(camera) {
    this.open = !this.open;
    this.panelMesh.visible = this.open;
    this.drawDock(false);
    if (this.open && camera) {
      this.placeInFrontOf(camera);
      this.redraw();
    }
  }

  close() {
    this.open = false;
    this.panelMesh.visible = false;
    this.drawDock(false);
  }

  placeInFrontOf(camera) {
    const camPos = this._camPos;
    const forward = this._forward;
    camera.getWorldPosition(camPos);
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) forward.set(0, 0, -1);
    forward.normalize();

    this.panelYaw = Math.atan2(forward.x, -forward.z);
    this.panelMesh.position.set(
      camPos.x + Math.sin(this.panelYaw) * 1.48,
      camPos.y - 0.03,
      camPos.z - Math.cos(this.panelYaw) * 1.48
    );
    this.panelMesh.lookAt(camPos.x, camPos.y - 0.02, camPos.z);
  }

  onRigTurn(deltaDeg, camera) {
    const deltaRad = THREE.MathUtils.degToRad(deltaDeg);
    if (this.dockYaw !== null) {
      this.dockYaw += deltaRad;
    }
    if (this.open && this.panelYaw !== null) {
      this.panelYaw += deltaRad;
      if (camera) {
        camera.getWorldPosition(this._camPos);
        this.panelMesh.position.set(
          this._camPos.x + Math.sin(this.panelYaw) * 1.48,
          this._camPos.y - 0.03,
          this._camPos.z - Math.cos(this.panelYaw) * 1.48
        );
        this.panelMesh.lookAt(this._camPos.x, this._camPos.y - 0.02, this._camPos.z);
      }
    }
  }

  updateDock(camera) {
    if (!this.dockMesh.visible) return;
    const camPos = this._camPos;
    const forward = this._forward;
    camera.getWorldPosition(camPos);
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) forward.set(0, 0, -1);
    forward.normalize();

    const targetYaw = Math.atan2(forward.x, -forward.z);
    if (this.dockYaw === null) {
      this.dockYaw = targetYaw;
    } else {
      let diff = targetYaw - this.dockYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.dockYaw += diff * 0.16;
    }

    this.dockMesh.position.set(
      camPos.x + Math.sin(this.dockYaw) * 0.68,
      Math.max(0.06, camPos.y - 1.48),
      camPos.z - Math.cos(this.dockYaw) * 0.68
    );
    this.dockMesh.lookAt(camPos);
  }

  updateState(partial) {
    Object.assign(this.state, partial);
    if (partial.sceneId) {
      const sc = this.tour.scenes.find((s) => s.id === partial.sceneId);
      if (sc?.mapPin?.mapId) {
        const idx = this.tour.maps.findIndex((m) => m.id === sc.mapPin.mapId);
        if (idx >= 0) this.activeMapIndex = idx;
      }
      const gIdx = this.tour.groups.findIndex((g) => g.items.some((i) => i.sceneId === partial.sceneId));
      if (gIdx >= 0) this.activeGroupIndex = gIdx;
    }
    if (this.open) this.redraw();
  }

  getInteractiveMeshes() {
    const list = [];
    if (this.dockMesh.visible) list.push(this.dockMesh);
    if (this.open && this.panelMesh.visible) list.push(this.panelMesh);
    return list;
  }

  handleHover(hit) {
    if (!hit) {
      if (this.hoverBtnId !== null) {
        this.hoverBtnId = null;
        this.drawDock(false);
        if (this.open) this.redraw();
      }
      return;
    }
    if (hit.object === this.dockMesh) {
      if (this.hoverBtnId !== '__dock__') {
        this.hoverBtnId = '__dock__';
        this.drawDock(true);
      }
      return;
    }
    if (hit.object === this.panelMesh && hit.uv) {
      const px = hit.uv.x * PANEL_W;
      const py = (1 - hit.uv.y) * PANEL_H;
      const found = this.buttons.find(
        (b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h
      );
      const nextId = found?.id || null;
      if (nextId !== this.hoverBtnId) {
        this.hoverBtnId = nextId;
        this.drawDock(false);
        this.redraw();
      }
    }
  }

  handleSelect(hit, camera) {
    if (!hit) return false;
    if (hit.object === this.dockMesh) {
      this.toggle(camera);
      return true;
    }
    if (hit.object === this.panelMesh && hit.uv) {
      const px = hit.uv.x * PANEL_W;
      const py = (1 - hit.uv.y) * PANEL_H;
      const btn = this.buttons.find(
        (b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h
      );
      if (btn?.action) {
        btn.action();
        this.redraw();
        return true;
      }
    }
    return false;
  }

  addButton({ id, x, y, w, h, label, active = false, accent = false, action }) {
    const ctx = this.ctx;
    const isHov = this.hoverBtnId === id;

    ctx.save();
    if (active || isHov) {
      ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
      ctx.shadowBlur = active ? 18 : 12;
    }
    ctx.fillStyle = active
      ? 'rgba(255, 255, 255, 0.96)'
      : accent
        ? isHov ? 'rgba(254, 226, 226, 0.94)' : 'rgba(255, 238, 238, 0.72)'
        : isHov
          ? 'rgba(255, 255, 255, 0.82)'
          : 'rgba(255, 255, 255, 0.48)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 18);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = active || isHov ? '#ffffff' : 'rgba(255, 255, 255, 0.78)';
    ctx.lineWidth = active || isHov ? 3 : 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 18);
    ctx.stroke();

    ctx.fillStyle = accent ? '#b91c1c' : active ? '#09090b' : '#27272a';
    ctx.font = `${active ? '700' : '600'} 25px system-ui, -apple-system, Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = label.length > 26 ? `${label.slice(0, 24)}...` : label;
    ctx.fillText(text, x + w / 2, y + h / 2 + 1);

    this.buttons.push({ id, x, y, w, h, action });
  }

  redraw() {
    const ctx = this.ctx;
    this.buttons = [];

    ctx.clearRect(0, 0, PANEL_W, PANEL_H);

    // Outer semi-transparent frosted white glass panel with soft white glow
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.55)';
    ctx.shadowBlur = 24;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.76)';
    ctx.beginPath();
    ctx.roundRect(22, 22, PANEL_W - 44, PANEL_H - 44, 34);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(22, 22, PANEL_W - 44, PANEL_H - 44, 34);
    ctx.stroke();

    // Header title
    const currentScene = this.tour.scenes.find((s) => s.id === this.state.sceneId);
    ctx.fillStyle = '#52525b';
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.tour.title.toUpperCase(), 60, 68);

    ctx.fillStyle = '#18181b';
    ctx.font = '700 36px system-ui, sans-serif';
    ctx.fillText(currentScene?.title || '', 60, 114);

    // Header right-side quick controls (Audio, Exit VR, Close)
    let rightX = PANEL_W - 60;
    const closeW = 132;
    rightX -= closeW;
    this.addButton({
      id: 'close',
      x: rightX,
      y: 52,
      w: closeW,
      h: 64,
      label: 'Tutup',
      action: () => this.close(),
    });

    const exitW = 186;
    rightX -= exitW + 14;
    this.addButton({
      id: 'exit-vr',
      x: rightX,
      y: 52,
      w: exitW,
      h: 64,
      label: 'Keluar VR',
      accent: true,
      action: () => this.callbacks.onExitVR?.(),
    });

    if (this.tour.audio) {
      const audioW = 196;
      rightX -= audioW + 14;
      this.addButton({
        id: 'audio-toggle',
        x: rightX,
        y: 52,
        w: audioW,
        h: 64,
        label: this.state.audioOn ? 'Audio: On' : 'Audio: Off',
        active: this.state.audioOn,
        action: () => this.callbacks.onToggleAudio?.(),
      });
    }

    // 2 Main Tabs: Ruangan & Denah (Floorplan)
    const tabs = [
      { id: 'rooms', label: 'Ruangan' },
      { id: 'map', label: 'Denah (Floorplan)' },
    ];
    tabs.forEach((t, idx) => {
      this.addButton({
        id: `tab-${t.id}`,
        x: 60 + idx * 355,
        y: 160,
        w: 338,
        h: 64,
        label: t.label,
        active: this.activeTab === t.id,
        action: () => {
          this.activeTab = t.id;
        },
      });
    });

    if (this.activeTab === 'rooms') {
      this.drawRoomsTab();
    } else {
      this.drawMapTab();
    }

    this.texture.needsUpdate = true;
  }

  drawRoomsTab() {
    const ctx = this.ctx;
    const groups = this.tour.groups || [];

    // Group selector pills
    let gx = 60;
    groups.forEach((g, idx) => {
      const w = Math.min(306, Math.max(190, g.label.length * 15 + 48));
      this.addButton({
        id: `grp-${idx}`,
        x: gx,
        y: 250,
        w,
        h: 58,
        label: g.label,
        active: idx === this.activeGroupIndex,
        action: () => {
          this.activeGroupIndex = idx;
        },
      });
      gx += w + 14;
    });

    const activeGroup = groups[this.activeGroupIndex];
    const items = activeGroup?.items || [];

    // 4-column x 2-row visual thumbnail card grid
    const cols = 4;
    const gap = 22;
    const startX = 60;
    const startY = 336;
    const cardW = Math.floor((PANEL_W - startX * 2 - gap * (cols - 1)) / cols);
    const cardH = 300;
    const imgH = 220;
    const radius = 20;

    items.slice(0, 8).forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = startX + col * (cardW + gap);
      const y = startY + row * (cardH + gap);
      const btnId = `scene-${item.sceneId}`;
      const isActive = item.sceneId === this.state.sceneId;
      const isHov = this.hoverBtnId === btnId;

      ctx.save();
      if (isActive || isHov) {
        ctx.shadowColor = 'rgba(255, 255, 255, 0.9)';
        ctx.shadowBlur = 18;
      }
      ctx.beginPath();
      ctx.roundRect(x, y, cardW, cardH, radius);
      ctx.fillStyle = isActive
        ? 'rgba(255, 255, 255, 0.96)'
        : isHov
          ? 'rgba(255, 255, 255, 0.88)'
          : 'rgba(255, 255, 255, 0.66)';
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, cardW, cardH, radius);
      ctx.clip();

      const thumbImg = this.thumbImages.get(item.sceneId);
      if (thumbImg) {
        drawImageCover(ctx, thumbImg, x, y, cardW, imgH);
      } else {
        ctx.fillStyle = 'rgba(228, 228, 231, 0.8)';
        ctx.fillRect(x, y, cardW, imgH);
      }

      if (isActive) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.beginPath();
        ctx.roundRect(x + 14, y + 14, 92, 34, 12);
        ctx.fill();
        ctx.fillStyle = '#18181b';
        ctx.font = '700 18px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('AKTIF', x + 60, y + 32);
      }

      ctx.fillStyle = isActive ? '#09090b' : '#27272a';
      ctx.font = `${isActive ? '700' : '600'} 24px system-ui, -apple-system, Segoe UI, sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const label = item.label.length > 22 ? `${item.label.slice(0, 20)}...` : item.label;
      ctx.fillText(label, x + 18, y + imgH + (cardH - imgH) / 2);

      ctx.restore();

      ctx.beginPath();
      ctx.roundRect(x, y, cardW, cardH, radius);
      ctx.strokeStyle = isActive || isHov ? '#ffffff' : 'rgba(255, 255, 255, 0.82)';
      ctx.lineWidth = isActive || isHov ? 4 : 2;
      ctx.stroke();

      this.buttons.push({
        id: btnId,
        x,
        y,
        w: cardW,
        h: cardH,
        action: () => {
          this.callbacks.onSelectScene?.(item.sceneId);
          this.close();
        },
      });
    });
  }

  drawMapTab() {
    const ctx = this.ctx;
    const maps = this.tour.maps || [];
    maps.forEach((m, idx) => {
      this.addButton({
        id: `map-${m.id}`,
        x: 60 + idx * 290,
        y: 250,
        w: 276,
        h: 58,
        label: m.label,
        active: idx === this.activeMapIndex,
        action: () => {
          this.activeMapIndex = idx;
        },
      });
    });

    const map = maps[this.activeMapIndex];
    if (!map) return;

    const boxX = 60;
    const boxY = 334;
    const boxW = PANEL_W - 120;
    const boxH = PANEL_H - 392;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 20);
    ctx.fill();

    const img = this.mapImages.get(map.id);
    if (!img) {
      ctx.fillStyle = '#52525b';
      ctx.font = '500 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Memuat gambar denah...', boxX + boxW / 2, boxY + boxH / 2);
      return;
    }

    const scale = Math.min((boxW - 40) / map.width, (boxH - 40) / map.height);
    const drawW = map.width * scale;
    const drawH = map.height * scale;
    const ox = boxX + (boxW - drawW) / 2;
    const oy = boxY + (boxH - drawH) / 2;
    ctx.drawImage(img, ox, oy, drawW, drawH);

    for (const pin of map.pins || []) {
      const px = ox + pin.x * scale;
      const py = oy + pin.y * scale;
      const isCurrent = pin.sceneId === this.state.sceneId;
      const btnId = `mappin-${pin.sceneId}`;
      const isHov = this.hoverBtnId === btnId;

      if (isCurrent) {
        const rad = ((this.state.cameraYawDeg + (pin.angle || 0) - 90) * Math.PI) / 180;
        ctx.fillStyle = 'rgba(24, 24, 27, 0.22)';
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.arc(px, py, 64, rad - 0.45, rad + 0.45);
        ctx.closePath();
        ctx.fill();
      }

      ctx.save();
      if (isCurrent || isHov) {
        ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
        ctx.shadowBlur = 14;
      }
      ctx.fillStyle = isCurrent ? '#ffffff' : isHov ? '#52525b' : '#27272a';
      ctx.beginPath();
      ctx.arc(px, py, isCurrent || isHov ? 19 : 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isCurrent ? '#18181b' : '#ffffff';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.restore();

      this.buttons.push({
        id: btnId,
        x: px - 28,
        y: py - 28,
        w: 56,
        h: 56,
        action: () => {
          this.callbacks.onSelectScene?.(pin.sceneId);
          this.close();
        },
      });
    }
  }

  dispose() {
    this.panelMesh.geometry.dispose();
    this.panelMesh.material.dispose();
    this.texture.dispose();
    this.dockMesh.geometry.dispose();
    this.dockMesh.material.dispose();
    this.dockTex.dispose();
  }
}
