import { describe, expect, it } from 'vitest';
import { latLonToVec3, slerpUnitVec3, vec3ToLatLon } from '../src/geo/spherical';
import { resolveLocationOffline } from '../src/geo/offlineGeocoder';
import { parseLocationJson } from '../src/parsers/timelineParser';
import { createSampleParseResult } from '../src/parsers/sampleRoute';
import { processRoute } from '../src/parsers/routeProcessor';
import {
  arrivalZoomToAltitude,
  evaluateCameraAtTime,
  evaluateVanWijkSphere
} from '../src/camera/flyToCamera';
import type { StudioConfig } from '../src/types';

const DEFAULT_CONFIG: StudioConfig = {
  minHopDistanceKm: 100,
  datePreset: '2Y',
  customStartIso: '',
  customEndIso: '',
  colorTheme: 'cyan',
  labelMode: 'flag_name',
  arrivalZoom: 1.35,
  durationSec: 60
};

describe('Spherical coordinate math', () => {
  it('round-trips lat/lon accurately across hemispheres and antimeridian', () => {
    const cases: [number, number][] = [
      [0, 0],
      [25.2048, 55.2708],
      [35.6762, 139.6503],
      [37.7749, -122.4194],
      [-33.8688, 151.2093],
      [64.1466, -21.9426],
      [0, 179.5],
      [0, -179.5]
    ];
    for (const [lat, lon] of cases) {
      const v = latLonToVec3(lat, lon, 1);
      const back = vec3ToLatLon(v);
      expect(back.lat).toBeCloseTo(lat, 5);
      expect(back.lon).toBeCloseTo(lon, 5);
    }
  });

  it('slerps across the antimeridian via shortest Pacific arc', () => {
    const tokyo = latLonToVec3(35.68, 139.65, 1);
    const sf = latLonToVec3(37.77, -122.42, 1);
    const mid = vec3ToLatLon(slerpUnitVec3(tokyo, sf, 0.5));
    // Midpoint between 139E and 122W must lie in the Pacific (~170E/W), NOT over Europe/Africa (~8E)!
    expect(Math.abs(mid.lon)).toBeGreaterThan(150);
  });
});

describe('Offline spatial geocoder', () => {
  it('identifies countries and cities offline with zero network', () => {
    const dubai = resolveLocationOffline(25.2048, 55.2708);
    expect(dubai.countryIso2).toBe('AE');
    expect(dubai.city).toBe('Dubai');

    const tokyo = resolveLocationOffline(35.6762, 139.6503);
    expect(tokyo.countryIso2).toBe('JP');
    expect(tokyo.city).toBe('Tokyo');

    const paris = resolveLocationOffline(48.8566, 2.3522);
    expect(paris.countryIso2).toBe('FR');
    expect(paris.city).toBe('Paris');
  });
});

