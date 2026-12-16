import * as THREE from './vendor/three.module.min.js';
import { CubemapManager } from './cubemap-manager.js';
import { RoomShell } from './room-shell.js';
import { WaypointManager } from './vr-hotspots.js';
import { VRControls } from './vr-controls.js';
import { VRSpatialMenu } from './vr-spatial-menu.js';
import { UI2D } from './ui-2d.js';

const STORAGE_PREFIX = 'svein360_vr_cal_v1_';

class Quest3TourApp {
  constructor(tour) {
    this.tour = tour;
    this.sceneMap = new Map(tour.scenes.map((s) => [s.id, s]));
    this.storageKey = STORAGE_PREFIX + tour.repoName;
    this.savedCalibration = this.loadSavedCalibration();

    const params = new URLSearchParams(window.location.search);
    this.projectionMode = params.get('mode') === 'classic-skybox' ? 'classic-skybox' : 'room-scale';
    this.turnMode = params.get('turn') || this.savedCalibration.turnMode || 'snap30';
    this.quality = params.get('quality') || this.savedCalibration.quality || 'balanced';

    this.currentScene = null;
    this.currentReqId = null;
    this.isTransitioning = false;
    this.fade = 0;
    this.fadeAnim = null;

    // 2D Desktop / Mobile orbit state
    this.desktopYaw = 0;
    this.desktopPitch = 0;
    this.desktopFov = 72;
    this.isDragging = false;
    this.dragMoved = false;
    this.lastPointer = { x: 0, y: 0 };
    this.pointerNDC = new THREE.Vector2();
    this.mouseRaycaster = new THREE.Raycaster();

    // Background audio
    this.audioEl = null;
    this.audioPlaying = false;
    if (tour.audio?.mp3 || tour.audio?.ogg) {
      this.audioEl = new Audio();
      this.audioEl.loop = true;
      this.audioEl.volume = 0.4;
      this.audioEl.src = tour.audio.mp3 || tour.audio.ogg;
    }

    this.initThree();
    this.initUI();
    this.initDesktopInput();
    this.checkVRSupport();

    const startId = params.get('scene');
    const initialScene = this.sceneMap.get(startId) || this.sceneMap.get(tour.defaultSceneId) || tour.scenes[0];
    this.loadScene(initialScene.id, { instant: true });

    this.lastFrameTime = performance.now();
    this.renderer.setAnimationLoop((now) => this.renderFrame(now));
  }

  loadSavedCalibration() {
    try {
      return JSON.parse(localStorage.getItem(this.storageKey) || '{}');
    } catch {
      return {};
    }
  }

