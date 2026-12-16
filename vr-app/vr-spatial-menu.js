import * as THREE from './vendor/three.module.min.js';

const PANEL_W = 1600;
const PANEL_H = 1040;

/**
 * High-DPI Interactive 3D Spatial Menu inside Meta Quest 3 VR.
 * Features:
 * - Tab 1: Ruangan (Grouped room selector with active room highlight)
 * - Tab 2: Denah (Interactive floorplan image with clickable room pins & radar)
 * - Tab 3: Kalibrasi VR (Live Eye Height POV ±5cm, Room Scale ±10%, Projection Mode, Turn Mode, Quality, Audio, Exit VR)
 * - Plus a quiet floating "Menu VR" dock pill below eye level for Hand Tracking users.
 */
export class VRSpatialMenu {
  constructor(renderer, scene, {
    tour,
    onSelectScene,
    onAdjustEyeHeight,
    onAdjustRoomScale,
    onResetCalibration,
    onToggleProjectionMode,
    onCycleTurnMode,
    onCycleQuality,
    onToggleAudio,
    onExitVR,
  }) {
    this.renderer = renderer;
    this.scene = scene;
    this.tour = tour;
    this.callbacks = {
      onSelectScene,
      onAdjustEyeHeight,
      onAdjustRoomScale,
      onResetCalibration,
      onToggleProjectionMode,
      onCycleTurnMode,
      onCycleQuality,
      onToggleAudio,
      onExitVR,
    };

    this.open = false;
    this.activeTab = 'rooms'; // 'rooms' | 'map' | 'calibration'
    this.activeGroupIndex = 0;
    this.activeMapIndex = 0;
    this.buttons = [];
    this.hoverBtnId = null;

    this.state = {
      sceneId: tour.defaultSceneId,
      eyeHeight: 1.5,
      roomScale: 1.0,
      projectionMode: 'room-scale',
      turnMode: 'snap30',
      quality: 'balanced',
      audioOn: false,
      cameraYawDeg: 0,
    };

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

    const slateGeom = new THREE.PlaneGeometry(1.32, 1.32 * (PANEL_H / PANEL_W));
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

    // Compact floating dock pill below eye level (for Hand Tracking or quick access)
    this.dockCanvas = document.createElement('canvas');
    this.dockCanvas.width = 512;
    this.dockCanvas.height = 112;
    this.dockTex = new THREE.CanvasTexture(this.dockCanvas);
    this.dockTex.colorSpace = THREE.SRGBColorSpace;
    this.drawDock(false);

    this.dockMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 0.42 * (112 / 512)),
      new THREE.MeshBasicMaterial({
        map: this.dockTex,
        transparent: true,
        opacity: 0.9,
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
    const ctx = this.dockCanvas.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = hovered ? 'rgba(14, 165, 233, 0.92)' : 'rgba(15, 23, 42, 0.84)';
    ctx.beginPath();
    ctx.roundRect(10, 10, c.width - 20, c.height - 20, 44);
    ctx.fill();
    ctx.strokeStyle = hovered ? '#ffffff' : 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 34px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.open ? 'Tutup Menu VR' : 'Menu & Kalibrasi VR', c.width / 2, c.height / 2 + 2);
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
    this.panelMesh.position.y = camPos.y - 0.1;
    this.panelMesh.lookAt(camPos.x, camPos.y - 0.06, camPos.z);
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

    // Smoothly follow user's gaze horizontally at a comfortable downward angle
    const targetPos = camPos.clone().addScaledVector(forward, 1.35);
    targetPos.y = camPos.y - 0.72;
    this.dockMesh.position.lerp(targetPos, 0.06);
    this.dockMesh.lookAt(camPos);
  }

