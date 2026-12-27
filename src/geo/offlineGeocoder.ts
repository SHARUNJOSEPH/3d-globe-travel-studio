import { feature } from 'topojson-client';
import type { Feature, FeatureCollection, Geometry, MultiPolygon, Polygon, Position } from 'geojson';
import worldAtlas from 'world-atlas/countries-50m.json';
import countriesMetaRaw from '../data/countriesMeta.json';
import citiesCompactRaw from '../data/citiesCompact.json';
import { haversineKm, normalizeLon } from './spherical';

interface CountryMetaEntry {
  name: string;
  iso2: string;
  id: string;
}

interface CountriesMetaFile {
  byCountryName: Record<string, CountryMetaEntry>;
  byIso2Name: Record<string, string>;
}

type CompactCity = [string, string, number, number, number]; // [name, iso2, lat, lon, popK]

const countriesMeta = countriesMetaRaw as CountriesMetaFile;
const compactCities = citiesCompactRaw as CompactCity[];

export interface IndexedCountry {
  key: string;
  name: string;
  displayName: string;
  iso2: string;
  numericId: string;
  bbox: [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]
  polygons: Position[][][]; // array of polygon rings (outer + holes)
  areaScore: number;
}

export interface GeoMatch {
  city: string;
  country: string;
  countryIso2: string;
  countryNumericId: string;
  displayName: string;
  labelShort: string;
}

let cachedCountries: IndexedCountry[] | null = null;
let cachedCountryGeoJson: FeatureCollection<Geometry> | null = null;

function computeRingBBox(ring: Position[]): [number, number, number, number] {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const pt of ring) {
    if (pt[0] < minLon) minLon = pt[0];
    if (pt[0] > maxLon) maxLon = pt[0];
    if (pt[1] < minLat) minLat = pt[1];
    if (pt[1] > maxLat) maxLat = pt[1];
  }
  return [minLon, minLat, maxLon, maxLat];
}

function pointInRing(lon: number, lat: number, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(lon: number, lat: number, rings: Position[][]): boolean {
  if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let h = 1; h < rings.length; h++) {
    if (pointInRing(lon, lat, rings[h])) return false;
  }
  return true;
}

const SHORT_COUNTRY_NAMES: Record<string, string> = {
  'United States of America': 'United States',
  'United Arab Emirates': 'UAE',
  'United Kingdom': 'United Kingdom',
  'Dem. Rep. Congo': 'DR Congo',
  'Bosnia and Herz.': 'Bosnia & Herzegovina',
  'Central African Rep.': 'Central African Republic',
  'Dominican Rep.': 'Dominican Republic',
  'Czechia': 'Czechia',
  'South Korea': 'South Korea',
  'North Korea': 'North Korea',
  'S. Sudan': 'South Sudan',
  'Eq. Guinea': 'Equatorial Guinea'
};

export function getShortCountryName(rawName: string): string {
  return SHORT_COUNTRY_NAMES[rawName] || rawName;
}

export function getCountryGeoJson(): FeatureCollection<Geometry> {
  if (cachedCountryGeoJson) return cachedCountryGeoJson;
  const topology = worldAtlas as unknown as Parameters<typeof feature>[0];
  const obj = (worldAtlas as unknown as { objects: { countries: Parameters<typeof feature>[1] } }).objects.countries;
  cachedCountryGeoJson = feature(topology, obj) as unknown as FeatureCollection<Geometry>;
  return cachedCountryGeoJson;
}

export function getIndexedCountries(): IndexedCountry[] {
  if (cachedCountries) return cachedCountries;
  const fc = getCountryGeoJson();
  const list: IndexedCountry[] = [];

  for (const feat of fc.features as Feature<Polygon | MultiPolygon>[]) {
    if (!feat.geometry) continue;
    const rawName = String((feat.properties as { name?: string } | null)?.name || 'Unknown');
    const meta = countriesMeta.byCountryName[rawName];
    const iso2 = meta?.iso2 || '';
    const numericId = meta?.id || (feat.id ? String(feat.id) : rawName);
    const displayName = getShortCountryName(rawName);

    const polygons: Position[][][] =
      feat.geometry.type === 'Polygon'
        ? [feat.geometry.coordinates]
        : feat.geometry.coordinates;

    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const poly of polygons) {
      if (!poly.length) continue;
      const [b0, b1, b2, b3] = computeRingBBox(poly[0]);
      if (b0 < minLon) minLon = b0;
      if (b1 < minLat) minLat = b1;
      if (b2 > maxLon) maxLon = b2;
      if (b3 > maxLat) maxLat = b3;
    }

    // Prefer non-territory sovereign regions first when overlapping tiny territories
    const span = Math.max(0.01, (maxLon - minLon) * (maxLat - minLat));
    list.push({
      key: rawName,
      name: rawName,
      displayName,
      iso2,
      numericId,
      bbox: [minLon, minLat, maxLon, maxLat],
      polygons,
      areaScore: span
    });
  }

  cachedCountries = list;
  return list;
}

