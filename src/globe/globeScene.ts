import * as THREE from 'three';
import type { ColorTheme, ProcessedRoute, StudioConfig } from '../types';
import {
  CameraFrameState,
  evaluateCameraAtTime,
  GLOBE_FOV_DEG,
  PORTRAIT_ASPECT
} from '../camera/flyToCamera';
import { angularDistanceRad, clamp, latLonToVec3, slerpUnitVec3 } from '../geo/spherical';
import {
  buildCountryBordersGeometry,
  buildEarthTextureCanvas,
  buildGraticuleGeometry,
  getCountryHighlightGeometries
} from './globeGeometry';
import { THEME_PALETTES, ThemePalette } from './themePalettes';

const ARC_SEGMENTS = 96;

interface PrebuiltArc {
  points: THREE.Vector3[];
  geometry: THREE.BufferGeometry;
  line: THREE.Line;
  material: THREE.LineBasicMaterial;
}

export class GlobeSceneController {
  public readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private globeMesh: THREE.Mesh;
  private globeMaterial: THREE.MeshPhongMaterial;
  private bordersLine: THREE.LineSegments;
  private bordersMat: THREE.LineBasicMaterial;
  private graticuleLine: THREE.LineSegments;
  private graticuleMat: THREE.LineBasicMaterial;
  private atmosphereMesh: THREE.Mesh;
  private atmosphereMat: THREE.ShaderMaterial;
  private starPoints: THREE.Points;

  private highlightFillMesh: THREE.Mesh;
  private highlightFillMat: THREE.MeshBasicMaterial;
  private highlightOutlineLine: THREE.LineSegments;
  private highlightOutlineMat: THREE.LineBasicMaterial;
  private currentHighlightKey = '';

  private arcsGroup = new THREE.Group();
  private pinsGroup = new THREE.Group();
  private arcs: PrebuiltArc[] = [];
  private pinMeshes: { core: THREE.Mesh; ring: THREE.Mesh; stopIndex: number }[] = [];

  private travelerGroup = new THREE.Group();
  private travelerCore: THREE.Mesh;
  private travelerHalo: THREE.Mesh;
  private arrivalRipple: THREE.Mesh;
  private arrivalRippleMat: THREE.MeshBasicMaterial;

  private keyLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private ambientLight: THREE.AmbientLight;

  private earthTextureCache = new Map<ColorTheme, THREE.CanvasTexture>();
  private palette: ThemePalette;