  updateState(partial) {
    Object.assign(this.state, partial);
    // Auto-select map belonging to current scene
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
          ? 'rgba(56, 189, 248, 0.32)'
          : 'rgba(30, 41, 59, 0.92)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 18);
    ctx.fill();

    ctx.strokeStyle = active || isHov ? '#7dd3fc' : 'rgba(148, 163, 184, 0.32)';
    ctx.lineWidth = active || isHov ? 3 : 2;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 28px system-ui, -apple-system, Segoe UI, sans-serif';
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
    ctx.fillStyle = 'rgba(11, 17, 30, 0.94)';
    ctx.beginPath();
    ctx.roundRect(12, 12, PANEL_W - 24, PANEL_H - 24, 34);
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Header
    const currentScene = this.tour.scenes.find((s) => s.id === this.state.sceneId);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '700 26px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.tour.title.toUpperCase(), 54, 62);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 38px system-ui, sans-serif';
    ctx.fillText(currentScene?.title || '', 54, 108);

    // Close button
    this.addButton({
      id: 'close',
      x: PANEL_W - 180,
      y: 44,
      w: 130,
      h: 72,
      label: 'Tutup',
      action: () => this.close(),
    });

    // Main Tabs
    const tabs = [
      { id: 'rooms', label: 'Ruangan' },
      { id: 'map', label: 'Denah (Floorplan)' },
      { id: 'calibration', label: 'Kalibrasi POV & Skala' },
    ];
    tabs.forEach((t, idx) => {
      this.addButton({
        id: `tab-${t.id}`,
        x: 54 + idx * 380,
        y: 156,
        w: 360,
        h: 70,
        label: t.label,
        active: this.activeTab === t.id,
        action: () => {
          this.activeTab = t.id;
        },
      });
    });

    if (this.activeTab === 'rooms') {
      this.drawRoomsTab();
    } else if (this.activeTab === 'map') {
      this.drawMapTab();
    } else {
      this.drawCalibrationTab();
    }

    this.texture.needsUpdate = true;
  }

