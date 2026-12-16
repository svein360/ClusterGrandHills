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
 * High-DPI Interactive 3D Spatial Menu inside Meta Quest 3 VR.
 * Streamlined to 2 core tabs:
 * - Tab 1: Ruangan (4x2 visual thumbnail cards grouped by unit/floor)
 * - Tab 2: Denah / Floorplan (interactive clickable room pins & live viewing radar)
 * Plus a raised, ergonomic floating dock pill at -16.8° below eye level.
 */
export class VRSpatialMenu {
  constructor(renderer, scene, { tour, onSelectScene, onToggleAudio, onExitVR }) {
    this.renderer = renderer;
    this.scene = scene;
    this.tour = tour;
    this.callbacks = { onSelectScene, onToggleAudio, onExitVR };

    this.open = false;
    this.activeTab = 'rooms'; // 'rooms' | 'map'
    this.activeGroupIndex = 0;
    this.activeMapIndex = 0;
    this.buttons = [];
    this.hoverBtnId = null;

    this.state = {
      sceneId: tour.defaultSceneId,
      audioOn: false,
      cameraYawDeg: 0,
    };

    // Preload room thumbnails for VR room cards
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

    // Preload floorplan images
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

    // Main spatial slate canvas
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

    // Raised ergonomic floating dock pill (-16.8° below horizon)
    this.dockCanvas = document.createElement('canvas');
    this.dockCanvas.width = 560;
    this.dockCanvas.height = 112;
    this.dockTex = new THREE.CanvasTexture(this.dockCanvas);
    this.dockTex.colorSpace = THREE.SRGBColorSpace;
    this.drawDock(false);

    this.dockMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.44, 0.44 * (112 / 560)),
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
  }

  drawDock(hovered) {
    const c = this.dockCanvas;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = hovered ? 'rgba(14, 165, 233, 0.94)' : 'rgba(15, 23, 42, 0.86)';
    ctx.beginPath();
    ctx.roundRect(10, 10, c.width - 20, c.height - 20, 44);
    ctx.fill();
    ctx.strokeStyle = hovered ? '#ffffff' : 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 32px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.open ? 'Tutup Menu' : 'Menu Ruangan & Denah', c.width / 2, c.height / 2 + 2);
    this.dockTex.needsUpdate = true;
  }

  setVRVisible(isPresenting) {
    this.dockMesh.visible = isPresenting;
    if (!isPresenting) {
      this.open = false;
      this.panelMesh.visible = false;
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
    const camPos = new THREE.Vector3();
    const forward = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) forward.set(0, 0, -1);
    forward.normalize();

    this.panelMesh.position.copy(camPos).addScaledVector(forward, 1.48);
    this.panelMesh.position.y = camPos.y - 0.03;
    this.panelMesh.lookAt(camPos.x, camPos.y - 0.02, camPos.z);
  }

  updateDock(camera) {
    if (!this.dockMesh.visible) return;
    const camPos = new THREE.Vector3();
    const forward = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) forward.set(0, 0, -1);
    forward.normalize();

    // Raised from -0.72m (-28°) to -0.40m (-16.8°) for comfortable Quest 3 viewing & pointing
    const targetPos = camPos.clone().addScaledVector(forward, 1.32);
    targetPos.y = camPos.y - 0.40;
    this.dockMesh.position.lerp(targetPos, 0.08);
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
    ctx.fillStyle = active
      ? '#0284c7'
      : accent
        ? isHov ? '#ef4444' : '#b91c1c'
        : isHov
          ? 'rgba(56, 189, 248, 0.34)'
          : 'rgba(30, 41, 59, 0.92)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 18);
    ctx.fill();

    ctx.strokeStyle = active || isHov ? '#7dd3fc' : 'rgba(148, 163, 184, 0.32)';
    ctx.lineWidth = active || isHov ? 3 : 2;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 26px system-ui, -apple-system, Segoe UI, sans-serif';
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

    // Outer rounded glass slate
    ctx.fillStyle = 'rgba(11, 17, 30, 0.95)';
    ctx.beginPath();
    ctx.roundRect(12, 12, PANEL_W - 24, PANEL_H - 24, 34);
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Header title
    const currentScene = this.tour.scenes.find((s) => s.id === this.state.sceneId);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '700 24px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.tour.title.toUpperCase(), 54, 58);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 38px system-ui, sans-serif';
    ctx.fillText(currentScene?.title || '', 54, 106);

    // Header right-side quick controls (Audio, Exit VR, Close)
    let rightX = PANEL_W - 54;
    const closeW = 136;
    rightX -= closeW;
    this.addButton({
      id: 'close',
      x: rightX,
      y: 44,
      w: closeW,
      h: 68,
      label: 'Tutup',
      action: () => this.close(),
    });

    const exitW = 190;
    rightX -= exitW + 14;
    this.addButton({
      id: 'exit-vr',
      x: rightX,
      y: 44,
      w: exitW,
      h: 68,
      label: 'Keluar VR',
      accent: true,
      action: () => this.callbacks.onExitVR?.(),
    });

    if (this.tour.audio) {
      const audioW = 200;
      rightX -= audioW + 14;
      this.addButton({
        id: 'audio-toggle',
        x: rightX,
        y: 44,
        w: audioW,
        h: 68,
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
        x: 54 + idx * 365,
        y: 154,
        w: 345,
        h: 68,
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
    let gx = 54;
    groups.forEach((g, idx) => {
      const w = Math.min(310, Math.max(195, g.label.length * 15 + 48));
      this.addButton({
        id: `grp-${idx}`,
        x: gx,
        y: 248,
        w,
        h: 60,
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

    // 4-column x 2-row visual thumbnail card grid (fits up to 8 rooms cleanly)
    const cols = 4;
    const gap = 24;
    const startX = 54;
    const startY = 336;
    const cardW = Math.floor((PANEL_W - startX * 2 - gap * (cols - 1)) / cols);
    const cardH = 304;
    const imgH = 222;
    const radius = 20;

    items.slice(0, 8).forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = startX + col * (cardW + gap);
      const y = startY + row * (cardH + gap);
      const btnId = `scene-${item.sceneId}`;
      const isActive = item.sceneId === this.state.sceneId;
      const isHov = this.hoverBtnId === btnId;

      // Card container
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, cardW, cardH, radius);
      ctx.fillStyle = isActive
        ? 'rgba(2, 132, 199, 0.35)'
        : isHov
          ? 'rgba(30, 58, 95, 0.95)'
          : 'rgba(22, 33, 52, 0.96)';
      ctx.fill();
      ctx.clip();

      // Thumbnail area
      const thumbImg = this.thumbImages.get(item.sceneId);
      if (thumbImg) {
        drawImageCover(ctx, thumbImg, x, y, cardW, imgH);
      } else {
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(x, y, cardW, imgH);
      }

      // Subtle bottom gradient on image for depth
      const grad = ctx.createLinearGradient(x, y + imgH - 64, x, y + imgH);
      grad.addColorStop(0, 'rgba(11, 17, 30, 0)');
      grad.addColorStop(1, 'rgba(11, 17, 30, 0.72)');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y + imgH - 64, cardW, 64);

      // Active room badge
      if (isActive) {
        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        ctx.roundRect(x + 14, y + 14, 96, 36, 12);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 20px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('AKTIF', x + 62, y + 33);
      }

      // Room label footer
      ctx.fillStyle = isActive ? '#e0f2fe' : '#f8fafc';
      ctx.font = '700 25px system-ui, -apple-system, Segoe UI, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const label = item.label.length > 22 ? `${item.label.slice(0, 20)}...` : item.label;
      ctx.fillText(label, x + 18, y + imgH + (cardH - imgH) / 2);

      ctx.restore();

      // Crisp border around card
      ctx.beginPath();
      ctx.roundRect(x, y, cardW, cardH, radius);
      ctx.strokeStyle = isActive
        ? '#38bdf8'
        : isHov
          ? '#7dd3fc'
          : 'rgba(148, 163, 184, 0.3)';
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
        x: 54 + idx * 295,
        y: 248,
        w: 280,
        h: 60,
        label: m.label,
        active: idx === this.activeMapIndex,
        action: () => {
          this.activeMapIndex = idx;
        },
      });
    });

    const map = maps[this.activeMapIndex];
    if (!map) return;

    const boxX = 54;
    const boxY = 332;
    const boxW = PANEL_W - 108;
    const boxH = PANEL_H - 384;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 20);
    ctx.fill();

    const img = this.mapImages.get(map.id);
    if (!img) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 30px system-ui, sans-serif';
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
        ctx.fillStyle = 'rgba(56, 189, 248, 0.38)';
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.arc(px, py, 64, rad - 0.45, rad + 0.45);
        ctx.closePath();
        ctx.fill();
      }

      ctx.fillStyle = isCurrent ? '#38bdf8' : isHov ? '#fbbf24' : '#ef4444';
      ctx.beginPath();
      ctx.arc(px, py, isCurrent || isHov ? 20 : 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.stroke();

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
