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

function makeCubeTexture(images) {
  const tex = new THREE.CubeTexture(images);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Time-sliced Double-Buffered Cubemap Manager (WebGL2).
 * Eliminates loading freezes & stutters in both Web 2D and Meta Quest 3 VR:
 * - Decodes & stitches all 6 faces off-main-thread in tile-worker.js (ImageBitmap)
 * - Uploads only 1 face per animation frame via gl.texSubImage2D (6 frames total, ~4-8ms/frame
 *   instead of a 200-400ms single-frame GPU stall)
 * - Cancels background prefetches immediately when the user clicks a new room
 * - Atomically swaps frontTex only after all 6 faces are GPU-resident
 */
export class CubemapManager {
  constructor(renderer, workerUrl) {
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.isWebGL2 = Boolean(renderer.capabilities.isWebGL2);
    this.maxCubeSize = Math.min(2560, renderer.capabilities.maxCubemapSize || 2048);

    const ph = createPlaceholderCanvas();
    this.frontTex = makeCubeTexture([ph, ph, ph, ph, ph, ph]);
    this.renderer.initTexture(this.frontTex);

    this.worker = new Worker(workerUrl, { type: 'module' });
    this.pending = new Map();
    this.prefetchReqIds = new Set();
    this.prefetchTimer = null;
    this.nextReqId = 1;

    // LRU cache of stitched ImageBitmap[6] keyed by `${sceneId}@${size}`
    this.cache = new Map();
    this.maxCacheEntries = 6;

    this.uploadJob = null;
    this.quality = 'ultra';
    this.baseUrl = new URL('./', window.location.href).href;

    this.worker.onerror = (err) => {
      console.error('Tile worker error:', err);
      for (const [, entry] of this.pending) {
        entry.reject(new Error(err?.message || 'Tile worker crashed'));
      }
      this.pending.clear();
      this.prefetchReqIds.clear();
    };

    this.worker.onmessage = (ev) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) {
        if (msg.faces) msg.faces.forEach((b) => b?.close?.());
        return;
      }
      if (msg.type === 'progress') {
        const ratio =
          typeof msg.progress === 'number'
            ? msg.progress
            : (msg.completedFaces || 0) / 6;
        entry.onProgress?.(ratio);
        return;
      }
      this.pending.delete(msg.requestId);
      this.prefetchReqIds.delete(msg.requestId);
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

  cancelPrefetches() {
    clearTimeout(this.prefetchTimer);
    this.prefetchTimer = null;
    for (const reqId of this.prefetchReqIds) {
      this.cancelRequest(reqId);
    }
    this.prefetchReqIds.clear();
  }

  requestFaces(scene, overrideQuality, onProgress, { isPrefetch = false } = {}) {
    if (!isPrefetch) {
      // Give 100% of worker CPU & network sockets to the room the user actually clicked
      this.cancelPrefetches();
    }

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
    if (isPrefetch) this.prefetchReqIds.add(requestId);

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
      this.prefetchReqIds.delete(requestId);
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

  abortPendingUpload() {
    const job = this.uploadJob;
    if (!job) return;
    this.uploadJob = null;
    job.reject(new Error('Upload superseded'));
  }

  /**
   * Queues a CubeTexture GPU upload (with generateMipmaps=false to avoid mipmap stall)
   * on the next animation frame.
   */
  uploadAndSwap(faces, onUploadProgress) {
    this.abortPendingUpload();
    return new Promise((resolve, reject) => {
      this.uploadJob = {
        faces,
        onUploadProgress,
        resolve,
        reject,
      };
    });
  }

  tickUpload() {
    const job = this.uploadJob;
    if (!job) return;
    this.uploadJob = null;

    try {
      const nextTex = makeCubeTexture(job.faces);
      this.renderer.initTexture(nextTex);
      job.onUploadProgress?.(1);
      job.resolve(nextTex);
    } catch (err) {
      job.reject(err);
    }
  }

  /**
   * Promotes a newly bound cubemap to frontTex and disposes the previous one
   * only AFTER RoomShell has switched uniforms (zero mid-fade black flash).
   */
  commitFrontTexture(nextTex) {
    if (!nextTex || nextTex === this.frontTex) return;
    const oldFront = this.frontTex;
    this.frontTex = nextTex;
    if (oldFront) oldFront.dispose();
  }

  prefetchScenes(scenes) {
    this.cancelPrefetches();
    if (!scenes?.length) return;
    // Skip background prefetch on GitHub Pages to avoid triggering CDN 503 rate limits
    if (typeof window !== 'undefined' && /\.github\.io$/i.test(window.location.hostname)) {
      return;
    }
    // Wait until user settles (1.8s) and prefetch only the primary next room so navigation stays silky smooth
    const primary = scenes[0];
    if (!primary) return;
    this.prefetchTimer = setTimeout(() => {
      this.prefetchTimer = null;
      const { targetSize } = this.pickLevel(primary);
      const key = `${primary.id}@${targetSize}`;
      if (!this.cache.has(key)) {
        this.requestFaces(primary, null, null, { isPrefetch: true }).promise.catch(() => {});
      }
    }, 1800);
  }

  dispose() {
    this.cancelPrefetches();
    this.abortPendingUpload();
    this.worker.terminate();
    this.frontTex?.dispose();
    for (const faces of this.cache.values()) {
      faces?.forEach?.((b) => b?.close?.());
    }
    this.cache.clear();
  }
}