  drawRoomsTab() {
    const groups = this.tour.groups || [];
    // Group selector pills
    let gx = 54;
    groups.forEach((g, idx) => {
      const w = Math.min(310, Math.max(200, g.label.length * 16 + 46));
      this.addButton({
        id: `grp-${idx}`,
        x: gx,
        y: 254,
        w,
        h: 62,
        label: g.label,
        active: idx === this.activeGroupIndex,
        action: () => {
          this.activeGroupIndex = idx;
        },
      });
      gx += w + 16;
    });

    const activeGroup = groups[this.activeGroupIndex];
    const items = activeGroup?.items || [];
    const cols = 3;
    const cardW = 475;
    const cardH = 112;
    const gap = 22;

    items.forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = 54 + col * (cardW + gap);
      const y = 346 + row * (cardH + gap);
      this.addButton({
        id: `scene-${item.sceneId}`,
        x,
        y,
        w: cardW,
        h: cardH,
        label: item.label,
        active: item.sceneId === this.state.sceneId,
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
        y: 252,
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
    const boxY = 336;
    const boxW = PANEL_W - 108;
    const boxH = PANEL_H - 390;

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

    // Draw clickable room pins
    for (const pin of map.pins || []) {
      const px = ox + pin.x * scale;
      const py = oy + pin.y * scale;
      const isCurrent = pin.sceneId === this.state.sceneId;
      const btnId = `mappin-${pin.sceneId}`;
      const isHov = this.hoverBtnId === btnId;

      if (isCurrent) {
        // Radar cone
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

  drawCalibrationTab() {
    const ctx = this.ctx;
    const leftX = 64;

    const drawRow = (y, title, subtitle, valueText, controls) => {
      ctx.fillStyle = 'rgba(30, 41, 59, 0.55)';
      ctx.beginPath();
      ctx.roundRect(leftX, y, PANEL_W - 128, 112, 20);
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 30px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(title, leftX + 28, y + 38);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '400 22px system-ui, sans-serif';
      ctx.fillText(subtitle, leftX + 28, y + 76);

      if (valueText) {
        ctx.fillStyle = '#38bdf8';
        ctx.font = '700 32px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(valueText, leftX + 940, y + 56);
      }

      controls.forEach((ctrl) => this.addButton(ctrl));
    };

    // Row 1: Tinggi Mata (POV Eye Height)
    drawRow(
      260,
      'Tinggi Mata POV (Eye Height)',
      'Turunkan bila terasa terlalu tinggi / melayang di ruangan ini',
      `${this.state.eyeHeight.toFixed(2)} m`,
      [
        {
          id: 'eye-down',
          x: leftX + 740,
          y: 280,
          w: 110,
          h: 72,
          label: '- 5cm',
          action: () => this.callbacks.onAdjustEyeHeight?.(-0.05),
        },
        {
          id: 'eye-up',
          x: leftX + 1030,
          y: 280,
          w: 110,
          h: 72,
          label: '+ 5cm',
          action: () => this.callbacks.onAdjustEyeHeight?.(+0.05),
        },
        {
          id: 'cal-reset',
          x: leftX + 1165,
          y: 280,
          w: 260,
          h: 72,
          label: 'Reset Ruangan',
          action: () => this.callbacks.onResetCalibration?.(),
        },
      ]
    );

    // Row 2: Skala Ruangan (Room Radius / Stereo Scale)
    drawRow(
      392,
      'Skala Ruangan (Natural Size)',
      'Perkecil bila objek/furnitur terasa kebesaran atau raksasa',
      `${Math.round(this.state.roomScale * 100)}%`,
      [
        {
          id: 'scale-down',
          x: leftX + 740,
          y: 412,
          w: 110,
          h: 72,
          label: '- 10%',
          action: () => this.callbacks.onAdjustRoomScale?.(-0.1),
        },
        {
          id: 'scale-up',
          x: leftX + 1030,
          y: 412,
          w: 110,
          h: 72,
          label: '+ 10%',
          action: () => this.callbacks.onAdjustRoomScale?.(+0.1),
        },
        {
          id: 'proj-mode',
          x: leftX + 1165,
          y: 412,
          w: 260,
          h: 72,
          label: this.state.projectionMode === 'room-scale' ? '3D Room-Scale' : 'Skybox Klasik',
          active: this.state.projectionMode === 'room-scale',
          action: () => this.callbacks.onToggleProjectionMode?.(),
        },
      ]
    );

    // Row 3: Thumbstick Turn & Texture Quality
    const turnLabels = {
      snap30: 'Snap 30°',
      snap15: 'Snap 15°',
      snap45: 'Snap 45°',
      smooth: 'Smooth Turn',
      off: 'Turn Off',
    };
    const qualLabels = {
      ultra: 'Ultra 2.5K',
      balanced: 'Balanced 2K',
      fast: 'Fast 1K',
    };
    drawRow(
      524,
      'Kontrol Thumbstick & Ketajaman',
      'Atur gaya belok kontroler Touch Plus & resolusi cubemap',
      null,
      [
        {
          id: 'turn-cycle',
          x: leftX + 740,
          y: 544,
          w: 320,
          h: 72,
          label: `Belok: ${turnLabels[this.state.turnMode] || 'Snap 30°'}`,
          action: () => this.callbacks.onCycleTurnMode?.(),
        },
        {
          id: 'qual-cycle',
          x: leftX + 1085,
          y: 544,
          w: 340,
          h: 72,
          label: `Detail: ${qualLabels[this.state.quality] || 'Balanced 2K'}`,
          action: () => this.callbacks.onCycleQuality?.(),
        },
      ]
    );

    // Row 4: Audio & Exit VR
    drawRow(
      656,
      'Audio & Sesi VR',
      'Kontrol musik latar dan keluar dari mode Meta Quest VR',
      null,
      [
        {
          id: 'audio-toggle',
          x: leftX + 740,
          y: 676,
          w: 320,
          h: 72,
          label: this.state.audioOn ? 'Audio: Nyala' : 'Audio: Mati',
          active: this.state.audioOn,
          action: () => this.callbacks.onToggleAudio?.(),
        },
        {
          id: 'exit-vr',
          x: leftX + 1085,
          y: 676,
          w: 340,
          h: 72,
          label: 'Keluar dari VR',
          accent: true,
          action: () => this.callbacks.onExitVR?.(),
        },
      ]
    );

    // Quick tip footer
    ctx.fillStyle = '#94a3b8';
    ctx.font = '400 24px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      'Tip Quest 3: Tekan Y / B / A / X untuk buka-tutup menu ini kapan saja. Klik thumbstick untuk reset arah pandang.',
      PANEL_W / 2,
      860
    );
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
