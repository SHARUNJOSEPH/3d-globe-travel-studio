import * as THREE from 'three';
import type { HopSegment, ProcessedRoute, StudioConfig, TravelStop } from '../types';
import {
  angularDistanceRad,
  clamp,
  getLocalSurfaceFrame,
  latLonToVec3,
  slerpUnitVec3
} from '../geo/spherical';

export const GLOBE_FOV_DEG = 44;
export const PORTRAIT_ASPECT = 9 / 16;

// Horizontal half-FOV tangent for 9:16 portrait frustum
const TAN_HALF_VFOV = Math.tan((GLOBE_FOV_DEG * Math.PI) / 360);
const TAN_HALF_HFOV = PORTRAIT_ASPECT * TAN_HALF_VFOV;

/** Whole-globe establishing altitude (diameter ~80% of 9:16 width) */
export const WORLD_ESTABLISHING_ALTITUDE = 4.4;

/** Maximum zoom-out ceiling during long intercontinental arcs */
export const MAX_ORBITAL_ALTITUDE = 4.55;

export interface CameraFrameState {
  cameraPos: THREE.Vector3;
  lookAtTarget: THREE.Vector3;
  cameraUp: THREE.Vector3;
  surfacePoint: THREE.Vector3;
  altitude: number;
  pitchRad: number;
  phase: 'intro' | 'flight' | 'dwell' | 'outro' | 'idle';
  activeHop: HopSegment | null;
  activeStop: TravelStop | null;
  previousStop: TravelStop | null;
  /** 0..1 progress along the active hop's flight arc */
  flightProgress: number;
  /** 0..1 reveal strength for arrival badge and country highlight */
  arrivalReveal: number;
  /** Number of completed hops before current hop */
  completedHopCount: number;
}

/**
 * Maps user "Arrival / Focus Zoom" slider (e.g. 0.85x..3.0x, default 1.35x)
 * to camera altitude above the unit sphere (R = 1 = 6371 km).
 *
 * At default 1.35x:
 *   altitude ≈ 0.24 R (~1,530 km), horizontal visible ground span ≈ 695 km
 *   so destination cities, coastlines, and neighboring countries fill the 9:16 frame tightly.
 */
export function arrivalZoomToAltitude(arrivalZoom: number): number {
  const z = clamp(arrivalZoom, 0.75, 3.5);
  return clamp(0.34 / Math.pow(z, 1.18), 0.085, 0.65);
}

function easeInOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function easeOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return 1 - Math.pow(1 - u, 3);
}

