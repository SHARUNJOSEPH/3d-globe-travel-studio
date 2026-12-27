import './styles.css';
import type { ColorTheme, DatePreset, LabelMode, ParseResult, ProcessedRoute, StudioConfig } from './types';
import { createSampleParseResult } from './parsers/sampleRoute';
import { parseLocationJson } from './parsers/timelineParser';
import { computeDateWindow, processRoute } from './parsers/routeProcessor';
import { arrivalZoomToAltitude } from './camera/flyToCamera';
import { GlobeSceneController } from './globe/globeScene';
import { preloadRouteFlags } from './overlay/flagCache';
import { renderHudOverlay } from './overlay/hudRenderer';
import { exportRouteToWebm } from './export/webmExporter';

function formatMMSS(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

function formatDateMonthYear(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

class TravelStudioApp {
  private shell = document.getElementById('app')!;
  private globeCanvas = document.getElementById('globe-canvas') as HTMLCanvasElement;
  private hudCanvas = document.getElementById('hud-canvas') as HTMLCanvasElement;
  private hudCtx = this.hudCanvas.getContext('2d')!;
  private canvasFrame = document.getElementById('canvas-frame')!;

  private dropzone = document.getElementById('dropzone')!;
  private fileInput = document.getElementById('file-input') as HTMLInputElement;
  private btnSampleJson = document.getElementById('btn-sample-json') as HTMLButtonElement;
  private statusLine = document.getElementById('status-line')!;
  private statusText = document.getElementById('status-text')!;

  private sliderMinHop = document.getElementById('slider-min-hop') as HTMLInputElement;
  private valMinHop = document.getElementById('val-min-hop')!;
  private datePresetGroup = document.getElementById('date-preset-group')!;
  private dateWindowReadout = document.getElementById('date-window-readout')!;
  private customDatePanel = document.getElementById('custom-date-panel')!;
  private inputCustomStart = document.getElementById('input-custom-start') as HTMLInputElement;
  private inputCustomEnd = document.getElementById('input-custom-end') as HTMLInputElement;
  private summaryPill = document.getElementById('summary-pill')!;

  private themeGroup = document.getElementById('theme-group')!;
  private labelModeGroup = document.getElementById('label-mode-group')!;
  private sliderZoom = document.getElementById('slider-zoom') as HTMLInputElement;
  private valZoom = document.getElementById('val-zoom')!;
  private zoomSpanReadout = document.getElementById('zoom-span-readout')!;
  private durationGroup = document.getElementById('duration-group')!;

  private btnExportWebm = document.getElementById('btn-export-webm') as HTMLButtonElement;
  private exportProgressWrap = document.getElementById('export-progress-wrap')!;
  private exportProgressLabel = document.getElementById('export-progress-label')!;
  private exportProgressPct = document.getElementById('export-progress-pct')!;
  private exportBarFill = document.getElementById('export-bar-fill')!;
  private btnCancelExport = document.getElementById('btn-cancel-export') as HTMLButtonElement;

  private stopsList = document.getElementById('stops-list')!;
  private btnPlayPause = document.getElementById('btn-play-pause') as HTMLButtonElement;
  private iconPause = document.getElementById('icon-pause')!;
  private iconPlay = document.getElementById('icon-play')!;
  private btnRestart = document.getElementById('btn-restart') as HTMLButtonElement;
  private scrubber = document.getElementById('timeline-scrubber') as HTMLInputElement;
  private timeReadout = document.getElementById('time-readout')!;

  private parseResult: ParseResult;
  private config: StudioConfig;
  private route!: ProcessedRoute;
  private globe: GlobeSceneController;

  private isPlaying = true;
  private isExporting = false;
  private exportAbort: AbortController | null = null;
  private currentTimeSec = 0;
  private lastTickMs = performance.now();
  private lastHighlightedStopId = '';
  private previewSize = { width: 420, height: 746 };

  constructor() {
    this.parseResult = createSampleParseResult();
    this.config = {
      minHopDistanceKm: 100,
      datePreset: '2Y',
      customStartIso: toDatetimeLocalValue(this.parseResult.minDateMs),
      customEndIso: toDatetimeLocalValue(this.parseResult.maxDateMs),
      colorTheme: 'cyan',
      labelMode: 'flag_name',
      arrivalZoom: 1.35,
      durationSec: 60
    };

    this.inputCustomStart.value = this.config.customStartIso;
    this.inputCustomEnd.value = this.config.customEndIso;

    this.globe = new GlobeSceneController(this.globeCanvas, this.config.colorTheme);
    this.bindEvents();
    this.syncPreviewCanvasSize();
    this.rebuildRoute(true);
    this.updateZoomReadout();
    this.loop(performance.now());
  }

  private bindEvents(): void {
    const ro = new ResizeObserver(() => this.syncPreviewCanvasSize());
    ro.observe(this.canvasFrame);

    // Native <label for="file-input"> handles click triggering without synthetic recursion;
    // support keyboard Enter/Space activation and drag-and-drop cleanly.
    this.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.fileInput.click();
      }
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        void this.loadUserFile(file).finally(() => {
          this.fileInput.value = '';
        });
      }
    });

    this.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropzone.classList.add('is-dragover');
    });
    this.dropzone.addEventListener('dragleave', () => {
      this.dropzone.classList.remove('is-dragover');
    });
    this.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dropzone.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.loadUserFile(file);
    });

    this.btnSampleJson.addEventListener('click', () => {
      this.parseResult = createSampleParseResult();
      this.config.customStartIso = toDatetimeLocalValue(this.parseResult.minDateMs);
      this.config.customEndIso = toDatetimeLocalValue(this.parseResult.maxDateMs);
      this.inputCustomStart.value = this.config.customStartIso;
      this.inputCustomEnd.value = this.config.customEndIso;
      this.setStatus('Ready · Default globe route loaded', false);
      this.rebuildRoute(true);
    });

    // Min Hop Distance
    this.sliderMinHop.addEventListener('input', () => {
      this.config.minHopDistanceKm = Number(this.sliderMinHop.value);
      this.valMinHop.textContent = `${this.config.minHopDistanceKm} km`;
      this.rebuildRoute(false);
    });

    // Date presets
    this.datePresetGroup.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-preset]');
      if (!btn) return;
      const preset = btn.dataset.preset as DatePreset;
      this.config.datePreset = preset;
      this.setActiveSegment(this.datePresetGroup, btn);
      this.customDatePanel.hidden = preset !== 'CUSTOM';
      this.rebuildRoute(true);
    });

    const onCustomDateChange = () => {
      this.config.customStartIso = this.inputCustomStart.value;
      this.config.customEndIso = this.inputCustomEnd.value;
      if (this.config.datePreset === 'CUSTOM') {
        this.rebuildRoute(true);
      }
    };
    this.inputCustomStart.addEventListener('change', onCustomDateChange);
    this.inputCustomEnd.addEventListener('change', onCustomDateChange);

    // Color Theme
    this.themeGroup.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-theme]');
      if (!btn) return;
      const theme = btn.dataset.theme as ColorTheme;
      this.config.colorTheme = theme;
      this.setActiveSegment(this.themeGroup, btn);
      this.shell.classList.toggle('theme-cyan', theme === 'cyan');
      this.shell.classList.toggle('theme-gold', theme === 'gold');
      this.globe.setTheme(theme);
    });

    // Label Mode
    this.labelModeGroup.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-label]');
      if (!btn) return;
      this.config.labelMode = btn.dataset.label as LabelMode;
      this.setActiveSegment(this.labelModeGroup, btn);
    });

    // Arrival / Focus Zoom
    this.sliderZoom.addEventListener('input', () => {
      this.config.arrivalZoom = Number(this.sliderZoom.value);
      this.updateZoomReadout();
    });

    // Duration
    this.durationGroup.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-duration]');
      if (!btn) return;
      const newDur = Number(btn.dataset.duration) as 30 | 60 | 90;
      const ratio = this.currentTimeSec / Math.max(0.1, this.config.durationSec);
      this.config.durationSec = newDur;
      this.setActiveSegment(this.durationGroup, btn);
      this.scrubber.max = String(newDur);
      this.rebuildRoute(false);
      this.currentTimeSec = ratio * newDur;
    });

    // Playback controls
    this.btnPlayPause.addEventListener('click', () => {
      if (this.isExporting) return;
      if (!this.isPlaying && this.currentTimeSec >= this.config.durationSec - 0.02) {
        this.currentTimeSec = 0;
      }
      this.setPlaying(!this.isPlaying);
    });

    this.btnRestart.addEventListener('click', () => {
      if (this.isExporting) return;
      this.currentTimeSec = 0;
      this.setPlaying(true);
    });

    this.scrubber.addEventListener('input', () => {
      if (this.isExporting) return;
      this.currentTimeSec = Number(this.scrubber.value);
      this.setPlaying(false);
      this.renderCurrentFrame();
    });

    // Export .webm
    this.btnExportWebm.addEventListener('click', () => void this.handleExport());
    this.btnCancelExport.addEventListener('click', () => this.exportAbort?.abort());
  }

  private setActiveSegment(group: HTMLElement, activeBtn: HTMLButtonElement): void {
    group.querySelectorAll('.seg-btn').forEach((el) => el.classList.remove('is-active'));
    activeBtn.classList.add('is-active');
  }

  private setPlaying(playing: boolean): void {
    this.isPlaying = playing;
    this.iconPause.toggleAttribute('hidden', !playing);
    this.iconPlay.toggleAttribute('hidden', playing);
    this.btnPlayPause.setAttribute('aria-label', playing ? 'Pause playback' : 'Play animation');
  }

  private setStatus(msg: string, isError: boolean): void {
    this.statusText.textContent = msg;
    this.statusLine.classList.toggle('is-error', isError);
  }

  private updateZoomReadout(): void {
    this.valZoom.textContent = `${this.config.arrivalZoom.toFixed(2)}×`;
    const alt = arrivalZoomToAltitude(this.config.arrivalZoom);
    const widthKm = Math.round(2 * alt * 0.227 * 6371);
    this.zoomSpanReadout.textContent = `Arrival frame ~${widthKm.toLocaleString()} km wide · auto orbital pull-back on flights.`;
  }

  private async loadUserFile(file: File): Promise<void> {
    try {
      this.setStatus(`Parsing ${file.name} locally…`, false);
      const text = await file.text();
      const parsed = parseLocationJson(text, file.name);
      this.parseResult = parsed;
      this.config.customStartIso = toDatetimeLocalValue(parsed.minDateMs);
      this.config.customEndIso = toDatetimeLocalValue(parsed.maxDateMs);
      this.inputCustomStart.value = this.config.customStartIso;
      this.inputCustomEnd.value = this.config.customEndIso;
      this.rebuildRoute(true);
      this.setStatus(
        `Loaded ${file.name} (${parsed.formatLabel}) · ${parsed.rawPoints.length.toLocaleString()} pts`,
        false
      );
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : 'Failed to parse JSON file.', true);
    }
  }

  private rebuildRoute(resetPlayback: boolean): void {
    this.route = processRoute(this.parseResult, this.config);
    this.globe.setRoute(this.route);
    void preloadRouteFlags(this.route);

    const { startMs, endMs } = computeDateWindow(this.parseResult, this.config);
    this.dateWindowReadout.textContent = `Window: ${formatDateMonthYear(startMs)} – ${formatDateMonthYear(endMs)}`;

    const hopWord = this.route.hopCount === 1 ? 'hop' : 'hops';
    const countryWord = this.route.countryCount === 1 ? 'country' : 'countries';
    this.summaryPill.textContent = `${this.route.hopCount} ${hopWord} · ${this.route.countryCount} ${countryWord}`;

    this.renderStopsList();

    if (resetPlayback) {
      this.currentTimeSec = 0;
      this.setPlaying(true);
    }
    this.renderCurrentFrame();
  }

  private renderStopsList(): void {
    this.stopsList.innerHTML = '';
    this.route.stops.forEach((stop, idx) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stop-item-btn';
      btn.dataset.stopId = stop.id;

      // Compute timestamp where camera has settled onto this stop's arrival
      let jumpSec = 0;
      if (idx === 0 && this.route.hops.length > 0) {
        jumpSec = Math.max(0, this.route.hops[0].startTimeSec - 0.05);
      } else if (idx > 0 && idx - 1 < this.route.hops.length) {
        const h = this.route.hops[idx - 1];
        jumpSec = h.startTimeSec + h.durationSec * Math.min(0.95, h.flightFraction + 0.14);
      }

      btn.addEventListener('click', () => {
        if (this.isExporting) return;
        this.currentTimeSec = jumpSec;
        this.setPlaying(false);
        this.renderCurrentFrame();
      });

      const left = document.createElement('span');
      left.className = 'stop-item-left';
      const num = document.createElement('span');
      num.className = 'stop-num';
      num.textContent = String(idx + 1).padStart(2, '0');
      const name = document.createElement('span');
      name.className = 'stop-name';
      name.textContent = stop.displayName;
      left.append(num, name);

      const dist = document.createElement('span');
      dist.className = 'stop-dist';
      dist.textContent =
        idx === 0 ? 'Start' : `${Math.round(stop.distanceFromPrevKm).toLocaleString()} km`;

      btn.append(left, dist);
      li.appendChild(btn);
      this.stopsList.appendChild(li);
    });
  }

  private syncPreviewCanvasSize(): void {
    if (this.isExporting) return;
    const rect = this.canvasFrame.getBoundingClientRect();
    const w = Math.max(180, Math.round(rect.width));
    const h = Math.max(320, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.previewSize = { width: w, height: h };
    this.globe.setSize(w, h, dpr);

    this.hudCanvas.width = Math.round(w * dpr);
    this.hudCanvas.height = Math.round(h * dpr);
  }

  private renderCurrentFrame(): void {
    const camState = this.globe.renderFrame(this.route, this.config, this.currentTimeSec);
    renderHudOverlay(
      this.hudCtx,
      this.hudCanvas.width,
      this.hudCanvas.height,
      this.globe,
      this.route,
      camState,
      {
        colorTheme: this.config.colorTheme,
        labelMode: this.config.labelMode,
        durationSec: this.config.durationSec,
        timeSec: this.currentTimeSec
      }
    );

    this.scrubber.max = String(this.config.durationSec);
    this.scrubber.value = this.currentTimeSec.toFixed(3);
    this.timeReadout.textContent = `${formatMMSS(this.currentTimeSec)} / ${formatMMSS(
      this.config.durationSec
    )}`;

    const activeId = camState.activeStop?.id || '';
    if (activeId !== this.lastHighlightedStopId) {
      this.lastHighlightedStopId = activeId;
      this.stopsList.querySelectorAll<HTMLButtonElement>('.stop-item-btn').forEach((el) => {
        el.classList.toggle('is-current', el.dataset.stopId === activeId);
      });
    }
  }

  private async handleExport(): Promise<void> {
    if (this.isExporting || this.route.stops.length === 0) return;

    const wasPlaying = this.isPlaying;
    this.setPlaying(false);
    this.isExporting = true;
    this.exportAbort = new AbortController();

    this.btnExportWebm.disabled = true;
    this.exportProgressWrap.hidden = false;
    this.exportProgressPct.textContent = '0%';
    this.exportBarFill.style.width = '0%';
    this.exportProgressLabel.textContent = 'Rendering 1080×1920 @ 60fps…';

    try {
      const blob = await exportRouteToWebm(
        this.globe,
        this.route,
        this.config,
        (prog) => {
          this.exportProgressPct.textContent = `${prog.percent}%`;
          this.exportBarFill.style.width = `${prog.percent}%`;
        },
        this.exportAbort.signal
      );

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `globe-travel-${this.config.durationSec}s-1080x1920.webm`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      this.setStatus('Exported 1080×1920 60fps .webm video successfully.', false);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        this.setStatus('Video export canceled.', false);
      } else {
        this.setStatus(err instanceof Error ? err.message : 'Export failed.', true);
      }
    } finally {
      this.isExporting = false;
      this.exportAbort = null;
      this.btnExportWebm.disabled = false;
      this.exportProgressWrap.hidden = true;
      this.globe.setSize(
        this.previewSize.width,
        this.previewSize.height,
        Math.min(window.devicePixelRatio || 1, 2)
      );
      this.syncPreviewCanvasSize();
      this.renderCurrentFrame();
      if (wasPlaying) this.setPlaying(true);
    }
  }

  private loop = (nowMs: number): void => {
    const dt = Math.min(0.1, Math.max(0, (nowMs - this.lastTickMs) / 1000));
    this.lastTickMs = nowMs;

    if (this.isPlaying && !this.isExporting) {
      this.currentTimeSec += dt;
      if (this.currentTimeSec >= this.config.durationSec) {
        this.currentTimeSec = 0; // Seamless loop in interactive studio preview
      }
      this.renderCurrentFrame();
    }

    requestAnimationFrame(this.loop);
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    new TravelStudioApp();
  });
} else {
  new TravelStudioApp();
}