export function findCountryAt(lat: number, lon: number): IndexedCountry | null {
  const nLon = normalizeLon(lon);
  const countries = getIndexedCountries();
  for (const c of countries) {
    const [minLon, minLat, maxLon, maxLat] = c.bbox;
    if (lat < minLat || lat > maxLat) continue;
    // Check lon directly and +/- 360 for antimeridian polygons (e.g. Fiji, Russia)
    const testLons = [nLon, nLon - 360, nLon + 360];
    for (const tl of testLons) {
      if (tl < minLon || tl > maxLon) continue;
      for (const poly of c.polygons) {
        if (pointInPolygonRings(tl, lat, poly)) {
          return c;
        }
      }
    }
  }
  return null;
}

export function findNearestCity(
  lat: number,
  lon: number,
  preferredIso2?: string
): { name: string; iso2: string; distKm: number } | null {
  let bestSame: { name: string; iso2: string; score: number; distKm: number } | null = null;
  let bestAny: { name: string; iso2: string; score: number; distKm: number } | null = null;

  for (let i = 0; i < compactCities.length; i++) {
    const [name, iso2, cLat, cLon, popK] = compactCities[i];
    // Fast degree bounding box pre-filter (~2.5 deg ~ 275km)
    if (Math.abs(cLat - lat) > 3.2) continue;
    let dLon = Math.abs(cLon - lon);
    if (dLon > 180) dLon = 360 - dLon;
    if (dLon > 4.5) continue;

    const distKm = haversineKm(lat, lon, cLat, cLon);
    if (distKm > 320) continue;

    // Slight preference for larger cities within close proximity (~25km radius)
    // so visiting an airport/suburb inside a metro displays the metro name cleanly
    const popBoost = 1 + 0.16 * Math.log10(Math.max(1, popK));
    const score = distKm / popBoost;

    if (!bestAny || score < bestAny.score) {
      bestAny = { name, iso2, score, distKm };
    }
    if (preferredIso2 && iso2 === preferredIso2) {
      if (!bestSame || score < bestSame.score) {
        bestSame = { name, iso2, score, distKm };
      }
    }
  }

  if (bestSame && bestSame.distKm <= 160) {
    return { name: bestSame.name, iso2: bestSame.iso2, distKm: bestSame.distKm };
  }
  if (bestAny && bestAny.distKm <= 120) {
    return { name: bestAny.name, iso2: bestAny.iso2, distKm: bestAny.distKm };
  }
  return bestSame ? { name: bestSame.name, iso2: bestSame.iso2, distKm: bestSame.distKm } : null;
}

export function resolveLocationOffline(
  lat: number,
  lon: number,
  placeHint?: string,
  countryHint?: string,
  iso2Hint?: string
): GeoMatch {
  const polygonCountry = findCountryAt(lat, lon);
  let iso2 = (polygonCountry?.iso2 || iso2Hint || '').toUpperCase();
  let country = polygonCountry?.displayName || countryHint || '';
  const numericId = polygonCountry?.numericId || '';

  const nearestCity = findNearestCity(lat, lon, iso2 || undefined);

  if (!country && nearestCity?.iso2) {
    iso2 = nearestCity.iso2;
    const rawName = countriesMeta.byIso2Name[iso2] || iso2;
    country = getShortCountryName(rawName);
  }
  if (!country) {
    country = 'International Waters';
  }

  const cleanedHint = placeHint?.trim();
  const city = cleanedHint || nearestCity?.name || '';

  let displayName = country;
  let labelShort = country;
  if (city && city.toLowerCase() !== country.toLowerCase()) {
    displayName = `${city}, ${country}`;
    labelShort = `${city}, ${country}`;
  }

  return {
    city,
    country,
    countryIso2: iso2,
    countryNumericId: numericId,
    displayName,
    labelShort
  };
}
