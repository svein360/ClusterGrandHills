import * as THREE from './vendor/three.module.min.js';

/**
 * Builds a smooth Filleted Architectural Slab-Dome (Flat Floor at y=0,
 * vertical room wall at radius R, flat ceiling at y=ceilingHeight,
 * connected by smooth quarter-circle fillets).
 *
 * Why this solves BOTH "POV Terbang" and "Object Raksasa" in Meta Quest 3:
 * - Real 3D floor plane at y=0 gives true stereo convergence ~1.50m below eyes (grounded feet!).
 * - Real room-scale walls (1.7m bathroom .. 4.2m living room) give true stereo convergence
 *   so Emmert's Law locks sofas, sinks, doors, and beds to natural 1:1 human scale!
 * - Projective shader samples the cubemap from (0, captureHeight, 0), allowing the viewer's
 *   eye height to be lowered cleanly to natural standing height (~1.50m) even when the
 *   original CGI render camera was placed too high (1.75m indoors / 3.1m outdoors).
 */
export function buildRoomShellGeometry({
  roomRadius = 3.5,
  ceilingHeight = 3.0,
  filletRatio = 0.3,
  mode = 'room-scale',
}) {
  if (mode === 'classic-skybox') {
    const sphere = new THREE.SphereGeometry(40, 48, 32);
    // Keep normals facing inward so BackSide / FrontSide is consistent
    sphere.scale(-1, 1, 1);
    return sphere;
  }

  const R = Math.max(1.2, roomRadius);
  const H = Math.max(2.2, ceilingHeight);
  const rFillet = Math.min(R * filletRatio, H * 0.34, 1.8);
  const floorFlatR = Math.max(0.15, R - rFillet);
  const ceilFlatR = Math.max(0.15, R - rFillet);

  const profile = [];

  // 1. Floor center (y = 0) to floor fillet start
  const floorSteps = 8;
  for (let i = 0; i <= floorSteps; i++) {
    const t = i / floorSteps;
    profile.push(new THREE.Vector2(Math.max(0.001, t * floorFlatR), 0));
  }

  // 2. Floor-to-wall fillet arc
  const arcSteps = 10;
  for (let i = 1; i <= arcSteps; i++) {
    const a = -Math.PI / 2 + (i / arcSteps) * (Math.PI / 2);
    const x = floorFlatR + Math.cos(a) * rFillet;
    const y = rFillet + Math.sin(a) * rFillet;
    profile.push(new THREE.Vector2(x, y));
  }

  // 3. Vertical wall from y = rFillet to y = H - rFillet
  const wallH = H - 2 * rFillet;
  if (wallH > 0.02) {
    const wallSteps = 6;
    for (let i = 1; i <= wallSteps; i++) {
      const t = i / wallSteps;
      profile.push(new THREE.Vector2(R, rFillet + t * wallH));
    }
  }

  // 4. Wall-to-ceiling fillet arc
  for (let i = 1; i <= arcSteps; i++) {
    const a = (i / arcSteps) * (Math.PI / 2);
    const x = ceilFlatR + Math.cos(a) * rFillet;
    const y = H - rFillet + Math.sin(a) * rFillet;
    profile.push(new THREE.Vector2(x, y));
  }

  // 5. Ceiling flat disk back to center (y = H)
  for (let i = 1; i <= floorSteps; i++) {
    const t = 1 - i / floorSteps;
    profile.push(new THREE.Vector2(Math.max(0.001, t * ceilFlatR), H));
  }

  const geom = new THREE.LatheGeometry(profile, 72);
  // Reverse winding so interior faces render on FrontSide
  geom.scale(-1, 1, 1);
  return geom;
}

const VERTEX_SHADER = /* glsl */ `
  varying vec3 vRoomPos;
  void main() {
    vRoomPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform samplerCube uCubemap;
  uniform float uCaptureHeight;
  uniform float uFade;
  uniform float uIsSkybox;
  varying vec3 vRoomPos;

  void main() {
    vec3 origin = vec3(0.0, uIsSkybox > 0.5 ? 0.0 : uCaptureHeight, 0.0);
    vec3 ray = normalize(vRoomPos - origin);
    // Verified 3DVista cubemap convention: faces [r, l, u, d, f, b] with negated Z lookup
    vec3 cubeDir = vec3(ray.x, ray.y, -ray.z);
    vec4 texel = textureCube(uCubemap, cubeDir);
    vec3 color = texel.rgb * (1.0 - clamp(uFade, 0.0, 1.0));
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

export class RoomShell {
  constructor(initialCubemap) {
    this.mode = 'room-scale';
    this.params = {
      captureHeight: 1.68,
      viewerEyeHeight: 1.50,
      roomRadius: 3.5,
      ceilingHeight: 3.0,
      filletRatio: 0.30,
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uCubemap: { value: initialCubemap },
        uCaptureHeight: { value: this.params.captureHeight },
        uFade: { value: 0.0 },
        uIsSkybox: { value: 0.0 },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(
      buildRoomShellGeometry({ ...this.params, mode: this.mode }),
      this.material
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  setCubemap(cubeTex) {
    this.material.uniforms.uCubemap.value = cubeTex;
  }

  setFade(fade) {
    this.material.uniforms.uFade.value = THREE.MathUtils.clamp(fade, 0, 1);
  }

  updateGeometry(params, mode = this.mode) {
    this.mode = mode;
    this.params = { ...this.params, ...params };
    this.material.uniforms.uCaptureHeight.value = this.params.captureHeight;
    this.material.uniforms.uIsSkybox.value = mode === 'classic-skybox' ? 1.0 : 0.0;

    const oldGeom = this.mesh.geometry;
    this.mesh.geometry = buildRoomShellGeometry({ ...this.params, mode });
    oldGeom.dispose();
  }

  /**
   * Projects a 3DVista (yawDeg, pitchDeg) ray from (0, captureHeight, 0)
   * onto the room floor/wall shell, clamped to ergonomic Quest 3 stereo distance.
   */
  projectRayPoint(yawDeg, pitchDeg) {
    const phi = THREE.MathUtils.degToRad(pitchDeg);
    const theta = THREE.MathUtils.degToRad(yawDeg);
    const dir = new THREE.Vector3(
      Math.cos(phi) * Math.sin(theta),
      Math.sin(phi),
      -Math.cos(phi) * Math.cos(theta)
    ).normalize();

    const originY = this.params.captureHeight;
    const R = this.params.roomRadius;
    const H = this.params.ceilingHeight;

    let t = R;
    // Ray-plane intersection with floor (y = 0)
    if (dir.y < -0.05) {
      const tFloor = -originY / dir.y;
      if (tFloor > 0) t = Math.min(t, tFloor);
    }
    // Ray-plane intersection with ceiling (y = H)
    if (dir.y > 0.05) {
      const tCeil = (H - originY) / dir.y;
      if (tCeil > 0) t = Math.min(t, tCeil);
    }
    // Ray-cylinder intersection with wall (x^2 + z^2 = R^2)
    const horiz = Math.hypot(dir.x, dir.z);
    if (horiz > 0.001) {
      t = Math.min(t, R / horiz);
    }

    // Pull slightly inside shell and clamp to comfortable Quest 3 convergence distance
    const dist = THREE.MathUtils.clamp(t * 0.86, 1.25, 3.4);
    return new THREE.Vector3(
      dir.x * dist,
      Math.max(0.14, originY + dir.y * dist),
      dir.z * dist
    );
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
