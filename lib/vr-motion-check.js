/* Opt-in VR frame timing. Measurements stay in this tab. */
(() => {
  const mode = new URLSearchParams(location.search).get("vrperf");
  if (mode !== "normal" && mode !== "light") return;

  const label = mode === "light" ? "Lighter VR render" : "Standard VR render";
  const sessions = new WeakMap();

  function show(text) {
    let panel = document.querySelector("#vr-motion-summary");
    if (!panel) {
      panel = document.createElement("output");
      panel.id = "vr-motion-summary";
      panel.setAttribute("aria-live", "polite");
      panel.style.cssText = "position:fixed;top:8px;left:50%;transform:translateX(-50%);"
        + "z-index:2147483640;max-width:calc(100% - 28px);padding:8px 12px;border-radius:8px;"
        + "background:#182223;color:white;font:14px system-ui;pointer-events:none;white-space:pre-line";
      document.body.appendChild(panel);
    }
    panel.textContent = text;
  }

  function percentile(buckets, count, ratio) {
    const rank = Math.ceil(count * ratio);
    let seen = 0;
    for (let i = 0; i < buckets.length; i++) {
      seen += buckets[i];
      if (seen >= rank) return i;
    }
    return buckets.length - 1;
  }

  function report(session, state) {
    const {count, duration, layer, slowGaps, buckets, worst} = state;
    const size = layer ? ` · XR buffer ${layer.framebufferWidth}×${layer.framebufferHeight}` : "";
    if (!count) {
      show(`${label}${size}\nNo visible VR frame intervals captured.`);
      return;
    }
    const refresh = session.frameRate;
    const gaps = Number.isFinite(refresh) && refresh > 0
      ? `\nRuntime target ${refresh} Hz · ${slowGaps} callback gaps above 1.5× its frame interval` : "";
    show(`${label}${size}\n${(count * 1000 / duration).toFixed(1)} callbacks/s · `
      + `95th-percentile gap ${percentile(buckets, count, .95)} ms · longest ${worst.toFixed(1)} ms` + gaps);
  }

  window.L7VRMotionCheck = {
    framebufferScale(scale) {
      return mode === "light" ? scale * .8 : scale;
    },
    sample(session, time) {
      let state = sessions.get(session);
      if (!state) {
        state = {count:0, duration:0, last:undefined, layer:session.renderState.baseLayer, slowGaps:0,
          buckets:new Uint32Array(251), worst:0};
        sessions.set(session, state);
        session.addEventListener("visibilitychange", () => { state.last = undefined; });
        session.addEventListener("end", () => report(session, state), {once:true});
      }
      if (session.visibilityState !== "visible") {
        state.last = undefined;
        return;
      }
      const interval = time - state.last;
      state.last = time;
      if (!Number.isFinite(interval) || interval <= 0) return;
      state.count++;
      state.duration += interval;
      state.worst = Math.max(state.worst, interval);
      state.buckets[Math.min(state.buckets.length - 1, Math.round(interval))]++;
      const refresh = session.frameRate;
      if (Number.isFinite(refresh) && refresh > 0 && interval > 1500 / refresh) state.slowGaps++;
    }
  };

  document.addEventListener("DOMContentLoaded", () => show(
    `${label} · Frame timing appears here after you exit VR.`), {once:true});
})();
