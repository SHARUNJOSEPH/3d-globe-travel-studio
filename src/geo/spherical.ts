import * as THREE from 'three';

export const EARTH_RADIUS_KM = 6371;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function toRadians(deg: number): number {
  return deg * DEG2RAD;
}

export function toDegrees(rad: number): number {
  return rad * RAD2DEG;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeLon(lon: number): number {
  let out = ((lon + 180) % 360 + 360) % 360 - 180;
  if (out === -180 && lon > 0) out = 180;
  return out;
}

/**
 * Converts (lat, lon) in degrees to 3D Cartesian coordinates matching
 * Three.js SphereGeometry equirectangular UV mapping:
 *   phi   = (lon + 180) * PI / 180
 *   theta = (90 - lat) * PI / 180
 *   x = -R * cos(phi) * sin(theta)
 *   y =  R * cos(theta)
 *   z =  R * sin(phi) * sin(theta)
 *
 * Verified properties:
 *   (lat=0, lon=0)    -> (+R,  0,  0)
 *   (lat=0, lon=+90E) -> ( 0,  0, -R)
 *   (lat=0, lon=-90W) -> ( 0,  0, +R)
 *   (lat=+90N)        -> ( 0, +R,  0)
 *   north x radialUp points strictly East (+lon).
 */
export function latLonToVec3(lat: number, lon: number, radius = 1): THREE.Vector3 {
  const phi = (lon + 180) * DEG2RAD;
  const theta = (90 - lat) * DEG2RAD;
  const sinTheta = Math.sin(theta);
  return new THREE.Vector3(
    -radius * Math.cos(phi) * sinTheta,
    radius * Math.cos(theta),
    radius * Math.sin(phi) * sinTheta
  );
}

export function vec3ToLatLon(v: THREE.Vector3): { lat: number; lon: number } {
  const n = v.clone().normalize();
  const lat = Math.asin(clamp(n.y, -1, 1)) * RAD2DEG;
  // Recover phi from x = -cos(phi)*sinTheta, z = sin(phi)*sinTheta
  // atan2(z, -x) gives phi in [-PI, PI], wrap to [0, 2*PI]
  let phi = Math.atan2(n.z, -n.x);
  if (phi < 0) phi += Math.PI * 2;
  const lon = normalizeLon(phi * RAD2DEG - 180);
  return { lat, lon };
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const rLat1 = lat1 * DEG2RAD;
  const rLat2 = lat2 * DEG2RAD;
  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export function angularDistanceRad(a: THREE.Vector3, b: THREE.Vector3): number {
  const dot = clamp(a.dot(b) / (a.length() * b.length() || 1), -1, 1);
  return Math.acos(dot);
}

/**
 * Spherical linear interpolation between two unit vectors on S^2.
 * Falls back cleanly for tiny or antipodal angles.
 */
export function slerpUnitVec3(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const u = clamp(t, 0, 1);
  const na = a.clone().normalize();
  const nb = b.clone().normalize();
  let dot = clamp(na.dot(nb), -1, 1);

  if (dot > 0.999995) {
    return na.clone().lerp(nb, u).normalize();
  }

  // If nearly antipodal (~180 deg), pick an orthogonal rotation axis (preferring north/equatorial)
  if (dot < -0.9999) {
    const ortho = Math.abs(na.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const axis = new THREE.Vector3().crossVectors(na, ortho).normalize();
    return na.clone().applyAxisAngle(axis, Math.PI * u).normalize();
  }

  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  const s0 = Math.sin((1 - u) * omega) / sinOmega;
  const s1 = Math.sin(u * omega) / sinOmega;
  return new THREE.Vector3(
    na.x * s0 + nb.x * s1,
    na.y * s0 + nb.y * s1,
    na.z * s0 + nb.z * s1
  ).normalize();
}

/**
 * Computes a local tangent-space orthonormal frame at surface unit normal `n`:
 *   n     = outward surface radial normal
 *   east  = local geographic East tangent
 *   north = local geographic North tangent
 */
export function getLocalSurfaceFrame(n: THREE.Vector3): {
  normal: THREE.Vector3;
  east: THREE.Vector3;
  north: THREE.Vector3;
} {
  const normal = n.clone().normalize();
  const worldUp = new THREE.Vector3(0, 1, 0);
  let east = new THREE.Vector3().crossVectors(worldUp, normal);
  if (east.lengthSq() < 1e-6) {
    // At exact poles, pick deterministic fallback east
    east = new THREE.Vector3(1, 0, 0);
  } else {
    east.normalize();
  }
  const north = new THREE.Vector3().crossVectors(normal, east).normalize();
  return { normal, east, north };
}
