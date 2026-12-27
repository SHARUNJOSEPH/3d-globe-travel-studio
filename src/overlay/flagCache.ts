import flagsJson from '../data/flags.json';
import type { ProcessedRoute } from '../types';

const flagsMap = flagsJson as Record<string, string>;
const imageCache = new Map<string, HTMLImageElement>();
const loadingCache = new Map<string, Promise<HTMLImageElement | null>>();

export function loadFlagImage(iso2: string): Promise<HTMLImageElement | null> {
  const code = iso2.trim().toUpperCase();
  if (!code || !flagsMap[code]) return Promise.resolve(null);
  if (imageCache.has(code)) return Promise.resolve(imageCache.get(code)!);
  if (loadingCache.has(code)) return loadingCache.get(code)!;

  const promise = new Promise<HTMLImageElement | null>((resolve) => {
    const svg = flagsMap[code];
    const img = new Image();
    img.onload = () => {
      imageCache.set(code, img);
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });

  loadingCache.set(code, promise);
  return promise;
}

export function getCachedFlagImage(iso2: string): HTMLImageElement | null {
  const code = iso2.trim().toUpperCase();
  if (!code) return null;
  if (imageCache.has(code)) return imageCache.get(code)!;
  // Trigger lazy decode for next frame
  void loadFlagImage(code);
  return null;
}

export async function preloadRouteFlags(route: ProcessedRoute): Promise<void> {
  const uniqueCodes = [...new Set(route.stops.map((s) => s.countryIso2).filter(Boolean))];
  await Promise.all(uniqueCodes.map((code) => loadFlagImage(code)));
}
