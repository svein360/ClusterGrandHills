import * as THREE from './vendor/three.module.min.js';

/**
 * Meta Quest 3 Touch Plus Controllers + Hand Tracking + Grounded Eye-Level Rig.
 * - Uses anchored `local` reference space so Guardian floor drift never makes the user float.
 * - Keeps cameraRig.position.y at calibrated viewerEyeHeight (default 1.50m indoors).
 * - Applies smooth damped 6DoF head micro-parallax (±18cm) for natural depth without clipping walls.
 * - Supports Snap Turn (15/30/45 deg) and Smooth Turn (45 deg/s) + stick click recenter + haptics.
 */
export class VRControls {
  constructor(renderer, scene, camera, { onSelectHit, onHoverChange, onToggleMenu }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.onSelectHit = onSelectHit;
    this.onHoverChange = onHoverChange;
    this.onToggleMenu = onToggleMenu;

    // Rig hierarchy: cameraRig (eye height & snap/smooth yaw) -> camera + controllers
    this.cameraRig = new THREE.Group();
    this.cameraRig.position.set(0, 1.5, 0);
    this.cameraRig.add(camera);
    scene.add(this.cameraRig);

    this.baseEyeHeight = 1.5;
    this.yawDeg = 0;
    this.turnMode = 'snap30'; // 'snap30' | 'snap15' | 'snap45' | 'smooth' | 'off'

    this.raycaster = new THREE.Raycaster();
    this.tempMatrix = new THREE.Matrix4();
    this.controllers = [];
    this.activeControllerIndex = 0;

    this.stickArmed = true;
    this.stickPressed = false;
    this.menuBtnPressed = false;
    this.lastHoverObj = null;

    // Reticle ring shown where active laser hits a waypoint or spatial menu
    const reticleGeom = new THREE.RingGeometry(0.012, 0.022, 24);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.reticle = new THREE.Mesh(reticleGeom, reticleMat);
    this.reticle.visible = false;
    this.reticle.renderOrder = 100;
    scene.add(this.reticle);

    this.setupControllers();
  }

