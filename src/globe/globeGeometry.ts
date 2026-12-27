import * as THREE from 'three';
import earcut from 'earcut';
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson';
import { getCountryGeoJson, getIndexedCountries } from '../geo/offlineGeocoder';
import { latLonToVec3 } from '../geo/spherical';
import type { ThemePalette } from './themePalettes';

/**
 * Unwraps a polygon ring's longitudes continuously so triangles crossing +-180 deg
 * don't stretch across the entire map before triangulation.
 */
function unwrapRingLon(ring: Position[]): Position[] {
  if (ring.length === 0) return [];
  const out: Position[] = [[ring[0][0], ring[0][1]]];
  for (let i = 1; i < ring.length; i++) {
    let lon = ring[i][0];
    const prevLon = out[i - 1][0];
    while (lon - prevLon > 180) lon -= 360;
    while (lon - prevLon < -180) lon += 360;
    out.push([lon, ring[i][1]]);
  }
  return out;
}

/**
 * Generates a high-resolution 4096x2048 equirectangular Earth texture directly from
 * Natural Earth 1:50m TopoJSON vectors (100% offline, GPU-safe MAX_TEXTURE_SIZE).
 */
export function buildEarthTextureCanvas(palette: ThemePalette): HTMLCanvasElement {
  const width = 4096;
  const height = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // 1. Ocean depth gradient (polar cooler/darker to tropical subtle sheen)
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0, palette.oceanDeep);
  oceanGrad.addColorStop(0.25, palette.oceanShallow);
  oceanGrad.addColorStop(0.5, palette.oceanShallow);
  oceanGrad.addColorStop(0.75, palette.oceanShallow);
  oceanGrad.addColorStop(1, palette.oceanDeep);
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle latitudinal ocean micro-texture
  ctx.strokeStyle = palette.graticule;
  ctx.globalAlpha = 0.16;
  ctx.lineWidth = 1;
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = ((90 - lat) / 180) * height;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = ((lon + 180) / 360) * width;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const toX = (lon: number) => ((lon + 180) / 360) * width;
  const toY = (lat: number) => ((90 - lat) / 180) * height;

  const geo = getCountryGeoJson();

  const drawPolygonRings = (rings: Position[][]) => {
    ctx.beginPath();
    for (const rawRing of rings) {
      const ring = unwrapRingLon(rawRing);
      if (ring.length < 3) continue;
      ctx.moveTo(toX(ring[0][0]), toY(ring[0][1]));
      for (let i = 1; i < ring.length; i++) {
        ctx.lineTo(toX(ring[i][0]), toY(ring[i][1]));
      }
      ctx.closePath();
    }
  };

  // Pass 1: Soft continental shelf halo around coastlines
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = palette.coastline;
  ctx.globalAlpha = 0.18;
  ctx.lineWidth = 12;
  for (const feat of geo.features as Feature<Polygon | MultiPolygon>[]) {
    if (!feat.geometry) continue;
    const polys =
      feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    for (const rings of polys) {
      drawPolygonRings(rings);
      ctx.stroke();
    }
  }
  ctx.restore();

  // Pass 2: Land fill with subtle north-south relief shading
  const landGrad = ctx.createLinearGradient(0, 0, 0, height);
  landGrad.addColorStop(0, palette.landBase);
  landGrad.addColorStop(0.5, palette.landLit);
  landGrad.addColorStop(1, palette.landBase);

  ctx.fillStyle = landGrad;
  ctx.strokeStyle = palette.borderLine;
  ctx.lineWidth = 1.25;
  ctx.lineJoin = 'round';

  for (const feat of geo.features as Feature<Polygon | MultiPolygon>[]) {
    if (!feat.geometry) continue;
    const polys =
      feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    for (const rings of polys) {
      drawPolygonRings(rings);
      ctx.fill('evenodd');
      ctx.stroke();
    }
  }

  return canvas;
}

/**
 * Builds crisp 3D vector border & coastline segments from Natural Earth 1:50m TopoJSON
 * elevated slightly above sphere radius so zoomed-in coastlines stay razor sharp.
 */