function easeInOutQuint(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 16 * u * u * u * u * u : 1 - Math.pow(-2 * u + 2, 5) / 2;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates Van Wijk & Nuij's ("Smooth and efficient zooming and panning", InfoVis 2003)
 * optimal coupled zoom-pan curve adapted to great-circle arc distances on a 3D unit sphere.
 *
 * Returns:
 *   panFraction: [0..1] fraction along the great-circle slerp from p0 to p1
 *   altitude:    camera height h above the unit sphere surface
 */
export function evaluateVanWijkSphere(
  h0: number,
  h1: number,
  angularDistanceRadVal: number,
  tNormalized: number,
  rho = 1.58
): { panFraction: number; altitude: number; peakAltitude: number } {
  const u = clamp(tNormalized, 0, 1);
  // Visible surface width in radians at camera altitude h in 9:16 portrait frustum
  const toSpan = (h: number) => Math.max(0.02, 2 * h * TAN_HALF_HFOV);
  const toAlt = (w: number) => w / (2 * TAN_HALF_HFOV);

  const w0 = toSpan(h0);
  const w1 = toSpan(h1);
  const d1 = Math.max(0, angularDistanceRadVal);

  // Degenerate zero-distance case: pure exponential altitude transition
  if (d1 < 1e-4) {
    const e = easeInOutCubic(u);
    const alt = h0 * Math.pow(h1 / Math.max(1e-4, h0), e);
    return { panFraction: e, altitude: alt, peakAltitude: Math.max(h0, h1) };
  }

  const rho2 = rho * rho;
  const rho4 = rho2 * rho2;

  const b0 = (w1 * w1 - w0 * w0 + rho4 * d1 * d1) / (2 * w0 * rho2 * d1);
  const b1 = (w1 * w1 - w0 * w0 - rho4 * d1 * d1) / (2 * w1 * rho2 * d1);

  const r0 = Math.log(Math.max(1e-12, Math.sqrt(b0 * b0 + 1) - b0));
  const r1 = Math.log(Math.max(1e-12, Math.sqrt(b1 * b1 + 1) - b1));
  const S = (r1 - r0) / rho;

  // Apply gentle slow-in/slow-out S-curve over Van Wijk path parameter so takeoff and landing
  // glide effortlessly while preserving Van Wijk's zoom-out-before-pan shape.
  const s = easeInOutCubic(u);
  const rAtS = r0 + rho * S * s;
  const wAtS = (w0 * Math.cosh(r0)) / Math.cosh(rAtS);
  const uDist = (w0 / rho2) * (Math.cosh(r0) * Math.tanh(rAtS) - Math.sinh(r0));

  // Peak w occurs where cosh(r) = 1 (r = 0) if r0 < 0 < r1
  const wPeakNatural = r0 < 0 && r1 > 0 ? w0 * Math.cosh(r0) : Math.max(w0, w1);
  const rawAlt = toAlt(wAtS);
  const rawPeakAlt = toAlt(wPeakNatural);

  // Guarantee a noticeable scenic lift even on short regional hops (~100-450 km)
  // so both origin & destination regional context open cleanly mid-hop.
  const minHopLiftFactor = 1 + 1.15 * clamp(d1 / 0.14, 0.35, 1.0);
  const desiredMinPeak = Math.max(h0, h1) * minHopLiftFactor;
  let altitude = rawAlt;
  if (rawPeakAlt < desiredMinPeak) {
    const liftPulse = Math.sin(Math.PI * s);
    altitude += (desiredMinPeak - rawPeakAlt) * liftPulse * liftPulse;
  }

  altitude = clamp(altitude, 0.06, MAX_ORBITAL_ALTITUDE);

  // Stage rotation slightly ahead of final zoom settle (Heer & Robertson principle)
  const rawPan = clamp(uDist / d1, 0, 1);
  const stagedPan = clamp(Math.pow(rawPan, 0.88), 0, 1);

  return {
    panFraction: stagedPan,
    altitude,
    peakAltitude: clamp(Math.max(rawPeakAlt, desiredMinPeak), 0.06, MAX_ORBITAL_ALTITUDE)
  };
}

/**
 * Computes camera position, lookAt target, and local North up-vector
 * for a surface target point `p` at altitude `h` with altitude-adaptive horizon tilt.
 *
 * By construction, `lookAtTarget` is centered directly on `p` (unit sphere R = 1),
 * guaranteeing exact placement of every destination at the center of the 9:16 frame.
 */
function buildCameraPose(
  surfaceUnit: THREE.Vector3,
  altitude: number,
  dwellDriftRad = 0,
  pitchBoost = 1
): {
  cameraPos: THREE.Vector3;
  lookAtTarget: THREE.Vector3;
  cameraUp: THREE.Vector3;
  pitchRad: number;
} {
  const { normal, east, north } = getLocalSurfaceFrame(surfaceUnit);

  // High orbital views look straight down at Earth's center (symmetric sphere);
  // low arrival views pitch gently (~17 deg) for 3D perspective depth over coastlines & flight arcs.
  const lowAltWeight = 1 - smoothstep(0.18, 1.35, altitude);
  const pitchRad = lowAltWeight * 0.30 * pitchBoost; // up to ~17.2 deg

  // Subtle calm lateral micro-orbit during arrival dwell (2-3 deg max)
  const driftedNormal = normal
    .clone()
    .addScaledVector(east, Math.sin(dwellDriftRad) * 0.014)
    .normalize();

  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);

  // Place camera slightly South (-north) + outward along normal, aiming directly at surface point (r=1)
  const cameraOffset = driftedNormal
    .clone()
    .multiplyScalar(altitude * cosP)
    .addScaledVector(north, -altitude * sinP);

  const lookAtTarget = normal.clone(); // Exact R = 1 surface coordinate
  const cameraPos = lookAtTarget.clone().add(cameraOffset);

  // Project North perpendicular to view direction for clean non-rolling orientation
  const viewDir = lookAtTarget.clone().sub(cameraPos).normalize();
  const cameraUp = north
    .clone()
    .addScaledVector(viewDir, -north.dot(viewDir))
    .normalize();

  return { cameraPos, lookAtTarget, cameraUp, pitchRad };
}