  saveCalibration() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.savedCalibration));
    } catch {
      // Ignore storage quota errors
    }
  }

  getSceneCalibration(scene) {
    const base = scene.roomGeometry || {
      captureHeight: 1.68,
      viewerEyeHeight: 1.5,
      roomRadius: 3.5,
      ceilingHeight: 3.0,
      filletRatio: 0.3,
    };
    const overrides = this.savedCalibration.scenes?.[scene.id] || {};
    const roomScale = THREE.MathUtils.clamp(overrides.roomScale ?? 1.0, 0.6, 1.6);
    const viewerEyeHeight = THREE.MathUtils.clamp(
      overrides.viewerEyeHeight ?? base.viewerEyeHeight,
      0.85,
      3.4
    );
    return {
      captureHeight: base.captureHeight,
      viewerEyeHeight,
      roomScale,
      roomRadius: base.roomRadius * roomScale,
      ceilingHeight: base.ceilingHeight * Math.min(1.25, Math.max(0.85, roomScale)),
      filletRatio: base.filletRatio ?? 0.3,
    };
  }

  initThree() {
    const canvas = document.getElementById('viewer-canvas');
    this.canvas = canvas;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.xr.enabled = true;
    // Anchored `local` reference space prevents Meta Quest Guardian floor drift from making POV float
    this.renderer.xr.setReferenceSpaceType('local');
    // Sharp Quest 3 pancake lens clarity while staying well under 11.1ms @ 90Hz
    this.renderer.xr.setFramebufferScaleFactor(1.25);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b111e);

    this.camera = new THREE.PerspectiveCamera(
      this.desktopFov,
      window.innerWidth / window.innerHeight,
      0.05,
      120
    );

    const workerUrl = new URL('./tile-worker.js', import.meta.url);
    this.cubemaps = new CubemapManager(this.renderer, workerUrl);
    this.cubemaps.setQuality(this.quality);

    this.roomShell = new RoomShell(this.cubemaps.frontTex);
    this.scene.add(this.roomShell.mesh);

    this.waypoints = new WaypointManager();
    this.scene.add(this.waypoints.group);

    this.vrControls = new VRControls(this.renderer, this.scene, this.camera, {
      onSelectHit: () => this.handleVRSelect(),
      onHoverChange: (hit) => this.handleVRHover(hit),
      onToggleMenu: () => this.vrMenu.toggle(this.renderer.xr.getCamera()),
    });
    this.vrControls.setTurnMode(this.turnMode);

    this.vrMenu = new VRSpatialMenu(this.renderer, this.scene, {
      tour: this.tour,
      onSelectScene: (id) => this.loadScene(id),
      onAdjustEyeHeight: (delta) => {
        if (!this.currentScene) return;
        const cal = this.getSceneCalibration(this.currentScene);
        this.applySceneOverride({ viewerEyeHeight: cal.viewerEyeHeight + delta });
      },
      onAdjustRoomScale: (delta) => {
        if (!this.currentScene) return;
        const cal = this.getSceneCalibration(this.currentScene);
        this.applySceneOverride({ roomScale: cal.roomScale + delta });
      },
      onResetCalibration: () => this.resetCurrentSceneCalibration(),
      onToggleProjectionMode: () => {
        this.setProjectionMode(this.projectionMode === 'room-scale' ? 'classic-skybox' : 'room-scale');
      },
      onCycleTurnMode: () => {
        const order = ['snap30', 'snap15', 'snap45', 'smooth', 'off'];
        const next = order[(order.indexOf(this.turnMode) + 1) % order.length];
        this.setTurnMode(next);
      },
      onCycleQuality: () => {
        const order = ['balanced', 'ultra', 'fast'];
        const next = order[(order.indexOf(this.quality) + 1) % order.length];
        this.setQuality(next);
      },
      onToggleAudio: () => this.toggleAudio(),
      onExitVR: () => this.renderer.xr.getSession()?.end(),
    });

    this.renderer.xr.addEventListener('sessionstart', () => {
      document.body.classList.add('vr-active');
      this.vrMenu.setVRVisible(true);
      this.camera.position.set(0, 0, 0);
      this.camera.rotation.set(0, 0, 0);
      if (this.currentScene) {
        const cal = this.getSceneCalibration(this.currentScene);
        this.vrControls.setEyeHeight(cal.viewerEyeHeight);
        this.vrControls.setYawDeg(this.desktopYaw);
      }
      this.ui.setVRButtonState({ supported: true, presenting: true });
    });

    this.renderer.xr.addEventListener('sessionend', () => {
      document.body.classList.remove('vr-active');
      this.vrMenu.setVRVisible(false);
      this.desktopYaw = this.vrControls.yawDeg;
      this.vrControls.cameraRig.position.set(0, this.vrControls.baseEyeHeight, 0);
      this.vrControls.cameraRig.rotation.set(0, 0, 0);
      this.checkVRSupport();
    });

    window.addEventListener('resize', () => {
      if (this.renderer.xr.isPresenting) return;
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  initUI() {
    this.ui = new UI2D(this.tour, {
      onSelectScene: (id) => this.loadScene(id),
      onToggleAudio: () => this.toggleAudio(),
      onEnterVR: () => this.enterVR(),
      onSetEyeHeight: (val) => this.applySceneOverride({ viewerEyeHeight: val }),
      onSetRoomScale: (val) => this.applySceneOverride({ roomScale: val }),
      onSetProjectionMode: (mode) => this.setProjectionMode(mode),
      onSetTurnMode: (mode) => this.setTurnMode(mode),
      onSetQuality: (q) => this.setQuality(q),
      onResetCalibration: () => this.resetCurrentSceneCalibration(),
    });
  }

  async checkVRSupport() {
    const isSecure = window.isSecureContext;
    if (!navigator.xr) {
      this.vrSupported = false;
      this.ui.setVRButtonState({
        supported: false,
        presenting: false,
        insecureLan: !isSecure,
      });
      return;
    }
    try {
      this.vrSupported = await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      this.vrSupported = false;
    }
    this.ui.setVRButtonState({
      supported: this.vrSupported,
      presenting: this.renderer.xr.isPresenting,
      insecureLan: !isSecure && !this.vrSupported,
    });
  }

  async enterVR() {
    if (this.renderer.xr.isPresenting) {
      await this.renderer.xr.getSession()?.end();
      return;
    }
    if (!window.isSecureContext) {
      this.ui.showToast(
        'Meta Quest 3 membutuhkan HTTPS untuk WebXR lewat Wi-Fi LAN. Buka https://<IP-PC>:8443 atau gunakan USB adb reverse.',
        6000
      );
      return;
    }
    if (!navigator.xr || !this.vrSupported) {
      this.ui.showToast('Headset WebXR tidak terdeteksi di browser ini.', 3500);
      return;
    }
    try {
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local', 'hand-tracking'],
      });
      await this.renderer.xr.setSession(session);
    } catch (err) {
      this.ui.showToast(`Gagal masuk VR: ${err.message}`, 4500);
    }
  }

  toggleAudio() {
    if (!this.audioEl) return;
    if (this.audioPlaying) {
      this.audioEl.pause();
      this.audioPlaying = false;
    } else {
      this.audioEl.play().catch(() => {});
      this.audioPlaying = true;
    }
    this.ui.setAudioState(this.audioPlaying);
    this.vrMenu.updateState({ audioOn: this.audioPlaying });
  }

  applySceneOverride(partial) {
    if (!this.currentScene) return;
    this.savedCalibration.scenes = this.savedCalibration.scenes || {};
    this.savedCalibration.scenes[this.currentScene.id] = {
      ...(this.savedCalibration.scenes[this.currentScene.id] || {}),
      ...partial,
    };
    this.saveCalibration();
    this.syncRoomCalibration();
  }

  resetCurrentSceneCalibration() {
    if (!this.currentScene) return;
    if (this.savedCalibration.scenes) {
      delete this.savedCalibration.scenes[this.currentScene.id];
      this.saveCalibration();
    }
    this.syncRoomCalibration();
  }

  setProjectionMode(mode) {
    this.projectionMode = mode;
    this.syncRoomCalibration();
  }

  setTurnMode(mode) {
    this.turnMode = mode;
    this.savedCalibration.turnMode = mode;
    this.saveCalibration();
    this.vrControls.setTurnMode(mode);
    this.syncCalibrationUI();
  }

  setQuality(quality) {
    this.quality = quality;
    this.savedCalibration.quality = quality;
    this.saveCalibration();
    this.cubemaps.setQuality(quality);
    this.syncCalibrationUI();
    if (this.currentScene) {
      this.loadScene(this.currentScene.id, { preserveOrientation: true });
    }
  }

  syncRoomCalibration() {
    if (!this.currentScene) return;
    const cal = this.getSceneCalibration(this.currentScene);
    this.roomShell.updateGeometry(cal, this.projectionMode);
    this.vrControls.setEyeHeight(cal.viewerEyeHeight);
    this.waypoints.reposition(this.roomShell);
    this.syncCalibrationUI();
  }

  syncCalibrationUI() {
    if (!this.currentScene) return;
    const cal = this.getSceneCalibration(this.currentScene);
    const state = {
      sceneId: this.currentScene.id,
      eyeHeight: cal.viewerEyeHeight,
      roomScale: cal.roomScale,
      projectionMode: this.projectionMode,
      turnMode: this.turnMode,
      quality: this.quality,
      audioOn: this.audioPlaying,
    };
    this.ui.setCalibration(state);
    this.vrMenu.updateState(state);
  }

  /**
   * Zero-Flicker Atomic Scene Loader:
   * 1. Current room remains 100% solid while Web Worker fetches & stitches all 6 faces off-main-thread.
   * 2. Time-sliced GPU upload (1 face per XR frame) fills back-buffer CubeTexture with 0 frame drops.
   * 3. Smooth 150ms comfort black-fade -> atomic swap of cubemap + room geometry + waypoints -> fade in.
   */
  async loadScene(sceneId, { instant = false, targetYaw = null, targetPitch = null, preserveOrientation = false } = {}) {
    const scene = this.sceneMap.get(sceneId);
    if (!scene) return;

    if (this.currentReqId) {
      this.cubemaps.cancelRequest(this.currentReqId);
      this.currentReqId = null;
    }

    const loadToken = Symbol('sceneLoad');
    this.activeLoadToken = loadToken;
    this.ui.setLoadingProgress(0.15);

    try {
      // On initial boot (no scene displayed yet), load 6-tile Level 3 preview first (<100ms)
      // so the viewer NEVER sits on a black screen, then atomically upgrade to full quality.
      if (instant && !this.currentScene && this.quality !== 'preview') {
        const prevReq = this.cubemaps.requestFaces(scene, 'preview');
        const prevFaces = await prevReq.promise;
        if (this.activeLoadToken !== loadToken) return;
        const prevTex = await this.cubemaps.uploadAndSwap(prevFaces);
        if (this.activeLoadToken !== loadToken) return;

        this.currentScene = scene;
        const cal = this.getSceneCalibration(scene);
        this.roomShell.setCubemap(prevTex);
        this.roomShell.updateGeometry(cal, this.projectionMode);
        this.vrControls.setEyeHeight(cal.viewerEyeHeight);
        this.waypoints.setWaypoints(scene.waypoints, this.roomShell);
        this.desktopYaw = Number.isFinite(targetYaw) ? targetYaw : scene.initialYaw || 0;
        this.desktopPitch = Number.isFinite(targetPitch) ? targetPitch : scene.initialPitch || 0;
        this.fade = 0;
        this.fadeAnim = null;
        this.roomShell.setFade(0);
        this.waypoints.setFade(0);
        this.ui.setScene(scene);
        this.syncCalibrationUI();

        // Now silently upgrade to full target quality in background (1-frame atomic swap, 0 flicker)
        const hiReq = this.cubemaps.requestFaces(scene, this.quality, (p) => {
          if (this.activeLoadToken === loadToken) {
            this.ui.setLoadingProgress(0.25 + p * 0.7);
          }
        });
        this.currentReqId = hiReq.requestId;
        const hiFaces = await hiReq.promise;
        if (this.activeLoadToken !== loadToken) return;
        this.currentReqId = null;
        const hiTex = await this.cubemaps.uploadAndSwap(hiFaces);
        if (this.activeLoadToken !== loadToken) return;
        this.roomShell.setCubemap(hiTex);
        this.ui.setLoadingProgress(1);

        const neighbors = (scene.waypoints || [])
          .map((w) => this.sceneMap.get(w.targetSceneId))
          .filter(Boolean);
        this.cubemaps.prefetchScenes(neighbors);
        return;
      }

      const req = this.cubemaps.requestFaces(scene, this.quality, (p) => {
        if (this.activeLoadToken === loadToken) {
          this.ui.setLoadingProgress(0.15 + p * 0.65);
        }
      });
      this.currentReqId = req.requestId;

      const faces = await req.promise;
      if (this.activeLoadToken !== loadToken) return;
      this.currentReqId = null;
      this.ui.setLoadingProgress(0.88);

      // Upload 1 face per frame into hidden back-buffer (zero main-thread spike)
      const uploadPromise = this.cubemaps.uploadAndSwap(faces);

      // Comfort fade-out concurrently only if not initial instant load
      if (!instant && this.currentScene) {
        await this.animateFadeTo(1.0, 150);
      }

      const readyTex = await uploadPromise;
      if (this.activeLoadToken !== loadToken) return;

      // Atomic swap while screen is comfortably dark
      this.currentScene = scene;
      const cal = this.getSceneCalibration(scene);
      this.roomShell.setCubemap(readyTex);
      this.roomShell.updateGeometry(cal, this.projectionMode);
      this.vrControls.setEyeHeight(cal.viewerEyeHeight);
      this.waypoints.setWaypoints(scene.waypoints, this.roomShell);

      if (!preserveOrientation) {
        const nextYaw = Number.isFinite(targetYaw) ? targetYaw : scene.initialYaw || 0;
        const nextPitch = Number.isFinite(targetPitch) ? targetPitch : scene.initialPitch || 0;
        this.desktopYaw = nextYaw;
        this.desktopPitch = nextPitch;
        if (this.renderer.xr.isPresenting) {
          this.vrControls.setYawDeg(nextYaw);
        }
      }

      this.ui.setScene(scene);
      this.syncCalibrationUI();
      this.ui.setLoadingProgress(1);

      if (instant) {
        this.fade = 0;
        this.fadeAnim = null;
        this.roomShell.setFade(0);
        this.waypoints.setFade(0);
      } else {
        await this.animateFadeTo(0.0, 160);
      }

      // Prefetch adjacent rooms in background so next waypoint switch is near-instant
      const neighbors = (scene.waypoints || [])
        .map((w) => this.sceneMap.get(w.targetSceneId))
        .filter(Boolean);
      this.cubemaps.prefetchScenes(neighbors);
    } catch (err) {
      if (err?.message === 'Upload superseded') return;
      console.error('Failed to load scene:', err);
      this.ui.setLoadingProgress(0);
      this.animateFadeTo(0.0, 120);
      this.ui.showToast(`Gagal memuat ruangan: ${err.message}`, 4000);
    }
  }

  /**
   * Driven inside renderer.setAnimationLoop (XRSession.requestAnimationFrame in VR)
   * so comfort black-fade always runs at native 90/120Hz in Meta Quest 3.
   */
  animateFadeTo(target, durationMs) {
    if (this.fadeAnim) {
      this.fadeAnim.resolve();
      this.fadeAnim = null;
    }
    return new Promise((resolve) => {
      if (durationMs <= 0) {
        this.fade = target;
        this.roomShell.setFade(this.fade);
        this.waypoints.setFade(this.fade);
        resolve();
        return;
      }
      this.fadeAnim = {
        start: this.fade,
        target,
        t0: performance.now(),
        durationMs,
        resolve,
      };
    });
  }

  tickFade(now) {
    const anim = this.fadeAnim;
    if (!anim) return;
    const k = Math.min(1, (now - anim.t0) / anim.durationMs);
    this.fade = anim.start + (anim.target - anim.start) * k;
    this.roomShell.setFade(this.fade);
    this.waypoints.setFade(this.fade);
    if (k >= 1) {
      this.fadeAnim = null;
      anim.resolve();
    }
  }

  handleVRHover(hit) {
    this.vrMenu.handleHover(hit);
    if (hit?.object?.userData?.type === 'waypoint') {
      this.waypoints.setHovered(hit.object.userData.waypoint.id);
    } else {
      this.waypoints.setHovered(null);
    }
  }

  handleVRSelect() {
    const targets = [...this.vrMenu.getInteractiveMeshes(), ...this.waypoints.hitTargets];
    const hit = this.vrControls.intersect(targets);
    if (!hit) return;

    if (this.vrMenu.handleSelect(hit, this.renderer.xr.getCamera())) {
      return;
    }

    if (hit.object?.userData?.type === 'waypoint') {
      const wp = hit.object.userData.waypoint;
      this.loadScene(wp.targetSceneId, {
        targetYaw: wp.targetYaw,
        targetPitch: wp.targetPitch,
      });
    }
  }

  initDesktopInput() {
    const canvas = this.canvas;

    const updateNDC = (ev) => {
      const rect = canvas.getBoundingClientRect();
      this.pointerNDC.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNDC.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    };

    canvas.addEventListener('pointerdown', (ev) => {
      if (this.renderer.xr.isPresenting) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      canvas.classList.add('dragging');
      canvas.setPointerCapture(ev.pointerId);
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (this.renderer.xr.isPresenting) return;
      updateNDC(ev);
      if (this.isDragging) {
        const dx = ev.clientX - this.lastPointer.x;
        const dy = ev.clientY - this.lastPointer.y;
        if (Math.hypot(dx, dy) > 3) this.dragMoved = true;
        this.lastPointer = { x: ev.clientX, y: ev.clientY };

        const sensitivity = (this.desktopFov / 72) * 0.22;
        this.desktopYaw = (this.desktopYaw - dx * sensitivity + 360) % 360;
        this.desktopPitch = THREE.MathUtils.clamp(this.desktopPitch + dy * sensitivity, -85, 85);
      } else {
        this.mouseRaycaster.setFromCamera(this.pointerNDC, this.camera);
        const hits = this.mouseRaycaster.intersectObjects(this.waypoints.hitTargets, false);
        const hit = hits[0];
        if (hit?.object?.userData?.type === 'waypoint') {
          this.waypoints.setHovered(hit.object.userData.waypoint.id);
          canvas.classList.add('pointer');
        } else {
          this.waypoints.setHovered(null);
          canvas.classList.remove('pointer');
        }
      }
    });

    canvas.addEventListener('pointerup', (ev) => {
      if (this.renderer.xr.isPresenting) return;
      this.isDragging = false;
      canvas.classList.remove('dragging');
      if (!this.dragMoved) {
        updateNDC(ev);
        this.mouseRaycaster.setFromCamera(this.pointerNDC, this.camera);
        const hits = this.mouseRaycaster.intersectObjects(this.waypoints.hitTargets, false);
        const hit = hits[0];
        if (hit?.object?.userData?.type === 'waypoint') {
          const wp = hit.object.userData.waypoint;
          this.loadScene(wp.targetSceneId, {
            targetYaw: wp.targetYaw,
            targetPitch: wp.targetPitch,
          });
        }
      }
    });

    canvas.addEventListener(
      'wheel',
      (ev) => {
        if (this.renderer.xr.isPresenting) return;
        ev.preventDefault();
        this.desktopFov = THREE.MathUtils.clamp(this.desktopFov + ev.deltaY * 0.04, 42, 96);
        this.camera.fov = this.desktopFov;
        this.camera.updateProjectionMatrix();
      },
      { passive: false }
    );
  }

  renderFrame(now) {
    const dtSec = Math.min(0.1, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    const timeSec = now * 0.001;

    // Drive comfort black-fade inside XR animation loop (90/120Hz native)
    this.tickFade(now);

    // Upload at most 1 cubemap face per frame to guarantee 0 frame-drop flicker
    this.cubemaps.tickUpload();

    const camWorldPos = new THREE.Vector3();

    if (this.renderer.xr.isPresenting) {
      this.vrControls.updateXR(dtSec);
      const xrCam = this.renderer.xr.getCamera();
      xrCam.getWorldPosition(camWorldPos);

      this.vrMenu.updateDock(xrCam);
      const interactive = [...this.vrMenu.getInteractiveMeshes(), ...this.waypoints.hitTargets];
      this.vrControls.intersect(interactive);

      // Update live viewing yaw for VR floorplan radar
      const fwd = new THREE.Vector3();
      xrCam.getWorldDirection(fwd);
      const yawDeg = (THREE.MathUtils.radToDeg(Math.atan2(fwd.x, -fwd.z)) + 360) % 360;
      this.vrMenu.state.cameraYawDeg = yawDeg;
    } else {
      // Desktop / Mobile camera rotation around anchored eye height
      const euler = new THREE.Euler(
        THREE.MathUtils.degToRad(this.desktopPitch),
        THREE.MathUtils.degToRad(-this.desktopYaw),
        0,
        'YXZ'
      );
      this.camera.quaternion.setFromEuler(euler);
      this.camera.getWorldPosition(camWorldPos);
      this.ui.updateRadar(this.desktopYaw);
    }

    this.waypoints.update(camWorldPos, timeSec);
    this.renderer.render(this.scene, this.camera);
  }
}

async function boot() {
  try {
    const res = await fetch('./tour.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`Gagal memuat tour.json (HTTP ${res.status})`);
    const tour = await res.json();
    document.title = tour.title || '360 VR Tour';
    window.__TOUR_APP__ = new Quest3TourApp(tour);
  } catch (err) {
    document.body.innerHTML = `<div style="padding:32px;color:#f87171;font-family:system-ui"><h2>Gagal memuat Virtual Tour</h2><p>${err.message}</p></div>`;
    console.error(err);
  }
}

boot();