describe('Timeline multi-format parser & hop clustering', () => {
  it('parses Android Timeline.json semanticSegments, iOS array, Records.json, Semantic, and GeoJSON', () => {
    const android = parseLocationJson(
      JSON.stringify({
        semanticSegments: [
          {
            startTime: '2026-01-01T10:00:00Z',
            endTime: '2026-01-01T12:00:00Z',
            visit: { topCandidate: { placeLocation: { latLng: '51.5074°, -0.1278°' } } }
          },
          {
            startTime: '2026-01-02T10:00:00Z',
            endTime: '2026-01-02T12:00:00Z',
            visit: { topCandidate: { placeLocation: { latLng: '48.8566°, 2.3522°' } } }
          }
        ]
      })
    );
    expect(android.rawPoints).toHaveLength(2);

    const ios = parseLocationJson(
      JSON.stringify([
        {
          startTime: '2026-01-01T10:00:00Z',
          visit: { topCandidate: { placeLocation: 'geo:25.2048,55.2708' } }
        }
      ])
    );
    expect(ios.rawPoints[0].lat).toBeCloseTo(25.2048, 4);

    const records = parseLocationJson(
      JSON.stringify({
        locations: [
          { latitudeE7: 356762000, longitudeE7: 1396503000, timestamp: '2026-02-01T00:00:00Z' },
          { latitudeE7: 0, longitudeE7: 0, timestamp: '2026-02-01T01:00:00Z' }
        ]
      })
    );
    expect(records.rawPoints).toHaveLength(1);

    const semantic = parseLocationJson(
      JSON.stringify({
        timelineObjects: [
          {
            placeVisit: {
              location: { latitudeE7: 407128000, longitudeE7: -740060000, name: 'Manhattan' },
              duration: { startTimestamp: '2026-03-01T12:00:00Z' }
            }
          }
        ]
      })
    );
    expect(semantic.rawPoints[0].placeName).toBe('Manhattan');

    const geojson = parseLocationJson(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [12.4964, 41.9028] },
            properties: { name: 'Rome' }
          }
        ]
      })
    );
    expect(geojson.rawPoints[0].lat).toBeCloseTo(41.9028, 4);

    // BOM + rawSignals fallback (modern Android Timeline.json when semanticSegments is empty)
    const rawSignals = parseLocationJson(
      '\uFEFF' +
        JSON.stringify({
          semanticSegments: [],
          rawSignals: [
            { position: { LatLng: '25.2048°, 55.2708°', timestamp: '2026-04-01T10:00:00Z' } }
          ]
        })
    );
    expect(rawSignals.rawPoints).toHaveLength(1);
    expect(rawSignals.rawPoints[0].lon).toBeCloseTo(55.2708, 4);
  });

  it('merges local city movement under minHopDistanceKm unless entering a new country', () => {
    const mock = parseLocationJson(
      JSON.stringify({
        semanticSegments: [
          // London Heathrow -> Central London (24 km, same country GB -> merged!)
          {
            startTime: '2026-05-01T08:00:00Z',
            visit: { topCandidate: { placeLocation: { latLng: '51.4700°, -0.4543°' } } }
          },
          {
            startTime: '2026-05-01T11:00:00Z',
            visit: { topCandidate: { placeLocation: { latLng: '51.5074°, -0.1278°' } } }
          },
          // Dover, UK (~107 km -> keep) -> Calais, FR (~42 km across Channel, new country FR -> keep!)
          {
            startTime: '2026-05-02T09:00:00Z',
            visit: { topCandidate: { placeLocation: { latLng: '51.1279°, 1.3134°' } } }
          },
          {
            startTime: '2026-05-02T12:00:00Z',
            visit: { topCandidate: { placeLocation: { latLng: '50.9513°, 1.8587°' } } }
          }
        ]
      })
    );

    const route = processRoute(mock, { ...DEFAULT_CONFIG, datePreset: 'ALL', minHopDistanceKm: 100 });
    expect(route.stops).toHaveLength(3); // Heathrow, Dover, Calais (Central London merged!)
    expect(route.countryCount).toBe(2);
    expect(route.stops[2].countryIso2).toBe('FR');

    // Custom date range ending on HH:MM should still include events at HH:MM:45
    const customRoute = processRoute(mock, {
      ...DEFAULT_CONFIG,
      datePreset: 'CUSTOM',
      customStartIso: '2026-05-01T08:00',
      customEndIso: '2026-05-02T12:00',
      minHopDistanceKm: 100
    });
    expect(customRoute.stops).toHaveLength(3);
  });
});

describe('Van Wijk & Nuij spherical camera trajectory', () => {
  it('scales peak zoom-out altitude with hop distance and lands tightly on every stop', () => {
    const hArrive = arrivalZoomToAltitude(1.35);
    expect(hArrive).toBeLessThan(0.28);

    const shortFlight = evaluateVanWijkSphere(hArrive, hArrive, 0.055, 0.5);
    const longFlight = evaluateVanWijkSphere(hArrive, hArrive, 1.35, 0.5);

    // Short ~350km hop lifts modestly; long ~8600km flight pulls way out to orbital view!
    expect(shortFlight.altitude).toBeGreaterThan(hArrive * 1.25);
    expect(shortFlight.altitude).toBeLessThan(0.9);
    expect(longFlight.altitude).toBeGreaterThan(2.0);
  });

  it('centers exact destination surface point on arrival for every single hop in sample route', () => {
    const sample = createSampleParseResult();
    const route = processRoute(sample, DEFAULT_CONFIG);
    expect(route.hops.length).toBeGreaterThan(8);

    const hArrive = arrivalZoomToAltitude(DEFAULT_CONFIG.arrivalZoom);

    for (const hop of route.hops) {
      // Mid-flight should visibly zoom out above arrival altitude
      const midTime = hop.startTimeSec + hop.durationSec * (hop.flightFraction * 0.5);
      const midCam = evaluateCameraAtTime(route, DEFAULT_CONFIG, midTime);
      expect(midCam.altitude).toBeGreaterThan(hArrive * 1.15);

      // Dwell arrival should settle tightly onto exact destination coordinates
      const dwellTime = hop.startTimeSec + hop.durationSec * (hop.flightFraction + 0.15);
      const dwellCam = evaluateCameraAtTime(route, DEFAULT_CONFIG, dwellTime);
      expect(dwellCam.phase).toBe('dwell');
      expect(dwellCam.activeStop?.id).toBe(hop.to.id);
      expect(dwellCam.altitude).toBeLessThanOrEqual(hArrive + 0.005);

      const expectedTarget = latLonToVec3(hop.to.lat, hop.to.lon, 1);
      expect(dwellCam.lookAtTarget.dot(expectedTarget)).toBeGreaterThan(0.9999);
      expect(dwellCam.arrivalReveal).toBe(1);
    }
  });
});
