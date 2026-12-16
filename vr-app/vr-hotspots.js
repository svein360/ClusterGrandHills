import * as THREE from './vendor/three.module.min.js';

function normYawDiff(deg) {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

/**
 * Iterative elliptical angular de-confliction solver.
 * Separates tightly clustered corridor/doorway waypoints (e.g., 4 doors within 10°)
 * so discs never overlap while keeping isolated waypoints at their exact 0° anchor.
 */
export function resolveWaypointLayout(waypoints, { minYaw = 9.5, minPitch = 8.5, iterations = 28 } = {}) {
  const nodes = (waypoints || []).map((wp, idx) => ({
    waypoint: wp,
    origYaw: Number(wp.yaw || 0),
    origPitch: Number(wp.pitch || -20),
    yaw: Number(wp.yaw || 0),
    pitch: Number(wp.pitch || -20),
    idx,
  }));

  if (nodes.length <= 1) {
    return nodes.map((n) => ({ ...n, nearestDeg: 180 }));
  }

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        let dy = normYawDiff(b.yaw - a.yaw);
        let dp = b.pitch - a.pitch;

        // Deterministic tie-breaker if two waypoints sit on identical coordinates
        if (Math.abs(dy) < 0.01 && Math.abs(dp) < 0.01) {
          dy = 0.5;
          dp = 0.25;
        }

        const nx = dy / minYaw;
        const ny = dp / minPitch;
        const dist = Math.hypot(nx, ny);
        if (dist < 1.0) {
          const overlap = (1.0 - dist) * 0.54;
          const ux = nx / dist;
          const uy = ny / dist;
          const pushYaw = ux * overlap * minYaw;
          const pushPitch = uy * overlap * minPitch;

          a.yaw -= pushYaw;
          b.yaw += pushYaw;
          a.pitch -= pushPitch;
          b.pitch += pushPitch;
        }
      }
    }

    // Gentle attraction back toward original doorway direction + safe bounds
    for (const n of nodes) {
      const pullYaw = normYawDiff(n.origYaw - n.yaw) * 0.06;
      const pullPitch = (n.origPitch - n.pitch) * 0.06;
      n.yaw += pullYaw;
      n.pitch += pullPitch;

      // Clamp max drift from anchor so arrows remain clearly tied to their doorway
      const driftYaw = normYawDiff(n.yaw - n.origYaw);
      if (Math.abs(driftYaw) > 16) {
        n.yaw = n.origYaw + Math.sign(driftYaw) * 16;
      }
      const driftPitch = n.pitch - n.origPitch;
      if (Math.abs(driftPitch) > 13) {
        n.pitch = n.origPitch + Math.sign(driftPitch) * 13;
      }
      n.pitch = THREE.MathUtils.clamp(n.pitch, -68, 35);
    }
  }

  // Final pass without spring pull to guarantee strict minimum separation
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dy = normYawDiff(b.yaw - a.yaw);
        const dp = b.pitch - a.pitch;
        const nx = dy / minYaw;
        const ny = dp / minPitch;
        const dist = Math.hypot(nx, ny);
        if (dist < 1.0 && dist > 0.0001) {
          const overlap = (1.0 - dist) * 0.52;
          const pushYaw = (nx / dist) * overlap * minYaw;
          const pushPitch = (ny / dist) * overlap * minPitch;
          a.yaw -= pushYaw;
          b.yaw += pushYaw;
          a.pitch = THREE.MathUtils.clamp(a.pitch - pushPitch, -68, 35);
          b.pitch = THREE.MathUtils.clamp(b.pitch + pushPitch, -68, 35);
        }
      }
    }
  }

  // Compute nearest neighbor angular distance for adaptive compact icon scaling
  return nodes.map((n, i) => {
    let nearest = 180;
    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const d = Math.hypot(normYawDiff(nodes[j].yaw - n.yaw), nodes[j].pitch - n.pitch);
      if (d < nearest) nearest = d;
    }
    return { ...n, nearestDeg: nearest };
  });
}

function createWaypointTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const cx = size / 2;
  const cy = size / 2;

  // Soft pure white outer glow (no dark background)
  const grad = ctx.createRadialGradient(cx, cy, 44, cx, cy, 122);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
  grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.22)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, 122, 0, Math.PI * 2);
  ctx.fill();

  // Translucent frosted white center disc
  ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.beginPath();
  ctx.arc(cx, cy, 66, 0, Math.PI * 2);
  ctx.fill();

  // Crisp thin white ring
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(cx, cy, 66, 0, Math.PI * 2);
  ctx.stroke();

  // Clean pure white chevron with subtle shadow for bright floors
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.18)';
  ctx.shadowBlur = 8;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 12;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 26, cy + 12);
  ctx.lineTo(cx, cy - 16);
  ctx.lineTo(cx + 26, cy + 12);
  ctx.stroke();
  ctx.restore();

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

  const r = 34;
  const x = 18;
  const y = 18;
  const w = c.width - 36;
  const h = c.height - 36;

  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.72)';
  ctx.shadowBlur = 14;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.98)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.stroke();

  ctx.fillStyle = '#18181b';
  ctx.font = '600 29px system-ui, -apple-system, Segoe UI, sans-serif';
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
    this.loadingWaypointId = null;
    this.loadingTarget = 0;
    this.loadingDisplay = 0;
    this.lastDrawnProgress = -1;
    this.fade = 0;

    // Shared circular progress stroke overlay (mounted onto the clicked waypoint)
    this.progressCanvas = document.createElement('canvas');
    this.progressCanvas.width = 256;
    this.progressCanvas.height = 256;
    this.progressCtx = this.progressCanvas.getContext('2d');
    this.progressTex = new THREE.CanvasTexture(this.progressCanvas);
    this.progressTex.colorSpace = THREE.SRGBColorSpace;
    this.progressMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: this.progressTex,
        transparent: true,
        opacity: 1,
        depthTest: false,
        side: THREE.DoubleSide,
      })
    );
    this.progressMesh.renderOrder = 32;
    this.progressMesh.visible = false;
  }

  drawProgressRing(progress) {
    const p = THREE.MathUtils.clamp(progress, 0, 1);
    if (Math.abs(p - this.lastDrawnProgress) < 0.004) return;
    this.lastDrawnProgress = p;

    const ctx = this.progressCtx;
    const size = 256;
    const cx = size / 2;
    const cy = size / 2;
    const radius = 66;
    ctx.clearRect(0, 0, size, size);

    if (p <= 0.001) {
      this.progressTex.needsUpdate = true;
      return;
    }

    // Subtle frosted track ring
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    // Glowing pure-white circular progress stroke starting at 12 o'clock
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + Math.max(0.06, p) * Math.PI * 2;
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.98)';
    ctx.shadowBlur = 16;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 13;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAngle, endAngle);
    ctx.stroke();
    ctx.restore();

    this.progressTex.needsUpdate = true;
  }

  setLoading(waypointId, progress) {
    if (!waypointId) {
      this.clearLoading();
      return;
    }
    const item = this.items.find((it) => it.waypoint.id === waypointId);
    if (!item) {
      this.clearLoading();
      return;
    }
    if (this.loadingWaypointId !== waypointId) {
      this.loadingWaypointId = waypointId;
      this.loadingDisplay = 0.04;
      this.lastDrawnProgress = -1;
      if (this.progressMesh.parent) {
        this.progressMesh.parent.remove(this.progressMesh);
      }
      this.progressMesh.position.set(0, 0, 0.008);
      this.progressMesh.scale.setScalar(item.baseScale);
      item.holder.add(this.progressMesh);
      this.progressMesh.visible = true;
    }
    this.loadingTarget = THREE.MathUtils.clamp(progress, 0.05, 1);
  }

  clearLoading() {
    this.loadingWaypointId = null;
    this.loadingTarget = 0;
    this.loadingDisplay = 0;
    this.lastDrawnProgress = -1;
    if (this.progressMesh.parent) {
      this.progressMesh.parent.remove(this.progressMesh);
    }
    this.progressMesh.visible = false;
  }

  setWaypoints(waypoints, roomShell) {
    this.clear();

    const layout = resolveWaypointLayout(waypoints);

    for (const node of layout) {
      const wp = node.waypoint;
      const pos = roomShell.projectRayPoint(node.yaw, node.pitch);
      const holder = new THREE.Group();
      holder.position.copy(pos);

      // Compact adaptive sizing for tight corridor clusters (< 18° neighbor distance)
      const dist = Math.max(1.2, pos.length());
      const crowdFactor = node.nearestDeg < 18 ? 0.74 : 0.92;
      const baseScale = THREE.MathUtils.clamp(dist * 0.135 * crowdFactor, 0.17, 0.36);

      const discMat = new THREE.MeshBasicMaterial({
        map: this.iconTex,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const disc = new THREE.Mesh(new THREE.PlaneGeometry(baseScale, baseScale), discMat);
      disc.renderOrder = 20;
      disc.userData = { type: 'waypoint', waypoint: wp, holder };
      holder.add(disc);

      // Hover-reveal room name tooltip (hidden by default to eliminate visual clutter/overlap)
      const labelTex = createLabelTexture(wp.targetTitle || wp.targetSceneId);
      const labelMat = new THREE.MeshBasicMaterial({
        map: labelTex,
        transparent: true,
        opacity: 0,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const labelW = Math.max(0.56, baseScale * 2.5);
      const labelH = labelW * (108 / 512);
      const labelMesh = new THREE.Mesh(new THREE.PlaneGeometry(labelW, labelH), labelMat);
      labelMesh.position.set(0, baseScale * 0.85, 0.02);
      labelMesh.renderOrder = 35;
      labelMesh.visible = false;
      holder.add(labelMesh);

      this.group.add(holder);
      this.items.push({
        waypoint: wp,
        resolvedYaw: node.yaw,
        resolvedPitch: node.pitch,
        baseScale,
        holder,
        disc,
        labelMesh,
        labelTex,
        currentScale: 1,
        labelAlpha: 0,
      });
      // Only disc receives raycast hits so hidden labels never intercept neighboring arrows
      this.hitTargets.push(disc);
    }
  }

  reposition(roomShell) {
    for (const item of this.items) {
      const pos = roomShell.projectRayPoint(item.resolvedYaw, item.resolvedPitch);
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
    this.progressMesh.material.opacity = vis;
    for (const item of this.items) {
      const isActive =
        item.waypoint.id === this.hovered || item.waypoint.id === this.loadingWaypointId;
      item.disc.material.opacity = vis * (isActive ? 1.0 : 0.9);
      item.labelMesh.material.opacity = vis * item.labelAlpha;
    }
  }

  update(cameraWorldPos, timeSec) {
    const pulse = 1 + Math.sin(timeSec * 3.0) * 0.035;
    const vis = 1 - this.fade;

    if (this.loadingWaypointId && this.progressMesh.visible) {
      this.loadingDisplay += (this.loadingTarget - this.loadingDisplay) * 0.22;
      this.drawProgressRing(this.loadingDisplay);
      this.progressMesh.material.opacity = vis;
    }

    for (const item of this.items) {
      item.holder.lookAt(cameraWorldPos);
      const isLoading = item.waypoint.id === this.loadingWaypointId;
      const isHov = item.waypoint.id === this.hovered || isLoading;

      const targetScale = isHov ? 1.24 : pulse;
      item.currentScale += (targetScale - item.currentScale) * 0.2;
      item.holder.scale.setScalar(item.currentScale);

      // Elevate hovered/loading arrow & smoothly reveal its room label in front of neighbors
      item.disc.renderOrder = isHov ? 30 : 20;
      const targetAlpha = isHov ? 1.0 : 0.0;
      item.labelAlpha += (targetAlpha - item.labelAlpha) * 0.24;
      item.labelMesh.visible = item.labelAlpha > 0.02;
      item.labelMesh.material.opacity = vis * item.labelAlpha;
    }
  }

  clear() {
    this.clearLoading();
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
    this.progressMesh.geometry.dispose();
    this.progressMesh.material.dispose();
    this.progressTex.dispose();
  }
}
