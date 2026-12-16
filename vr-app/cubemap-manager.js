import * as THREE from './vendor/three.module.min.js';

const QUALITY_PRESETS = {
  ultra: { label: 'Ultra (2.5K)', maxLevel: 0, maxSize: 2560 },
  balanced: { label: 'Balanced (1.5K)', maxLevel: 1, maxSize: 1536 },
  fast: { label: 'Fast (1K)', maxLevel: 2, maxSize: 1024 },
  preview: { label: 'Preview (512)', maxLevel: 3, maxSize: 512 },
};

function createPlaceholderCanvas() {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 4;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0b111e';
  ctx.fillRect(0, 0, 4, 4);
  return c;
}

function makeCubeTexture(images, maxAnisotropy) {
  const tex = new THREE.CubeTexture(images);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(16, maxAnisotropy || 4);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Double-buffered Cubemap Manager using Three.js r170 native WebGL2 texture allocation.
 * Guarantees 0% tile pop-in and 0% flicker in Meta Quest 3:
 * - Decodes & stitches all 6 faces off-main-thread in tile-worker.js (ImageBitmap)
 * - Allocates & uploads a fresh immutable THREE.CubeTexture via renderer.initTexture()
 * - Atomically swaps frontTex only after all 6 faces & mipmaps are GPU-resident
 */
export class CubemapManager {
  constructor(renderer, workerUrl) {
    this.renderer = renderer;
    this.maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    this.maxCubeSize = Math.min(2560, renderer.capabilities.maxCubemapSize || 2048);

    const ph = createPlaceholderCanvas();
    this.frontTex = makeCubeTexture([ph, ph, ph, ph, ph, ph], this.maxAnisotropy);
    this.renderer.initTexture(this.frontTex);

    this.worker = new Worker(workerUrl, { type: 'module' });
    this.pending = new Map();
    this.nextReqId = 1;

    // LRU cache of stitched ImageBitmap[6] keyed by `${sceneId}@${size}`
    this.cache = new Map();
    this.maxCacheEntries = 6;

    this.pendingSwapJob = null;
    this.quality = 'balanced';
    this.baseUrl = new URL('./', window.location.href).href;

    this.worker.onerror = (err) => {
      console.error('Tile worker error:', err);
      for (const [, entry] of this.pending) {
        entry.reject(new Error(err?.message || 'Tile worker crashed'));
      }
      this.pending.clear();
    };

    this.worker.onmessage = (ev) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) {
        if (msg.faces) msg.faces.forEach((b) => b?.close?.());
        return;
      }
      if (msg.type === 'progress') {
        entry.onProgress?.(msg.completedFaces / 6);
        return;
      }
      this.pending.delete(msg.requestId);
      if (msg.type === 'loaded') {
        entry.resolve(msg.faces);
      } else {
        entry.reject(new Error(msg.message || 'Tile worker error'));
      }
    };
  }

  getQualityPresets() {
    return QUALITY_PRESETS;
  }

  setQuality(qualityKey) {
    if (QUALITY_PRESETS[qualityKey]) {
      this.quality = qualityKey;
    }
  }

  pickLevel(scene, overrideQuality) {
    const preset = QUALITY_PRESETS[overrideQuality || this.quality] || QUALITY_PRESETS.balanced;
    const levels = scene.levels || [];
    const chosen = levels.find((l) => l.level === preset.maxLevel) || levels[0];
    if (!chosen) throw new Error(`No cubemap levels for scene ${scene.id}`);
    const targetSize = Math.min(chosen.size, preset.maxSize, this.maxCubeSize);
    return { level: chosen, targetSize };
  }

  requestFaces(scene, overrideQuality, onProgress) {
    const { level, targetSize } = this.pickLevel(scene, overrideQuality);
    const cacheKey = `${scene.id}@${targetSize}`;

    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      onProgress?.(1);
      return {
        requestId: null,
        cacheKey,
        promise: Promise.resolve(cached),
      };
    }

    const requestId = this.nextReqId++;
    const promise = new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        onProgress,
        resolve: (faces) => {
          this.storeCache(cacheKey, faces);
          resolve(faces);
        },
        reject,
      });
    });

    this.worker.postMessage({
      type: 'load',
      requestId,
      baseUrl: this.baseUrl,
      urlTemplate: level.urlTemplate,
      grid: level.grid,
      nativeSize: level.size,
      targetSize,
    });

    return { requestId, cacheKey, promise };
  }

  cancelRequest(requestId) {
    if (!requestId) return;
    if (this.pending.has(requestId)) {
      this.pending.delete(requestId);
      this.worker.postMessage({ type: 'cancel', requestId });
    }
  }

  storeCache(key, faces) {
    if (this.cache.has(key)) return;
    this.cache.set(key, faces);
    while (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      const oldestFaces = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (this.frontTex?.images !== oldestFaces) {
        oldestFaces?.forEach?.((b) => b?.close?.());
      }
    }
  }

  /**
   * Queues a fresh THREE.CubeTexture upload from pre-decoded ImageBitmaps
   * on the next animation frame, then atomically swaps it into frontTex.
   */
  uploadAndSwap(faces) {
    if (this.pendingSwapJob) {
      this.pendingSwapJob.reject(new Error('Upload superseded'));
      this.pendingSwapJob = null;
    }

    return new Promise((resolve, reject) => {
      this.pendingSwapJob = { faces, resolve, reject };
    });
  }

  tickUpload() {
    const job = this.pendingSwapJob;
    if (!job) return;
    this.pendingSwapJob = null;

    try {
      const nextTex = makeCubeTexture(job.faces, this.maxAnisotropy);
      this.renderer.initTexture(nextTex);
      const oldFront = this.frontTex;
      this.frontTex = nextTex;
      if (oldFront) oldFront.dispose();
      job.resolve(this.frontTex);
    } catch (err) {
      job.reject(err);
    }
  }

  prefetchScenes(scenes) {
    if (!scenes?.length) return;
    for (const sc of scenes.slice(0, 2)) {
      const { targetSize } = this.pickLevel(sc);
      const key = `${sc.id}@${targetSize}`;
      if (!this.cache.has(key)) {
        this.requestFaces(sc).promise.catch(() => {});
      }
    }
  }

  dispose() {
    this.worker.terminate();
    this.frontTex?.dispose();
    for (const faces of this.cache.values()) {
      faces?.forEach?.((b) => b?.close?.());
    }
    this.cache.clear();
  }
}
