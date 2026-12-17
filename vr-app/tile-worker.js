/* Off-main-thread 6-face cubemap tile stitcher for zero-flicker Quest 3 VR. */

// Three.js CubeTexture face order: [+X, -X, +Y, -Y, +Z, -Z]
// Verified against 3DVista cubemap seams with shader sampleDir = vec3(d.x, d.y, -d.z):
const FACE_ORDER = ['r', 'l', 'u', 'd', 'f', 'b'];

const activeControllers = new Map();

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const MAX_TILE_RETRIES = 4;

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchTileBitmap(url, signal) {
  let lastErr = null;
  for (let attempt = 0; attempt <= MAX_TILE_RETRIES; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const res = await fetch(url, {
        signal,
        cache: attempt === 0 ? 'force-cache' : 'reload',
      });
      if (res.ok) {
        const blob = await res.blob();
        return await createImageBitmap(blob);
      }
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
      if (!RETRYABLE_STATUS.has(res.status) || attempt === MAX_TILE_RETRIES) {
        throw lastErr;
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      lastErr = err;
      if (attempt === MAX_TILE_RETRIES) throw err;
    }
    const backoff = 300 * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
    await sleepWithAbort(backoff, signal);
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

async function stitchFace({ baseUrl, urlTemplate, face, grid, nativeSize, targetSize, signal, onTileDone }) {
  const tileNative = nativeSize / grid;
  const tileUrls = [];
  for (let row = 0; row < grid; row++) {
    for (let col = 0; col < grid; col++) {
      const rel = urlTemplate
        .replace('{face}', face)
        .replace('{row}', String(row))
        .replace('{column}', String(col));
      tileUrls.push({ row, col, url: new URL(rel, baseUrl).href });
    }
  }

  // Bounded concurrency (3 per face, 2 faces = max 6) avoids GitHub Pages/CDN 503 bursts
  const bitmaps = new Array(tileUrls.length);
  let cursor = 0;
  const concurrency = Math.min(3, tileUrls.length);
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < tileUrls.length) {
        const idx = cursor++;
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        bitmaps[idx] = await fetchTileBitmap(tileUrls[idx].url, signal);
        onTileDone?.();
      }
    })
  );

  if (signal.aborted) {
    bitmaps.forEach((b) => b?.close?.());
    throw new DOMException('Aborted', 'AbortError');
  }

  // Single-tile fast path (Level 3) when no resize needed
  if (grid === 1 && targetSize === nativeSize) {
    return bitmaps[0];
  }

  const canvas = new OffscreenCanvas(targetSize, targetSize);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const scale = targetSize / nativeSize;
  for (let i = 0; i < tileUrls.length; i++) {
    const { row, col } = tileUrls[i];
    const bmp = bitmaps[i];
    const dx = Math.floor(col * tileNative * scale);
    const dy = Math.floor(row * tileNative * scale);
    const dw = Math.ceil((col + 1) * tileNative * scale) - dx;
    const dh = Math.ceil((row + 1) * tileNative * scale) - dy;
    ctx.drawImage(bmp, dx, dy, dw, dh);
    bmp.close();
  }

  return canvas.transferToImageBitmap();
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'cancel') {
    const ctrl = activeControllers.get(msg.requestId);
    if (ctrl) {
      ctrl.abort();
      activeControllers.delete(msg.requestId);
    }
    return;
  }

  if (msg.type !== 'load') return;

  const { requestId, baseUrl, urlTemplate, grid, nativeSize, targetSize } = msg;
  const controller = new AbortController();
  activeControllers.set(requestId, controller);

  try {
    const faces = new Array(6);
    const totalTiles = 6 * grid * grid;
    let completedTiles = 0;
    let lastReported = 0;
    const onTileDone = () => {
      completedTiles++;
      const ratio = completedTiles / totalTiles;
      if (ratio - lastReported >= 0.03 || completedTiles === totalTiles) {
        lastReported = ratio;
        self.postMessage({ type: 'progress', requestId, progress: ratio });
      }
    };

    // Load faces in pairs (2 faces concurrently) for fast, smooth streaming
    for (let i = 0; i < 6; i += 2) {
      const pair = [i, i + 1].filter((idx) => idx < 6);
      const results = await Promise.all(
        pair.map((idx) =>
          stitchFace({
            baseUrl,
            urlTemplate,
            face: FACE_ORDER[idx],
            grid,
            nativeSize,
            targetSize,
            signal: controller.signal,
            onTileDone,
          })
        )
      );
      pair.forEach((idx, k) => {
        faces[idx] = results[k];
      });
    }

    activeControllers.delete(requestId);
    self.postMessage({ type: 'loaded', requestId, faces, targetSize }, faces);
  } catch (err) {
    activeControllers.delete(requestId);
    if (err?.name === 'AbortError') return;
    self.postMessage({ type: 'error', requestId, message: err?.message || String(err) });
  }
};
