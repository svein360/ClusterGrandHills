/* Controller yaw for the tour's native WebXR viewer. Uses WebXR's native offset spaces. */
(() => {
  const allowedAngles = [0, 15, 30, 45];
  const smoothMaxDegreesPerSecond = 45;
  const stickCenter = .3;

  function makeInput(mode) {
    let controller, lastTime, armed = false, pressed = false;
    const hasStick = input => input.gamepad?.mapping === "xr-standard"
      && input.gamepad.axes.length >= 4;

    return (inputs, time) => {
      let active;
      for (const input of inputs) {
        if (!hasStick(input)) continue;
        if (input.handedness === "right") {
          active = input;
          break;
        }
        if (input.handedness === "left") active = input;
      }

      const clicking = Boolean(active?.gamepad.buttons?.[3]?.pressed);
      if (active !== controller) {
        controller = active;
        armed = false;
        pressed = clicking;
        lastTime = undefined;
      }
      if (!active) return;
      const elapsed = time - lastTime;
      lastTime = time;
      const [, , x, y] = active.gamepad.axes;
      const centered = Math.hypot(x, y) <= stickCenter;
      const recenter = clicking && !pressed && centered;
      pressed = clicking;
      if (centered) armed = true;
      if (recenter) return 0;
      const sideways = Math.abs(x);
      if (!armed || clicking || sideways <= Math.abs(y) || sideways <= stickCenter) return;
      if (mode === "smooth") {
        if (!Number.isFinite(elapsed) || elapsed <= 0) return;
        const deflection = (Math.min(1, sideways) - stickCenter) / (1 - stickCenter);
        // Bound the first visible turn after a delayed frame.
        return Math.sign(x) * deflection * smoothMaxDegreesPerSecond * Math.min(elapsed, 32) / 1000;
      }
      if (sideways < .7) return;
      armed = false;
      return Math.sign(x) * mode;
    };
  }

  function rotateOrigin(translation, center, radians) {
    const x = translation.x - center.x;
    const z = translation.z - center.z;
    const cosine = Math.cos(radians);
    const sine = Math.sin(radians);
    return {x: center.x + cosine * x + sine * z, y: translation.y, z: center.z - sine * x + cosine * z};
  }

  function makeTourController(mode) {
    const sessions = new WeakMap();

    return (session, frame, local, time) => {
      if (!mode) return local;
      let state = sessions.get(session);
      if (session.visibilityState !== "visible") {
        if (state && !state.blurred) {
          state.read = makeInput(mode);
          state.blurred = true;
        }
        return state?.local === local ? state.space : local;
      }
      if (!state || state.local !== local) {
        state = {local, space: local, yaw: 0, translation: {x:0, y:0, z:0}, read: makeInput(mode)};
        sessions.set(session, state);
        local.addEventListener("reset", () => {
          state.space = local;
          state.yaw = 0;
          state.translation = {x:0, y:0, z:0};
          state.read = makeInput(mode);
        });
      }

      state.blurred = false;
      const input = state.read(session.inputSources, time);
      const step = input === 0 ? -state.yaw : input;
      if (!step) return state.space;
      const center = frame.getViewerPose(local)?.transform.position;
      if (!center) return state.space;

      // Keep the current eye midpoint fixed when turning or resetting the heading.
      const delta = step * Math.PI / 180;
      const translation = rotateOrigin(state.translation, center, delta);
      const yaw = (state.yaw + step) % 360;
      const half = yaw * Math.PI / 360;
      const offset = new XRRigidTransform(translation, {x:0, y:Math.sin(half), z:0, w:Math.cos(half)});
      state.space = local.getOffsetReferenceSpace(offset);
      state.yaw = yaw;
      state.translation = translation;
      return state.space;
    };
  }

  const requested = new URLSearchParams(location.search).get("turn");
  const angle = requested !== null && allowedAngles.includes(Number(requested)) ? Number(requested) : 30;
  const mode = requested === "smooth" ? requested : angle;
  window.L7TourControls = {
    makeInput, makeTourController, spaceForFrame: makeTourController(mode), angle, mode
  };
})();
