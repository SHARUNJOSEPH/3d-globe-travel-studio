import type { GlobeSceneController } from '../globe/globeScene';
import { preloadRouteFlags } from '../overlay/flagCache';
import { renderHudOverlay } from '../overlay/hudRenderer';
import type { ProcessedRoute, StudioConfig } from '../types';

export interface ExportProgress {
  frame: number;
  totalFrames: number;
  percent: number;
}

function pickSupportedWebmMimeType(): string {
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return 'video/webm';
}

/**
 * Exports a deterministic 1080x1920 60fps .webm video by compositing the WebGL globe
 * and the 2D HUD overlay onto an offscreen 1080x1920 canvas paced cleanly at 60fps.
 */
export async function exportRouteToWebm(
  globe: GlobeSceneController,
  route: ProcessedRoute,
  config: StudioConfig,
  onProgress: (progress: ExportProgress) => void,
  signal: AbortSignal
): Promise<Blob> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder API is not supported in this browser.');
  }

  await preloadRouteFlags(route);

  const EXPORT_W = 1080;
  const EXPORT_H = 1920;
  const FPS = 60;
  const totalFrames = Math.round(config.durationSec * FPS);

  const compositeCanvas = document.createElement('canvas');
  compositeCanvas.width = EXPORT_W;
  compositeCanvas.height = EXPORT_H;
  const compCtx = compositeCanvas.getContext('2d')!;

  const hudCanvas = document.createElement('canvas');
  hudCanvas.width = EXPORT_W;
  hudCanvas.height = EXPORT_H;
  const hudCtx = hudCanvas.getContext('2d')!;

  // Switch globe renderer to exact 1080x1920 1x resolution during export
  globe.setSize(EXPORT_W, EXPORT_H, 1);

  const mimeType = pickSupportedWebmMimeType();
  const stream = compositeCanvas.captureStream(FPS);
  const videoTrack = stream.getVideoTracks()[0] as MediaStreamTrack & {
    requestFrame?: () => void;
  };

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 10_000_000
  });

  const stoppedPromise = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onerror = () => reject(new Error('Video encoding failed in MediaRecorder.'));
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
  });

  recorder.start(250);

  const frameDurationMs = 1000 / FPS;
  const exportStartWall = performance.now();

  try {
    for (let frame = 0; frame <= totalFrames; frame++) {
      if (signal.aborted) {
        throw new DOMException('Export canceled', 'AbortError');
      }

      const simTimeSec = Math.min(config.durationSec, frame / FPS);
      const camState = globe.renderFrame(route, config, simTimeSec);
      renderHudOverlay(hudCtx, EXPORT_W, EXPORT_H, globe, route, camState, {
        colorTheme: config.colorTheme,
        labelMode: config.labelMode,
        durationSec: config.durationSec,
        timeSec: simTimeSec
      });

      compCtx.drawImage(globe.canvas, 0, 0, EXPORT_W, EXPORT_H);
      compCtx.drawImage(hudCanvas, 0, 0, EXPORT_W, EXPORT_H);

      if (typeof videoTrack?.requestFrame === 'function') {
        videoTrack.requestFrame();
      }

      if (frame % 4 === 0 || frame === totalFrames) {
        onProgress({
          frame,
          totalFrames,
          percent: Math.round((frame / totalFrames) * 100)
        });
      }

      // Pace frames accurately so MediaRecorder timestamps match 60fps real-time duration
      const targetWall = exportStartWall + (frame + 1) * frameDurationMs;
      const waitMs = Math.max(0, targetWall - performance.now());
      await new Promise<void>((r) => setTimeout(r, waitMs));
    }
  } finally {
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    stream.getTracks().forEach((t) => t.stop());
  }

  return stoppedPromise;
}
