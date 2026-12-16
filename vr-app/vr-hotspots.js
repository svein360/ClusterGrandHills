import * as THREE from './vendor/three.module.min.js';

function createWaypointTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const cx = size / 2;
  const cy = size / 2;

  // Soft outer glow
  const grad = ctx.createRadialGradient(cx, cy, 32, cx, cy, 120);
  grad.addColorStop(0, 'rgba(56, 189, 248, 0.45)');
  grad.addColorStop(0.65, 'rgba(14, 165, 233, 0.22)');
  grad.addColorStop(1, 'rgba(14, 165, 233, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, 120, 0, Math.PI * 2);
  ctx.fill();

  // Dark glass center disc
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.beginPath();
  ctx.arc(cx, cy, 68, 0, Math.PI * 2);
  ctx.fill();

  // Crisp bright ring
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, 68, 0, Math.PI * 2);
  ctx.stroke();

  // Upward navigation chevron
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 28, cy + 12);
  ctx.lineTo(cx, cy - 18);
  ctx.lineTo(cx + 28, cy + 12);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createLabelTexture(text) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 112;
  const ctx = c.getContext('2d');

  // Rounded pill background
  const r = 34;
  const x = 16;
  const y = 16;
  const w = c.width - 32;
  const h = c.height - 32;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = '600 32px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const trimmed = text.length > 26 ? `${text.slice(0, 24)}...` : text;
  ctx.fillText(trimmed, c.width / 2, c.height / 2 + 1);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class WaypointManager {
  constructor() {
    this.group = new THREE.Group();
    this.iconTex = createWaypointTexture();
    this.items = [];
    this.hitTargets = [];
    this.hovered = null;
    this.fade = 0;
  }

  setWaypoints(waypoints, roomShell) {
    this.clear();

    for (const wp of waypoints || []) {
      const pos = roomShell.projectRayPoint(wp.yaw, wp.pitch);
      const holder = new THREE.Group();
      holder.position.copy(pos);

      // Scale comfortably with distance so angular size stays consistent
      const dist = Math.max(1.2, pos.length());
      const baseScale = THREE.MathUtils.clamp(dist * 0.145, 0.22, 0.44);

      const discMat = new THREE.MeshBasicMaterial({
        map: this.iconTex,
        transparent: true,
        opacity: 0.94,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const disc = new THREE.Mesh(new THREE.PlaneGeometry(baseScale, baseScale), discMat);
      disc.renderOrder = 20;
      disc.userData = { type: 'waypoint', waypoint: wp, holder };
      holder.add(disc);

      // Floating destination room label above the marker
      const labelTex = createLabelTexture(wp.targetTitle || wp.targetSceneId);
      const labelMat = new THREE.MeshBasicMaterial({
        map: labelTex,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const labelW = baseScale * 2.6;
      const labelH = labelW * (112 / 512);
      const labelMesh = new THREE.Mesh(new THREE.PlaneGeometry(labelW, labelH), labelMat);
      labelMesh.position.set(0, baseScale * 0.78, 0);
      labelMesh.renderOrder = 21;
      labelMesh.userData = { type: 'waypoint', waypoint: wp, holder };
      holder.add(labelMesh);

      this.group.add(holder);
      this.items.push({
        waypoint: wp,
        holder,
        disc,
        labelMesh,
        labelTex,
        baseScale: 1,
        currentScale: 1,
      });
      this.hitTargets.push(disc, labelMesh);
    }
  }

  reposition(roomShell) {
    for (const item of this.items) {
      const pos = roomShell.projectRayPoint(item.waypoint.yaw, item.waypoint.pitch);
      item.holder.position.copy(pos);
    }
  }

  setHovered(waypointId) {
    this.hovered = waypointId || null;
  }

  setFade(fade) {
    this.fade = THREE.MathUtils.clamp(fade, 0, 1);
    const vis = 1 - this.fade;
    this.group.visible = vis > 0.02;
    for (const item of this.items) {
      const isHov = item.waypoint.id === this.hovered;
      item.disc.material.opacity = vis * (isHov ? 1.0 : 0.92);
      item.labelMesh.material.opacity = vis * (isHov ? 1.0 : 0.82);
    }
  }

  update(cameraWorldPos, timeSec) {
    const pulse = 1 + Math.sin(timeSec * 3.0) * 0.04;
    for (const item of this.items) {
      // Billboard cleanly toward viewer eye position
      item.holder.lookAt(cameraWorldPos);
      const isHov = item.waypoint.id === this.hovered;
      const targetScale = isHov ? 1.24 : pulse;
      item.currentScale += (targetScale - item.currentScale) * 0.18;
      item.holder.scale.setScalar(item.currentScale);
    }
  }

  clear() {
    for (const item of this.items) {
      item.disc.geometry.dispose();
      item.disc.material.dispose();
      item.labelMesh.geometry.dispose();
      item.labelMesh.material.dispose();
      item.labelTex.dispose();
      this.group.remove(item.holder);
    }
    this.items = [];
    this.hitTargets = [];
    this.hovered = null;
  }

  dispose() {
    this.clear();
    this.iconTex.dispose();
  }
}