  constructor(canvas: HTMLCanvasElement, initialTheme: ColorTheme = 'cyan') {
    this.canvas = canvas;
    this.palette = THEME_PALETTES[initialTheme];

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(this.palette.spaceBg);

    this.camera = new THREE.PerspectiveCamera(GLOBE_FOV_DEG, PORTRAIT_ASPECT, 0.01, 40);

    // Subtle cinematic studio lighting
    this.ambientLight = new THREE.AmbientLight('#9fb4cf', 0.88);
    this.scene.add(this.ambientLight);

    this.keyLight = new THREE.DirectionalLight('#ffffff', 1.35);
    this.keyLight.position.set(4, 3, 5);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(this.palette.atmosphereRim, 0.72);
    this.rimLight.position.set(-5, -2, -4);
    this.scene.add(this.rimLight);

    // Starfield backdrop
    this.starPoints = this.createStarfield();
    this.scene.add(this.starPoints);

    // Globe sphere
    const sphereGeom = new THREE.SphereGeometry(1, 96, 64);
    this.globeMaterial = new THREE.MeshPhongMaterial({
      map: this.getOrCreateEarthTexture(initialTheme),
      specular: new THREE.Color(this.palette.oceanShallow),
      shininess: 14
    });
    this.globeMesh = new THREE.Mesh(sphereGeom, this.globeMaterial);
    this.scene.add(this.globeMesh);

    // Graticule
    this.graticuleMat = new THREE.LineBasicMaterial({
      color: this.palette.graticule,
      transparent: true,
      opacity: 0.24
    });
    this.graticuleLine = new THREE.LineSegments(buildGraticuleGeometry(1.0005), this.graticuleMat);
    this.scene.add(this.graticuleLine);

    // Crisp 3D vector coastlines & borders
    this.bordersMat = new THREE.LineBasicMaterial({
      color: this.palette.coastline,
      transparent: true,
      opacity: 0.78
    });
    this.bordersLine = new THREE.LineSegments(buildCountryBordersGeometry(1.0012), this.bordersMat);
    this.scene.add(this.bordersLine);

    // Atmospheric Fresnel rim glow shader
    this.atmosphereMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(this.palette.atmosphereRim) }
      },
      vertexShader: `
        varying vec3 vNormalWorld;
        varying vec3 vViewDir;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vNormalWorld = normalize(mat3(modelMatrix) * normal);
          vViewDir = normalize(cameraPosition - worldPos.xyz);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying vec3 vNormalWorld;
        varying vec3 vViewDir;
        void main() {
          float rim = pow(clamp(0.68 - dot(vNormalWorld, -vViewDir), 0.0, 1.0), 3.4);
          gl_FragColor = vec4(uColor, rim * 0.58);
        }
      `
    });
    this.atmosphereMesh = new THREE.Mesh(new THREE.SphereGeometry(1.075, 64, 48), this.atmosphereMat);
    this.scene.add(this.atmosphereMesh);

    // Country highlight mesh & glowing border
    this.highlightFillMat = new THREE.MeshBasicMaterial({
      color: this.palette.countryHighlightFill,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.highlightFillMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.highlightFillMat);
    this.scene.add(this.highlightFillMesh);

    this.highlightOutlineMat = new THREE.LineBasicMaterial({
      color: this.palette.countryHighlightBorder,
      transparent: true,
      opacity: 0,
      depthWrite: false
    });
    this.highlightOutlineLine = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      this.highlightOutlineMat
    );
    this.scene.add(this.highlightOutlineLine);

    this.scene.add(this.arcsGroup);
    this.scene.add(this.pinsGroup);

    // Active traveler directional flight pointer + soft halo
    const arrowGeom = new THREE.ConeGeometry(0.011, 0.032, 12);
    arrowGeom.rotateX(Math.PI * 0.5); // Tip points along +Z so lookAt aims nose forward!
    this.travelerCore = new THREE.Mesh(
      arrowGeom,
      new THREE.MeshBasicMaterial({ color: '#ffffff' })
    );
    this.travelerHalo = new THREE.Mesh(
      new THREE.SphereGeometry(0.022, 16, 16),
      new THREE.MeshBasicMaterial({
        color: this.palette.accentPrimary,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    this.travelerGroup.add(this.travelerCore, this.travelerHalo);
    this.travelerGroup.visible = false;
    this.scene.add(this.travelerGroup);

    // Expanding surface arrival ring
    this.arrivalRippleMat = new THREE.MeshBasicMaterial({
      color: this.palette.accentPrimary,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.arrivalRipple = new THREE.Mesh(
      new THREE.RingGeometry(0.014, 0.021, 48),
      this.arrivalRippleMat
    );
    this.arrivalRipple.visible = false;
    this.scene.add(this.arrivalRipple);
  }

  private getOrCreateEarthTexture(theme: ColorTheme): THREE.CanvasTexture {
    if (this.earthTextureCache.has(theme)) {
      return this.earthTextureCache.get(theme)!;
    }
    const canvas = buildEarthTextureCanvas(THEME_PALETTES[theme]);
    const tex = new THREE.CanvasTexture(canvas);
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.earthTextureCache.set(theme, tex);
    return tex;
  }

  private createStarfield(): THREE.Points {
    const count = 1400;
    const positions = new Float32Array(count * 3);
    // Deterministic PRNG so exports are 100% reproducible
    let seed = 42197;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < count; i++) {
      const r = 12 + rand() * 14;
      const theta = Math.acos(2 * rand() - 1);
      const phi = rand() * Math.PI * 2;
      positions[i * 3] = r * Math.sin(theta) * Math.cos(phi);
      positions[i * 3 + 1] = r * Math.cos(theta);
      positions[i * 3 + 2] = r * Math.sin(theta) * Math.sin(phi);
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: '#cbd5e1',
      size: 0.048,
      transparent: true,
      opacity: 0.65,
      sizeAttenuation: true
    });
    return new THREE.Points(geom, mat);
  }

  public setTheme(theme: ColorTheme): void {
    if (this.palette.id === theme) return;
    this.palette = THEME_PALETTES[theme];
    this.scene.background = new THREE.Color(this.palette.spaceBg);
    this.globeMaterial.map = this.getOrCreateEarthTexture(theme);
    this.globeMaterial.specular = new THREE.Color(this.palette.oceanShallow);
    this.globeMaterial.needsUpdate = true;
    this.bordersMat.color.set(this.palette.coastline);
    this.graticuleMat.color.set(this.palette.graticule);
    this.atmosphereMat.uniforms.uColor.value.set(this.palette.atmosphereRim);
    this.rimLight.color.set(this.palette.atmosphereRim);
    this.highlightFillMat.color.set(this.palette.countryHighlightFill);
    this.highlightOutlineMat.color.set(this.palette.countryHighlightBorder);
    (this.travelerHalo.material as THREE.MeshBasicMaterial).color.set(this.palette.accentPrimary);
    this.arrivalRippleMat.color.set(this.palette.accentPrimary);

    for (const arc of this.arcs) {
      arc.material.color.set(this.palette.accentPrimary);
    }
    for (const p of this.pinMeshes) {
      (p.ring.material as THREE.MeshBasicMaterial).color.set(this.palette.accentPrimary);
    }
  }

  public setRoute(route: ProcessedRoute): void {
    // Dispose previous route arcs and pins
    for (const arc of this.arcs) {
      arc.geometry.dispose();
      arc.material.dispose();
      this.arcsGroup.remove(arc.line);
    }
    this.arcs = [];

    for (const p of this.pinMeshes) {
      p.core.geometry.dispose();
      (p.core.material as THREE.Material).dispose();
      p.ring.geometry.dispose();
      (p.ring.material as THREE.Material).dispose();
      this.pinsGroup.remove(p.core, p.ring);
    }
    this.pinMeshes = [];

    // Build great-circle elevated arcs
    for (let i = 0; i < route.hops.length; i++) {
      const hop = route.hops[i];
      const v0 = latLonToVec3(hop.from.lat, hop.from.lon, 1);
      const v1 = latLonToVec3(hop.to.lat, hop.to.lon, 1);
      const ang = angularDistanceRad(v0, v1);
      // Scale arc peak height smoothly with angular distance (keeps short arcs crisp & close, long arcs soaring!)
      const peakLift = clamp(0.015 + ang * 0.145, 0.016, 0.24);

      const pts: THREE.Vector3[] = [];
      const positions = new Float32Array((ARC_SEGMENTS + 1) * 3);
      for (let s = 0; s <= ARC_SEGMENTS; s++) {
        const u = s / ARC_SEGMENTS;
        const unitPt = slerpUnitVec3(v0, v1, u);
        const alt = 1.003 + Math.sin(Math.PI * u) * peakLift;
        const pt = unitPt.multiplyScalar(alt);
        pts.push(pt);
        positions[s * 3] = pt.x;
        positions[s * 3 + 1] = pt.y;
        positions[s * 3 + 2] = pt.z;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setDrawRange(0, 0);

      const material = new THREE.LineBasicMaterial({
        color: this.palette.accentPrimary,
        transparent: true,
        opacity: 0.92
      });
      const line = new THREE.Line(geometry, material);
      this.arcsGroup.add(line);
      this.arcs.push({ points: pts, geometry, line, material });
    }

    // Build surface stop markers (clean dot + halo ring tangent to surface)
    for (let i = 0; i < route.stops.length; i++) {
      const stop = route.stops[i];
      const normal = latLonToVec3(stop.lat, stop.lon, 1);
      const surfacePos = normal.clone().multiplyScalar(1.003);

      const core = new THREE.Mesh(
        new THREE.SphereGeometry(0.0052, 12, 12),
        new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95 })
      );
      core.position.copy(surfacePos);
      core.visible = false;

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.0075, 0.0115, 28),
        new THREE.MeshBasicMaterial({
          color: this.palette.accentPrimary,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide
        })
      );
      ring.position.copy(surfacePos);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      ring.visible = false;

      this.pinsGroup.add(core, ring);
      this.pinMeshes.push({ core, ring, stopIndex: i });
    }
  }

  public setSize(width: number, height: number, pixelRatio?: number): void {
    if (pixelRatio !== undefined) {
      this.renderer.setPixelRatio(pixelRatio);
    }
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  public renderFrame(
    route: ProcessedRoute,
    config: StudioConfig,
    timeSec: number
  ): CameraFrameState {
    const camState = evaluateCameraAtTime(route, config, timeSec);

    this.camera.position.copy(camState.cameraPos);
    this.camera.up.copy(camState.cameraUp);
    this.camera.lookAt(camState.lookAtTarget);

    // Keep key light softly angled relative to current viewing hemisphere so destinations are never pitch black!
    const camDir = camState.cameraPos.clone().normalize();
    const lightDir = camDir
      .clone()
      .multiplyScalar(0.78)
      .add(new THREE.Vector3(0.42, 0.45, 0.25))
      .normalize()
      .multiplyScalar(6);
    this.keyLight.position.copy(lightDir);

    // Scale pin & traveler size gracefully with altitude so pins don't swallow cities when zoomed in
    // or disappear when viewed from orbit!
    const markerScale = clamp(camState.altitude * 1.15, 0.32, 2.4);

    // Update progressive flight arcs
    const activeHopIdx = camState.activeHop ? camState.activeHop.index : -1;
    for (let i = 0; i < this.arcs.length; i++) {
      const arc = this.arcs[i];
      if (camState.phase === 'intro' || activeHopIdx === -1) {
        arc.geometry.setDrawRange(0, 0);
        arc.line.visible = false;
      } else if (i < activeHopIdx) {
        arc.geometry.setDrawRange(0, ARC_SEGMENTS + 1);
        arc.line.visible = true;
        arc.material.color.set(this.palette.trailPast);
        arc.material.opacity = 0.48;
      } else if (i === activeHopIdx) {
        const count = Math.max(2, Math.floor(camState.flightProgress * ARC_SEGMENTS) + 1);
        arc.geometry.setDrawRange(0, count);
        arc.line.visible = true;
        arc.material.color.set(this.palette.accentPrimary);
        arc.material.opacity = 0.96;
      } else {
        arc.geometry.setDrawRange(0, 0);
        arc.line.visible = false;
      }
    }

    // Update traveler directional pointer during flight
    if (camState.phase === 'flight' && camState.activeHop) {
      const arc = this.arcs[camState.activeHop.index];
      if (arc && arc.points.length > 1) {
        const fIdx = clamp(camState.flightProgress, 0, 1) * (arc.points.length - 1);
        const i0 = Math.floor(fIdx);
        const i1 = Math.min(arc.points.length - 1, i0 + 1);
        const alpha = fIdx - i0;
        const pos = arc.points[i0].clone().lerp(arc.points[i1], alpha);
        const lookIdx = Math.min(arc.points.length - 1, i0 + 2);
        const aheadPos = lookIdx > i0 ? arc.points[lookIdx] : pos.clone().add(pos.clone().sub(arc.points[Math.max(0, i0 - 1)]));

        this.travelerGroup.position.copy(pos);
        this.travelerGroup.up.copy(pos.clone().normalize());
        this.travelerGroup.lookAt(aheadPos);
        const pulse = 1 + 0.14 * Math.sin(timeSec * 10);
        this.travelerGroup.scale.setScalar(markerScale * 0.62 * pulse);
        this.travelerGroup.visible = true;
      }
    } else {
      this.travelerGroup.visible = false;
    }

    // Update stop markers visibility & scale
    const maxRevealedStop =
      camState.phase === 'intro'
        ? camState.arrivalReveal > 0.1 ? 0 : -1
        : camState.phase === 'outro'
          ? route.stops.length - 1
          : camState.activeHop
            ? camState.flightProgress > 0.92
              ? camState.activeHop.index + 1
              : camState.activeHop.index
            : 0;

    for (let i = 0; i < this.pinMeshes.length; i++) {
      const pm = this.pinMeshes[i];
      const visible = i <= maxRevealedStop;
      pm.core.visible = visible;
      pm.ring.visible = visible;
      if (visible) {
        const isCurrent = i === maxRevealedStop;
        const s = markerScale * (isCurrent ? 1.15 : 0.72);
        pm.core.scale.setScalar(s);
        pm.ring.scale.setScalar(s);
        (pm.ring.material as THREE.MeshBasicMaterial).opacity = isCurrent ? 0.95 : 0.45;
      }
    }

    // Expanding radar ripple on active arrival
    if (camState.activeStop && camState.arrivalReveal > 0.05) {
      const normal = latLonToVec3(camState.activeStop.lat, camState.activeStop.lon, 1);
      this.arrivalRipple.position.copy(normal.clone().multiplyScalar(1.0035));
      this.arrivalRipple.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      const cycle = (timeSec * 0.9) % 1;
      const rippleScale = markerScale * (1.0 + cycle * 2.4);
      this.arrivalRipple.scale.setScalar(rippleScale);
      this.arrivalRippleMat.opacity = (1 - cycle) * 0.65 * camState.arrivalReveal;
      this.arrivalRipple.visible = true;
    } else {
      this.arrivalRipple.visible = false;
    }

    // Active Country Highlight (smooth reveal when zoomed into destination)
    if (camState.activeStop && camState.arrivalReveal > 0.02) {
      const targetKey = `${camState.activeStop.countryIso2}|${camState.activeStop.country}`;
      if (targetKey !== this.currentHighlightKey) {
        this.currentHighlightKey = targetKey;
        const geoms = getCountryHighlightGeometries(
          camState.activeStop.country,
          camState.activeStop.countryIso2
        );
        if (geoms) {
          this.highlightFillMesh.geometry = geoms.fill;
          this.highlightOutlineLine.geometry = geoms.outline;
        } else {
          this.highlightFillMesh.geometry = new THREE.BufferGeometry();
          this.highlightOutlineLine.geometry = new THREE.BufferGeometry();
        }
      }
      const shimmer = 0.94 + 0.06 * Math.sin(timeSec * 3.2);
      this.highlightFillMat.opacity = 0.19 * camState.arrivalReveal * shimmer;
      this.highlightOutlineMat.opacity = 0.85 * camState.arrivalReveal * shimmer;
      this.highlightFillMesh.visible = true;
      this.highlightOutlineLine.visible = true;
    } else {
      this.highlightFillMesh.visible = false;
      this.highlightOutlineLine.visible = false;
    }

    this.renderer.render(this.scene, this.camera);
    return camState;
  }

  public projectSurfacePointToNdc(vec3: THREE.Vector3): { x: number; y: number; visible: boolean } {
    const projected = vec3.clone().project(this.camera);
    const camToPoint = vec3.clone().sub(this.camera.position);
    const inFront = camToPoint.dot(this.camera.getWorldDirection(new THREE.Vector3())) > 0;
    return {
      x: (projected.x * 0.5 + 0.5),
      y: (-projected.y * 0.5 + 0.5),
      visible: inFront && projected.z <= 1
    };
  }

  public dispose(): void {
    this.renderer.dispose();
    this.globeMesh.geometry.dispose();
    this.globeMaterial.dispose();
    this.bordersLine.geometry.dispose();
    this.bordersMat.dispose();
    this.graticuleLine.geometry.dispose();
    this.graticuleMat.dispose();
    this.atmosphereMesh.geometry.dispose();
    this.atmosphereMat.dispose();
    this.starPoints.geometry.dispose();
    (this.starPoints.material as THREE.Material).dispose();
    for (const tex of this.earthTextureCache.values()) {
      tex.dispose();
    }
    this.earthTextureCache.clear();
  }
}
