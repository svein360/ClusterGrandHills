/* Controller yaw for the tour's native WebXR viewer. Uses WebXR's native offset spaces. */
(() => {
  const allowedAngles = [0, 15, 30, 45];

  function makeInput(angle) {
    let controller, armed = false, pressed = false;
    const hasStick = input => input.gamepad?.mapping === "xr-standard"
      && input.gamepad.axes.length >= 4;

    return inputs => {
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
      }
      if (!active) return;
      const [, , x, y] = active.gamepad.axes;
      const centered = Math.hypot(x, y) <= .3;
      const recenter = clicking && !pressed && centered;
      pressed = clicking;
      if (centered) armed = true;
      if (recenter) return 0;
      if (!armed || clicking || Math.abs(x) < .7 || Math.abs(x) <= Math.abs(y)) return;
      armed = false;
      return Math.sign(x) * angle;
    };
  }

  function rotateOrigin(translation, center, radians) {
    const x = translation.x - center.x;
    const z = translation.z - center.z;
    const cosine = Math.cos(radians);
    const sine = Math.sin(radians);
    return {x: center.x + cosine * x + sine * z, y: translation.y, z: center.z - sine * x + cosine * z};
  }

  function makeTourController(angle) {
    const sessions = new WeakMap();

    return (session, frame, local) => {
      if (!angle) return local;
      let state = sessions.get(session);
      if (session.visibilityState !== "visible") {
        if (state && !state.blurred) {
          state.read = makeInput(angle);
          state.blurred = true;
        }
        return state?.local === local ? state.space : local;
      }
      if (!state || state.local !== local) {
        state = {local, space: local, yaw: 0, translation: {x:0, y:0, z:0}, read: makeInput(angle)};
        sessions.set(session, state);
        local.addEventListener("reset", () => {
          state.space = local;
          state.yaw = 0;
          state.translation = {x:0, y:0, z:0};
          state.read = makeInput(angle);
        });
      }

      state.blurred = false;
      const input = state.read(session.inputSources);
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
  window.L7TourControls = {
    makeInput, makeTourController, spaceForFrame: makeTourController(angle), angle
  };
})();