export function evaluateCameraAtTime(
  route: ProcessedRoute,
  config: StudioConfig,
  timeSec: number
): CameraFrameState {
  const hArrive = arrivalZoomToAltitude(config.arrivalZoom);
  const t = clamp(timeSec, 0, config.durationSec);

  // Idle / empty route fallback
  if (route.stops.length === 0) {
    const p = latLonToVec3(25.2, 55.27, 1);
    const pose = buildCameraPose(p, WORLD_ESTABLISHING_ALTITUDE, t * 0.08, 0);
    return {
      ...pose,
      surfacePoint: p,
      altitude: WORLD_ESTABLISHING_ALTITUDE,
      phase: 'idle',
      activeHop: null,
      activeStop: null,
      previousStop: null,
      flightProgress: 0,
      arrivalReveal: 0,
      completedHopCount: 0
    };
  }

  // Single-stop route: establish globe -> dive into the single stop -> hold
  if (route.stops.length === 1 || route.hops.length === 0) {
    const stop0 = route.stops[0];
    const p1 = latLonToVec3(stop0.lat, stop0.lon, 1);
    const p0 = latLonToVec3(stop0.lat * 0.4, stop0.lon - 38, 1);
    const diveDur = Math.min(4.2, config.durationSec * 0.4);
    const diveT = clamp(t / diveDur, 0, 1);
    const { panFraction, altitude } = evaluateVanWijkSphere(
      WORLD_ESTABLISHING_ALTITUDE,
      hArrive,
      angularDistanceRad(p0, p1),
      diveT,
      1.38
    );
    const p = slerpUnitVec3(p0, p1, panFraction);
    const isDwell = diveT >= 0.999;
    const dwellTime = Math.max(0, t - diveDur);
    const pose = buildCameraPose(p, altitude, isDwell ? dwellTime * 0.25 : 0);
    return {
      ...pose,
      surfacePoint: p,
      altitude,
      phase: isDwell ? 'dwell' : 'intro',
      activeHop: null,
      activeStop: stop0,
      previousStop: null,
      flightProgress: 1,
      arrivalReveal: smoothstep(0.84, 0.98, diveT),
      completedHopCount: 0
    };
  }

  const firstHop = route.hops[0];
  const lastHop = route.hops[route.hops.length - 1];
  const introEnd = firstHop.startTimeSec;
  const outroStart = lastHop.endTimeSec;

  // 1. INTRO: Establishing spinning globe view -> Van Wijk dive straight into Stop 0
  if (t < introEnd) {
    const stop0 = route.stops[0];
    const pTarget = latLonToVec3(stop0.lat, stop0.lon, 1);
    // Start rotated ~42 deg West and tilted slightly toward equator for a dramatic establishing spin
    const pStart = latLonToVec3(stop0.lat * 0.35, stop0.lon - 44, 1);
    const u = clamp(t / Math.max(0.01, introEnd), 0, 1);

    // First 20% holds whole-globe spin, remaining 80% executes Van Wijk dive to Stop 0
    if (u < 0.22) {
      const spinU = u / 0.22;
      const p = slerpUnitVec3(pStart, pTarget, spinU * 0.12);
      const pose = buildCameraPose(p, WORLD_ESTABLISHING_ALTITUDE, 0, 0);
      return {
        ...pose,
        surfacePoint: p,
        altitude: WORLD_ESTABLISHING_ALTITUDE,
        phase: 'intro',
        activeHop: null,
        activeStop: stop0,
        previousStop: null,
        flightProgress: 0,
        arrivalReveal: 0,
        completedHopCount: 0
      };
    }

    const diveU = (u - 0.22) / 0.78;
    const pMid = slerpUnitVec3(pStart, pTarget, 0.12);
    const distRad = angularDistanceRad(pMid, pTarget);
    const { panFraction, altitude } = evaluateVanWijkSphere(
      WORLD_ESTABLISHING_ALTITUDE,
      hArrive,
      distRad,
      diveU,
      1.35
    );
    const p = slerpUnitVec3(pMid, pTarget, panFraction);
    const pose = buildCameraPose(p, altitude, 0);
    return {
      ...pose,
      surfacePoint: p,
      altitude,
      phase: 'intro',
      activeHop: null,
      activeStop: stop0,
      previousStop: null,
      flightProgress: 0,
      arrivalReveal: smoothstep(0.78, 0.98, diveU),
      completedHopCount: 0
    };
  }

  // 2. OUTRO: Gentle aerial pull-back over the final destination showing completed journey
  if (t >= outroStart) {
    const finalStop = lastHop.to;
    const p = latLonToVec3(finalStop.lat, finalStop.lon, 1);
    const outroDur = Math.max(0.1, config.durationSec - outroStart);
    const u = clamp((t - outroStart) / outroDur, 0, 1);
    const eased = easeOutCubic(u);
    const outroAlt = hArrive * (1 + 0.55 * eased);
    const pose = buildCameraPose(p, outroAlt, u * 0.65);
    return {
      ...pose,
      surfacePoint: p,
      altitude: outroAlt,
      phase: 'outro',
      activeHop: lastHop,
      activeStop: finalStop,
      previousStop: lastHop.from,
      flightProgress: 1,
      arrivalReveal: 1,
      completedHopCount: route.hops.length
    };
  }

  // 3. ACTIVE HOP SEGMENT (Flight + Arrival Dwell)
  let hop = route.hops[route.hops.length - 1];
  for (let i = 0; i < route.hops.length; i++) {
    if (t >= route.hops[i].startTimeSec && t < route.hops[i].endTimeSec) {
      hop = route.hops[i];
      break;
    }
  }

  const segLocal = clamp((t - hop.startTimeSec) / Math.max(0.01, hop.durationSec), 0, 1);
  const p0 = latLonToVec3(hop.from.lat, hop.from.lon, 1);
  const p1 = latLonToVec3(hop.to.lat, hop.to.lon, 1);

  if (segLocal < hop.flightFraction) {
    const uFlight = clamp(segLocal / hop.flightFraction, 0, 1);
    const { panFraction, altitude } = evaluateVanWijkSphere(
      hArrive,
      hArrive,
      hop.angularDistanceRad,
      uFlight,
      1.48
    );

    const surfacePoint = slerpUnitVec3(p0, p1, panFraction);
    const pose = buildCameraPose(surfacePoint, altitude, 0);

    // Traveler arc marker uses smooth quintic curve synced with pan
    const arcProgress = easeInOutQuint(uFlight);

    // Fade previous stop out quickly on takeoff (0..0.15), reveal destination near touchdown (0.85..1.0)
    let arrivalReveal = 0;
    let badgeStop = hop.to;
    if (uFlight < 0.16) {
      badgeStop = hop.from;
      arrivalReveal = 1 - smoothstep(0.0, 0.16, uFlight);
    } else if (uFlight > 0.84) {
      badgeStop = hop.to;
      arrivalReveal = smoothstep(0.84, 0.99, uFlight);
    }

    return {
      ...pose,
      surfacePoint,
      altitude,
      phase: 'flight',
      activeHop: hop,
      activeStop: badgeStop,
      previousStop: hop.from,
      flightProgress: arcProgress,
      arrivalReveal,
      completedHopCount: hop.index
    };
  }

  // DWELL PHASE: Settled squarely over hop.to at crisp Arrival / Focus Zoom
  const uDwell = clamp((segLocal - hop.flightFraction) / Math.max(0.01, 1 - hop.flightFraction), 0, 1);
  const settleZoom = hArrive * (1 - 0.045 * easeOutCubic(uDwell));
  const pose = buildCameraPose(p1, settleZoom, uDwell * 0.45);

  return {
    ...pose,
    surfacePoint: p1,
    altitude: settleZoom,
    phase: 'dwell',
    activeHop: hop,
    activeStop: hop.to,
    previousStop: hop.from,
    flightProgress: 1,
    arrivalReveal: 1,
    completedHopCount: hop.index + 1
  };
}