  setupControllers() {
    for (let i = 0; i < 2; i++) {
      const controller = this.renderer.xr.getController(i);
      const lineGeom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, -4.5),
      ]);
      const lineMat = new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.52,
        depthTest: false,
      });
      const laser = new THREE.Line(lineGeom, lineMat);
      laser.name = 'laser';
      laser.renderOrder = 99;
      controller.add(laser);

      // Small origin dot on controller/hand pinch ray
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.008, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      controller.add(tip);

      controller.userData = { index: i, laser, connected: false, inputSource: null };

      controller.addEventListener('connected', (ev) => {
        controller.userData.connected = true;
        controller.userData.inputSource = ev.data;
        controller.visible = true;
        if (ev.data?.handedness === 'right') {
          this.activeControllerIndex = i;
        }
      });

      controller.addEventListener('disconnected', () => {
        controller.userData.connected = false;
        controller.userData.inputSource = null;
        controller.visible = false;
      });

      controller.addEventListener('selectstart', () => {
        this.activeControllerIndex = i;
        this.triggerHaptic(controller.userData.inputSource, 0.55, 35);
        this.onSelectHit?.(i);
      });

      controller.visible = false;
      this.cameraRig.add(controller);
      this.controllers.push(controller);
    }
  }

  triggerHaptic(inputSource, intensity = 0.25, durationMs = 20) {
    try {
      const act = inputSource?.gamepad?.hapticActuators?.[0];
      if (act?.pulse) act.pulse(intensity, durationMs);
    } catch {
      // Ignore on hand-tracking or devices without haptics
    }
  }

  setEyeHeight(y) {
    this.baseEyeHeight = THREE.MathUtils.clamp(y, 0.8, 3.8);
    this.cameraRig.position.y = this.baseEyeHeight;
  }

  setYawDeg(deg) {
    this.yawDeg = ((deg % 360) + 360) % 360;
    this.cameraRig.rotation.y = THREE.MathUtils.degToRad(-this.yawDeg);
  }

  rotateYawBy(deltaDeg) {
    this.setYawDeg(this.yawDeg + deltaDeg);
  }

  setTurnMode(mode) {
    this.turnMode = mode;
  }

  getActiveRay() {
    const ctrl =
      this.controllers[this.activeControllerIndex]?.userData.connected
        ? this.controllers[this.activeControllerIndex]
        : this.controllers.find((c) => c.userData.connected);

    if (!ctrl) return null;

    this.tempMatrix.identity().extractRotation(ctrl.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(this.tempMatrix);
    return { controller: ctrl, raycaster: this.raycaster };
  }

  /**
   * Intersects active Quest 3 controller/hand ray with provided interactive meshes.
   */
  intersect(targets) {
    const active = this.getActiveRay();
    if (!active || !targets?.length) {
      this.reticle.visible = false;
      if (this.lastHoverObj) {
        this.lastHoverObj = null;
        this.onHoverChange?.(null);
      }
      return null;
    }

    const hits = active.raycaster.intersectObjects(targets, false);
    const hit = hits[0] || null;

    // Update laser length & reticle
    const laser = active.controller.userData.laser;
    if (hit) {
      laser.scale.z = Math.max(0.08, hit.distance / 4.5);
      laser.material.color.setHex(0xffffff);
      laser.material.opacity = 0.95;

      this.reticle.position.copy(hit.point);
      const camPos = new THREE.Vector3();
      this.camera.getWorldPosition(camPos);
      this.reticle.lookAt(camPos);
      this.reticle.visible = true;

      if (hit.object !== this.lastHoverObj) {
        this.lastHoverObj = hit.object;
        this.triggerHaptic(active.controller.userData.inputSource, 0.2, 18);
        this.onHoverChange?.(hit);
      }
    } else {
      laser.scale.z = 1;
      laser.material.color.setHex(0xffffff);
      laser.material.opacity = 0.45;
      this.reticle.visible = false;

      if (this.lastHoverObj) {
        this.lastHoverObj = null;
        this.onHoverChange?.(null);
      }
    }

    return hit;
  }

  /**
   * Reads Meta Quest 3 Touch Plus thumbsticks & buttons each XR frame.
   */
  updateXR(dtSec) {
    const session = this.renderer.xr.getSession();
    if (!session) return;

    // Gentle 6DoF micro-parallax clamping so leaning feels natural without walking through walls
    const xrCam = this.renderer.xr.getCamera();
    const localHead = xrCam.position;
    const maxOffset = 0.18;
    const clampedX = THREE.MathUtils.clamp(-localHead.x * 0.45, -maxOffset, maxOffset);
    const clampedZ = THREE.MathUtils.clamp(-localHead.z * 0.45, -maxOffset, maxOffset);
    this.cameraRig.position.x = clampedX;
    this.cameraRig.position.z = clampedZ;
    this.cameraRig.position.y = this.baseEyeHeight;

    // Poll xr-standard gamepads (prefer right controller for turning, either for menu toggle)
    let stickInput = null;
    let menuPressedNow = false;
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      // Buttons 4/5 = A/B on right or X/Y on left Touch Plus controller
      if (gp.buttons?.[4]?.pressed || gp.buttons?.[5]?.pressed) {
        menuPressedNow = true;
      }
      if (gp.mapping === 'xr-standard' && gp.axes.length >= 4) {
        if (src.handedness === 'right') {
          stickInput = src;
        } else if (!stickInput) {
          stickInput = src;
        }
      }
    }

    if (menuPressedNow && !this.menuBtnPressed) {
      this.onToggleMenu?.();
    }
    this.menuBtnPressed = menuPressedNow;

    if (!stickInput || this.turnMode === 'off') return;
    const gp = stickInput.gamepad;
    const x = gp.axes[2] || 0;
    const y = gp.axes[3] || 0;
    const clicking = Boolean(gp.buttons?.[3]?.pressed);
    const centered = Math.hypot(x, y) <= 0.3;

    // Thumbstick click while centered = recenter yaw to 0
    if (clicking && !this.stickPressed && centered) {
      this.setYawDeg(0);
      this.triggerHaptic(stickInput, 0.35, 30);
    }
    this.stickPressed = clicking;

    if (centered) {
      this.stickArmed = true;
      return;
    }

    const absX = Math.abs(x);
    if (clicking || absX <= Math.abs(y) || absX <= 0.3) return;

    if (this.turnMode === 'smooth') {
      const deflection = (Math.min(1, absX) - 0.3) / 0.7;
      const step = Math.sign(x) * deflection * 48 * Math.min(dtSec, 0.05);
      this.rotateYawBy(step);
    } else if (this.stickArmed && absX >= 0.7) {
      const snapAngle =
        this.turnMode === 'snap15' ? 15 : this.turnMode === 'snap45' ? 45 : 30;
      this.stickArmed = false;
      this.rotateYawBy(Math.sign(x) * snapAngle);
      this.triggerHaptic(stickInput, 0.25, 20);
    }
  }

  dispose() {
    this.reticle.geometry.dispose();
    this.reticle.material.dispose();
  }
}