export function buildCountryBordersGeometry(radius = 1.0012): THREE.BufferGeometry {
  const geo = getCountryGeoJson();
  const positions: number[] = [];

  const appendRing = (ring: Position[]) => {
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      const va = latLonToVec3(a[1], a[0], radius);
      const vb = latLonToVec3(b[1], b[0], radius);
      positions.push(va.x, va.y, va.z, vb.x, vb.y, vb.z);
    }
  };

  for (const feat of geo.features as Feature<Polygon | MultiPolygon>[]) {
    if (!feat.geometry) continue;
    const polys =
      feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    for (const rings of polys) {
      for (const ring of rings) {
        appendRing(ring);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geom;
}

/**
 * Builds a subtle 15-degree 3D spherical graticule wireframe.
 */
export function buildGraticuleGeometry(radius = 1.0005): THREE.BufferGeometry {
  const positions: number[] = [];
  const stepDeg = 5;

  for (let lat = -75; lat <= 75; lat += 15) {
    for (let lon = -180; lon < 180; lon += stepDeg) {
      const a = latLonToVec3(lat, lon, radius);
      const b = latLonToVec3(lat, lon + stepDeg, radius);
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }

  for (let lon = -180; lon < 180; lon += 15) {
    for (let lat = -85; lat < 85; lat += stepDeg) {
      const a = latLonToVec3(lat, lon, radius);
      const b = latLonToVec3(lat + stepDeg, lon, radius);
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geom;
}

/**
 * Recursively subdivides a spherical (lon, lat) triangle so large countries
 * conform tightly to Earth's curvature without clipping beneath the globe sphere.
 */
function subdivideSphericalTriangle(
  lon0: number,
  lat0: number,
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
  depth: number,
  radius: number,
  outPositions: number[]
): void {
  const d01 = Math.hypot(lon1 - lon0, lat1 - lat0);
  const d12 = Math.hypot(lon2 - lon1, lat2 - lat1);
  const d20 = Math.hypot(lon0 - lon2, lat0 - lat2);
  const maxEdge = Math.max(d01, d12, d20);

  if (maxEdge > 3.5 && depth < 4) {
    const m01Lon = (lon0 + lon1) * 0.5;
    const m01Lat = (lat0 + lat1) * 0.5;
    const m12Lon = (lon1 + lon2) * 0.5;
    const m12Lat = (lat1 + lat2) * 0.5;
    const m20Lon = (lon2 + lon0) * 0.5;
    const m20Lat = (lat2 + lat0) * 0.5;

    subdivideSphericalTriangle(lon0, lat0, m01Lon, m01Lat, m20Lon, m20Lat, depth + 1, radius, outPositions);
    subdivideSphericalTriangle(m01Lon, m01Lat, lon1, lat1, m12Lon, m12Lat, depth + 1, radius, outPositions);
    subdivideSphericalTriangle(m20Lon, m20Lat, m12Lon, m12Lat, lon2, lat2, depth + 1, radius, outPositions);
    subdivideSphericalTriangle(m01Lon, m01Lat, m12Lon, m12Lat, m20Lon, m20Lat, depth + 1, radius, outPositions);
    return;
  }

  const v0 = latLonToVec3(lat0, lon0, radius);
  const v1 = latLonToVec3(lat1, lon1, radius);
  const v2 = latLonToVec3(lat2, lon2, radius);
  outPositions.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
}

const countryHighlightCache = new Map<
  string,
  { fill: THREE.BufferGeometry; outline: THREE.BufferGeometry }
>();

/**
 * Returns (and caches) a spherical triangulated mesh + crisp glowing outline
 * for any country by name or ISO2 code so arrivals light up the country smoothly.
 */
export function getCountryHighlightGeometries(
  countryName: string,
  countryIso2: string
): { fill: THREE.BufferGeometry; outline: THREE.BufferGeometry } | null {
  const cacheKey = `${countryIso2}|${countryName}`;
  if (countryHighlightCache.has(cacheKey)) {
    return countryHighlightCache.get(cacheKey)!;
  }

  const countries = getIndexedCountries();
  const matches = countries.filter(
    (c) =>
      (countryIso2 && c.iso2 === countryIso2.toUpperCase()) ||
      c.displayName.toLowerCase() === countryName.toLowerCase() ||
      c.name.toLowerCase() === countryName.toLowerCase()
  );

  if (matches.length === 0) return null;

  const fillPositions: number[] = [];
  const outlinePositions: number[] = [];

  for (const country of matches) {
    for (const rings of country.polygons) {
      if (!rings.length || rings[0].length < 3) continue;
      const flatCoords: number[] = [];
      const holeIndices: number[] = [];

      for (let r = 0; r < rings.length; r++) {
        const ring = unwrapRingLon(rings[r]);
        if (r > 0) holeIndices.push(flatCoords.length / 2);
        // Skip duplicate closing vertex for earcut
        const limit =
          ring.length > 1 &&
          ring[0][0] === ring[ring.length - 1][0] &&
          ring[0][1] === ring[ring.length - 1][1]
            ? ring.length - 1
            : ring.length;

        for (let i = 0; i < limit; i++) {
          flatCoords.push(ring[i][0], ring[i][1]);
        }

        // Outline segments
        for (let i = 0; i < ring.length - 1; i++) {
          const va = latLonToVec3(ring[i][1], ring[i][0], 1.0022);
          const vb = latLonToVec3(ring[i + 1][1], ring[i + 1][0], 1.0022);
          outlinePositions.push(va.x, va.y, va.z, vb.x, vb.y, vb.z);
        }
      }

      const indices = earcut(flatCoords, holeIndices.length ? holeIndices : undefined, 2);
      for (let i = 0; i + 2 < indices.length; i += 3) {
        const i0 = indices[i] * 2;
        const i1 = indices[i + 1] * 2;
        const i2 = indices[i + 2] * 2;
        subdivideSphericalTriangle(
          flatCoords[i0],
          flatCoords[i0 + 1],
          flatCoords[i1],
          flatCoords[i1 + 1],
          flatCoords[i2],
          flatCoords[i2 + 1],
          0,
          1.0009,
          fillPositions
        );
      }
    }
  }

  const fill = new THREE.BufferGeometry();
  fill.setAttribute('position', new THREE.Float32BufferAttribute(fillPositions, 3));
  fill.computeVertexNormals();

  const outline = new THREE.BufferGeometry();
  outline.setAttribute('position', new THREE.Float32BufferAttribute(outlinePositions, 3));

  const bundle = { fill, outline };
  countryHighlightCache.set(cacheKey, bundle);
  return bundle;
}
