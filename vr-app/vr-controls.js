import * as THREE from './vendor/three.module.min.js';

/**
 * Meta Quest 3 Touch Plus Controllers + Hand Tracking + Grounded Eye-Level Rig.
 * - Uses anchored `local` reference space so Guardian floor drift never makes the user float.
 * - Keeps cameraRig.position.y at calibrated viewerEyeHeight (default 1.50m indoors).
 * - Applies smooth damped 6DoF head micro-parallax (±18cm) for natural depth without clipping walls.
 * - Supports Snap Turn (15/30/45 deg) and Smooth Turn (45 deg/s) + stick click recenter + haptics.
 */
export class VRControls {
  constructor(renderer, scene, camera, { onSelectHit, onHoverChange, onToggleMenu, onCalibrateHeight, onCalibrateReset, onRigTurn }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.onSelectHit = onSelectHit;
    this.onHoverChange = onHoverChange;
    this.onToggleMenu = onToggleMenu;
    this.onCalibrateHeight = onCalibrateHeight;
    this.onCalibrateReset = onCalibrateReset;
    this.onRigTurn = onRigTurn;
    this.calibrationEnabled = false;
    this.leftStickPressed = false;
    this._upAxis = new THREE.Vector3(0, 1, 0);
    this._headOffset = new THREE.Vector3();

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
    this.baseEyeHeight = THREE.MathUtils.clamp(y, 0.5, 3.8);
    if (!this.renderer.xr.isPresenting) {
      this.cameraRig.position.y = this.baseEyeHeight;
    }
  }

  setCalibrationEnabled(enabled) {
    this.calibrationEnabled = Boolean(enabled);
  }

  setYawDeg(deg, { notify = false } = {}) {
    const prev = this.yawDeg;
    this.yawDeg = ((deg % 360) + 360) % 360;
    this.cameraRig.rotation.y = THREE.MathUtils.degToRad(-this.yawDeg);
    if (notify) {
      let diff = this.yawDeg - prev;
      if (diff > 180) diff -= 360;
      if (diff < -180) diff += 360;
      if (Math.abs(diff) > 0.001) this.onRigTurn?.(diff);
    }
  }

  rotateYawBy(deltaDeg) {
    this.setYawDeg(this.yawDeg + deltaDeg, { notify: true });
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

    // Lock vertical eye height to baseEyeHeight (±10cm gentle bob) & damp horizontal 6DoF parallax (±18cm).
    // Note: this.camera.position is the exact local XR head pose relative to cameraRig in Three.js r170.
    const localHead = this.camera.position;
    this._headOffset.set(localHead.x, 0, localHead.z).applyAxisAngle(this._upAxis, this.cameraRig.rotation.y);
    const maxOffset = 0.18;
    const dampedX = THREE.MathUtils.clamp(this._headOffset.x * 0.45, -maxOffset, maxOffset);
    const dampedZ = THREE.MathUtils.clamp(this._headOffset.z * 0.45, -maxOffset, maxOffset);
    const desiredY = this.baseEyeHeight + THREE.MathUtils.clamp(localHead.y * 0.25, -0.1, 0.1);
    this.cameraRig.position.x = dampedX - this._headOffset.x;
    this.cameraRig.position.z = dampedZ - this._headOffset.z;
    this.cameraRig.position.y = desiredY - localHead.y;

    // Poll xr-standard gamepads (right stick = turn, left stick Y = height calibration when enabled)
    let turnStickInput = null;
    let leftStickInput = null;
    let menuPressedNow = false;
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      // Buttons 4/5 = A/B on right or X/Y on left Touch Plus controller
      if (gp.buttons?.[4]?.pressed || gp.buttons?.[5]?.pressed) {
        menuPressedNow = true;
      }
      if (gp.mapping === 'xr-standard' && gp.axes.length >= 4) {
        if (src.handedness === 'left') {
          leftStickInput = src;
        }
        if (src.handedness === 'right') {
          turnStickInput = src;
        } else if (!turnStickInput) {
          turnStickInput = src;
        }
      }
    }

    if (menuPressedNow && !this.menuBtnPressed) {
      this.onToggleMenu?.();
    }
    this.menuBtnPressed = menuPressedNow;

    // Hidden calibration mode (?calibrate=1): Left thumbstick Up/Down adjusts viewerEyeHeight live
    if (this.calibrationEnabled) {
      const calSrc = leftStickInput || turnStickInput;
      if (calSrc?.gamepad) {
        const gp = calSrc.gamepad;
        const cx = gp.axes[2] || 0;
        const cy = gp.axes[3] || 0;
        const leftClick = Boolean(gp.buttons?.[3]?.pressed);
        if (calSrc === leftStickInput && leftClick && !this.leftStickPressed && Math.hypot(cx, cy) <= 0.35) {
          this.onCalibrateReset?.();
          this.triggerHaptic(calSrc, 0.4, 35);
        }
        this.leftStickPressed = calSrc === leftStickInput ? leftClick : false;

        // Push stick UP (cy < -0.25) -> raise camera; push DOWN (cy > 0.25) -> lower camera
        if (Math.abs(cy) > 0.25 && Math.abs(cy) > Math.abs(cx)) {
          const strength = (Math.min(1, Math.abs(cy)) - 0.25) / 0.75;
          const dir = -Math.sign(cy); // up = +1, down = -1
          const delta = dir * strength * 0.65 * Math.min(dtSec, 0.05);
          const nextH = THREE.MathUtils.clamp(this.baseEyeHeight + delta, 0.5, 3.8);
          if (Math.abs(nextH - this.baseEyeHeight) > 0.0005) {
            this.baseEyeHeight = nextH;
            this.onCalibrateHeight?.(nextH);
          }
        }
      }
    }

    const stickInput = turnStickInput;
    if (!stickInput || this.turnMode === 'off') return;
    const gp = stickInput.gamepad;
    const x = gp.axes[2] || 0;
    const y = gp.axes[3] || 0;
    const clicking = Boolean(gp.buttons?.[3]?.pressed);
    const centered = Math.hypot(x, y) <= 0.3;

    // Thumbstick click while centered = recenter yaw to 0
    if (clicking && !this.stickPressed && centered) {
      this.setYawDeg(0, { notify: true });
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
