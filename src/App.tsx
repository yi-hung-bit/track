import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Download,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Square,
  Upload,
} from 'lucide-react';
import { ColabNotebookPanel } from './components/ColabNotebookPanel';
import { DisplacementChart } from './components/DisplacementChart';
import type {
  AnalysisMetrics,
  CalibrationConfig,
  RoiBox,
  TrackPoint,
} from './types/tracker';
import { buildIpynbJson, generateColabCells } from './utils/colabGenerator';
import {
  buildCsvContent,
  computeMetricsAndDisplacements,
  detectRulerYInImageData,
} from './utils/rulerTracker';

const DEFAULT_VIDEO_URL = '/assets/aistudio/Video_20261126_111119_337_3e9ec81e.mp4';
const DEFAULT_FPS = 30;

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const abortTrackingRef = useRef<boolean>(false);

  const [videoUrl, setVideoUrl] = useState<string>(DEFAULT_VIDEO_URL);
  const [videoName, setVideoName] = useState<string>('Video_20261126_111119_337_3e9ec81e.mp4');
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 720, h: 1280 });
  const [duration, setDuration] = useState<number>(22.4);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  // Calibration defaults matched to the uploaded 720x1280 video's tape measure
  const [calibration, setCalibration] = useState<CalibrationConfig>({
    scaleCm: 10.0,
    pixelsPerCm: 43.2,
    p1: { x: 188, y: 450 },
    p2: { x: 188, y: 882 },
  });
  const [calMode, setCalMode] = useState<'idle' | 'pick-p1' | 'pick-p2'>('idle');

  // Tracking ROI matched to the left tip of the horizontal metal ruler
  const [roi, setRoi] = useState<RoiBox>({
    x1: 265,
    x2: 305,
    y1: 750,
    y2: 990,
  });

  // Time window for analysis
  const [tStart, setTStart] = useState<number>(0.0);
  const [tEnd, setTEnd] = useState<number>(22.4);

  // Live cursor probe on canvas
  const [cursorCoord, setCursorCoord] = useState<{ x: number; y: number } | null>(null);
  const [livePreviewY, setLivePreviewY] = useState<number | null>(null);

  // Batch tracking state & outputs
  const [isTracking, setIsTracking] = useState<boolean>(false);
  const [trackProgress, setTrackProgress] = useState<number>(0);
  const [trackPoints, setTrackPoints] = useState<TrackPoint[]>([]);
  const [metrics, setMetrics] = useState<AnalysisMetrics>({
    sampleCount: 0,
    peakAmplitudeCm: 0,
    equilibriumYPx: 0,
    estimatedFreqHz: null,
  });

  // Keep Colab cells synchronized with current parameters
  const colabCells = useMemo(
    () => generateColabCells(calibration, roi, tStart, tEnd),
    [calibration, roi, tStart, tEnd]
  );

  // Draw HUD overlays (ROI box, calibration line, tracked tip marker)
  const drawOverlay = useCallback(
    (detectedY: number | null) => {
      const canvas = overlayCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { w, h } = videoDims;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      ctx.clearRect(0, 0, w, h);

      // Draw ROI rectangle
      ctx.save();
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 3;
      ctx.strokeRect(roi.x1, roi.y1, roi.x2 - roi.x1, roi.y2 - roi.y1);

      ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
      ctx.fillRect(roi.x1, roi.y1, roi.x2 - roi.x1, roi.y2 - roi.y1);

      // ROI corner label
      ctx.fillStyle = '#F59E0B';
      ctx.font = '600 18px "IBM Plex Mono", monospace';
      ctx.fillText('ROI', roi.x1, Math.max(22, roi.y1 - 8));
      ctx.restore();

      // Draw calibration line & endpoints when calibrating or near calibration frame (<1.8s)
      if (calMode !== 'idle' || currentTime < 1.8) {
        const { p1, p2 } = calibration;
        if (p1 && p2) {
          ctx.save();
          ctx.strokeStyle = '#06B6D4';
          ctx.lineWidth = 2.5;
          ctx.setLineDash([8, 5]);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
          ctx.restore();
        }
        [p1, p2].forEach((pt, idx) => {
          if (!pt) return;
          ctx.save();
          ctx.fillStyle = '#06B6D4';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.font = '600 16px "IBM Plex Mono", monospace';
          ctx.fillText(`P${idx + 1}`, pt.x + 12, pt.y + 5);
          ctx.restore();
        });
      }

      // Draw tracked point (prefer batch result matching currentTime, fallback to live preview)
      let yToShow = detectedY;
      if (trackPoints.length > 0) {
        const nearest = trackPoints.reduce((best, curr) =>
          Math.abs(curr.timeS - currentTime) < Math.abs(best.timeS - currentTime) ? curr : best
        );
        if (Math.abs(nearest.timeS - currentTime) <= 0.05) {
          yToShow = nearest.yPx;
        }
      }

      if (yToShow !== null && !Number.isNaN(yToShow)) {
        const cx = (roi.x1 + roi.x2) / 2;
        ctx.save();
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(roi.x1 - 18, yToShow);
        ctx.lineTo(roi.x2 + 18, yToShow);
        ctx.stroke();

        ctx.fillStyle = '#EF4444';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, yToShow, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    },
    [videoDims, roi, calibration, calMode, currentTime, trackPoints]
  );

  // Sample current video frame onto offscreen canvas for live tip detection
  const inspectCurrentFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return;

    let off = offscreenCanvasRef.current;
    if (!off) {
      off = document.createElement('canvas');
      offscreenCanvasRef.current = off;
    }
    if (off.width !== video.videoWidth || off.height !== video.videoHeight) {
      off.width = video.videoWidth;
      off.height = video.videoHeight;
    }
    const ctx = off.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, off.width, off.height);
    const imgData = ctx.getImageData(0, 0, off.width, off.height);
    const { yPx } = detectRulerYInImageData(imgData, roi, null);
    setLivePreviewY(yPx);
    drawOverlay(yPx);
  }, [roi, drawOverlay]);

  useEffect(() => {
    drawOverlay(livePreviewY);
  }, [drawOverlay, livePreviewY]);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video && !video.paused) {
        setCurrentTime(video.currentTime);
        inspectCurrentFrame();
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, inspectCurrentFrame]);

  const handleVideoLoaded = () => {
    const video = videoRef.current;
    if (!video) return;
    const w = video.videoWidth || 720;
    const h = video.videoHeight || 1280;
    const dur = Number.isFinite(video.duration) ? video.duration : 22.4;
    setVideoDims({ w, h });
    setDuration(dur);
    setTEnd(Number(dur.toFixed(1)));
    setVideoError(null);
    // Jump slightly into video at 3.0s if it's long enough so ruler is immediately visible, or 0.05s
    inspectCurrentFrame();
  };

  const seekTo = useCallback(
    (timeS: number) => {
      const video = videoRef.current;
      if (!video) return;
      const clamped = Math.max(0, Math.min(duration, timeS));
      video.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [duration]
  );

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video || isTracking) return;
    if (video.paused) {
      video.play().catch(() => {});
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleUploadVideo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setVideoUrl(url);
    setVideoName(file.name);
    setTrackPoints([]);
    setMetrics({
      sampleCount: 0,
      peakAmplitudeCm: 0,
      equilibriumYPx: 0,
      estimatedFreqHz: null,
    });
    setIsPlaying(false);
    setCurrentTime(0);
  };

  // Interactive mouse coordinates & 2-point calibration on canvas overlay
  const getCanvasVideoCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * videoDims.w;
    const y = ((e.clientY - rect.top) / rect.height) * videoDims.h;
    return { x: Math.round(x), y: Math.round(y) };
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (calMode === 'idle') return;
    const pt = getCanvasVideoCoords(e);
    if (calMode === 'pick-p1') {
      setCalibration((prev) => ({ ...prev, p1: pt, p2: null }));
      setCalMode('pick-p2');
    } else if (calMode === 'pick-p2') {
      setCalibration((prev) => {
        const p1 = prev.p1 ?? pt;
        const distPx = Math.hypot(pt.x - p1.x, pt.y - p1.y);
        const pxPerCm =
          distPx > 5 && prev.scaleCm > 0 ? Number((distPx / prev.scaleCm).toFixed(2)) : prev.pixelsPerCm;
        return { ...prev, p2: pt, pixelsPerCm: pxPerCm };
      });
      setCalMode('idle');
    }
  };

  // Batch frame-by-frame tracking in browser
  const runBatchTracking = async () => {
    const video = videoRef.current;
    if (!video || isTracking) return;

    video.pause();
    setIsPlaying(false);
    setIsTracking(true);
    setTrackProgress(0);
    abortTrackingRef.current = false;

    let off = offscreenCanvasRef.current;
    if (!off) {
      off = document.createElement('canvas');
      offscreenCanvasRef.current = off;
    }
    const w = video.videoWidth || videoDims.w;
    const h = video.videoHeight || videoDims.h;
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      setIsTracking(false);
      return;
    }

    const startF = Math.max(0, Math.floor(tStart * DEFAULT_FPS));
    const endF = Math.min(Math.floor(duration * DEFAULT_FPS), Math.ceil(tEnd * DEFAULT_FPS));
    const totalSteps = Math.max(1, endF - startF);

    const raw: Array<{ frame: number; timeS: number; yPx: number; confidence: number }> = [];
    let prevY: number | null = null;

    const seekOneFrame = (targetTime: number) =>
      new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          video.removeEventListener('seeked', done);
          resolve();
        };
        video.addEventListener('seeked', done, { once: true });
        video.currentTime = targetTime;
        // Fallback timeout in case browser skips seeked when time unchanged
        setTimeout(done, 180);
      });

    for (let f = startF; f < endF; f++) {
      if (abortTrackingRef.current) break;
      const t = Math.min(duration - 0.001, f / DEFAULT_FPS);
      await seekOneFrame(t);

      ctx.drawImage(video, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      const { yPx, confidence } = detectRulerYInImageData(imgData, roi, prevY);
      if (yPx !== null) {
        prevY = yPx;
      }

      raw.push({
        frame: f,
        timeS: f / DEFAULT_FPS,
        yPx: yPx ?? Number.NaN,
        confidence,
      });

      setCurrentTime(t);
      setLivePreviewY(yPx);
      setTrackProgress(Math.round(((f - startF + 1) / totalSteps) * 100));
    }

    const { points, metrics: computedMetrics } = computeMetricsAndDisplacements(
      raw,
      calibration.pixelsPerCm
    );
    setTrackPoints(points);
    setMetrics(computedMetrics);
    setIsTracking(false);
  };

  const stopTracking = () => {
    abortTrackingRef.current = true;
  };

  const handleDownloadCsv = () => {
    if (trackPoints.length === 0) return;
    const csv = buildCsvContent(trackPoints);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ruler_position_vs_time.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadIpynb = () => {
    const json = buildIpynbJson(colabCells);
    const blob = new Blob([json], { type: 'application/x-ipynb+json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cantilever_ruler_tracker_colab.ipynb';
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentTrackPoint = useMemo(() => {
    if (trackPoints.length === 0) return null;
    const nearest = trackPoints.reduce((best, curr) =>
      Math.abs(curr.timeS - currentTime) < Math.abs(best.timeS - currentTime) ? curr : best
    );
    return Math.abs(nearest.timeS - currentTime) <= 0.05 ? nearest : null;
  }, [trackPoints, currentTime]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: 3 zones, gap-8, single-line controls */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-6 h-14 flex items-center justify-between gap-8">
          <a
            href="#workspace"
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Cantilever Tracker
          </a>

          <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-slate-600">
            <a
              href="#workspace"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              追蹤視窗
            </a>
            <a
              href="#calibration"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              比例尺校正
            </a>
            <a
              href="#timeseries"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              位移時間圖
            </a>
            <a
              href="#colab"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Colab Python
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleDownloadIpynb}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>下載 Colab (.ipynb)</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] w-full mx-auto px-6 py-6 flex flex-col gap-6">
        {/* Asymmetric Split Console: Left Control Rail + Main Video Viewport */}
        <section
          id="workspace"
          className="grid grid-cols-1 lg:grid-cols-[350px_1fr] gap-6 items-start"
        >
          {/* Left Parameter & Control Column */}
          <aside className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col gap-5">
            {/* 1. Video Source */}
            <div className="flex flex-col gap-2.5 pb-4 border-b border-slate-200">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  01. 實驗影片來源
                </h2>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {videoDims.w}×{videoDims.h} · {DEFAULT_FPS}fps
                </span>
              </div>
              <p className="text-xs font-mono text-slate-700 truncate" title={videoName}>
                {videoName}
              </p>
              <label className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                <span>更換其他影片 (.mp4 / .mov)</span>
                <input
                  type="file"
                  accept="video/*"
                  onChange={handleUploadVideo}
                  className="hidden"
                />
              </label>
            </div>

            {/* 2. Calibration */}
            <div id="calibration" className="flex flex-col gap-3 pb-4 border-b border-slate-200">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  02. 捲尺比例尺校正
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    seekTo(0.05);
                    setCalMode(calMode === 'idle' ? 'pick-p1' : 'idle');
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    calMode !== 'idle'
                      ? 'bg-cyan-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Crosshair className="w-3 h-3" />
                  <span>{calMode === 'idle' ? '畫面點選兩點校正' : '取消點選'}</span>
                </button>
              </div>

              {calMode !== 'idle' && (
                <p className="text-xs text-cyan-700 bg-cyan-50 border border-cyan-200 rounded px-2.5 py-2">
                  {calMode === 'pick-p1'
                    ? '請在右側影片捲尺上點選第 1 個刻度（例如 10 cm 紅字處）'
                    : '請再點選第 2 個刻度（例如 0 cm 末端處）'}
                </p>
              )}

              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600">實際刻度差 (cm)</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    value={calibration.scaleCm}
                    onChange={(e) => {
                      const val = Math.max(0.1, Number(e.target.value) || 1);
                      setCalibration((prev) => {
                        let pxPerCm = prev.pixelsPerCm;
                        if (prev.p1 && prev.p2) {
                          const dist = Math.hypot(prev.p2.x - prev.p1.x, prev.p2.y - prev.p1.y);
                          if (dist > 5) pxPerCm = Number((dist / val).toFixed(2));
                        }
                        return { ...prev, scaleCm: val, pixelsPerCm: pxPerCm };
                      });
                    }}
                    className="px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600">換算比例 (px/cm)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    value={calibration.pixelsPerCm}
                    onChange={(e) =>
                      setCalibration((prev) => ({
                        ...prev,
                        pixelsPerCm: Math.max(1, Number(e.target.value) || 43.2),
                      }))
                    }
                    className="px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </label>
              </div>
            </div>

            {/* 3. ROI Box */}
            <div className="flex flex-col gap-3 pb-4 border-b border-slate-200">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  03. 尺端追蹤框 (ROI)
                </h2>
                <button
                  type="button"
                  onClick={() => setRoi({ x1: 265, x2: 305, y1: 750, y2: 990 })}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>重設預設值</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    ['x1', '左界 X1'],
                    ['x2', '右界 X2'],
                    ['y1', '上界 Y1'],
                    ['y2', '下界 Y2'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600">{label} (px)</span>
                    <input
                      type="number"
                      value={roi[key]}
                      onChange={(e) => {
                        const v = Math.max(0, Number(e.target.value) || 0);
                        setRoi((prev) => ({ ...prev, [key]: v }));
                      }}
                      className="px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </label>
                ))}
              </div>
            </div>

            {/* 4. Analysis Window & Run */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  04. 分析時間區間
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setTStart(4.0);
                    setTEnd(Math.min(duration, 11.5));
                  }}
                  className="text-[11px] font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
                >
                  僅取撞擊段 (4–11.5s)
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600">起始時間 (s)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max={duration}
                    value={tStart}
                    onChange={(e) => setTStart(Math.max(0, Number(e.target.value) || 0))}
                    className="px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600">結束時間 (s)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max={duration}
                    value={tEnd}
                    onChange={(e) =>
                      setTEnd(Math.min(duration, Math.max(tStart + 0.1, Number(e.target.value) || duration)))
                    }
                    className="px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </label>
              </div>

              {!isTracking ? (
                <button
                  type="button"
                  onClick={runBatchTracking}
                  className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors cursor-pointer"
                >
                  開始追蹤影片並繪製曲線
                </button>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-700">
                    <span>追蹤分析中…</span>
                    <span>{trackProgress}%</span>
                  </div>
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-150"
                      style={{ width: `${trackProgress}%` }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={stopTracking}
                    className="inline-flex items-center justify-center gap-1.5 w-full py-2 px-4 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-md transition-colors cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    <span>停止追蹤</span>
                  </button>
                </div>
              )}
            </div>
          </aside>

          {/* Main Video & Canvas Inspection Stage */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2 text-xs text-slate-600 font-mono tabular-nums">
                <span>t = {currentTime.toFixed(3)} s</span>
                <span aria-hidden="true">·</span>
                <span>
                  {currentTrackPoint
                    ? `y = ${currentTrackPoint.yCm >= 0 ? '+' : ''}${currentTrackPoint.yCm.toFixed(3)} cm`
                    : livePreviewY !== null
                    ? `預覽 Y = ${livePreviewY.toFixed(1)} px`
                    : '等待影格'}
                </span>
                {cursorCoord && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-500">
                      游標 ({cursorCoord.x}, {cursorCoord.y})
                    </span>
                  </>
                )}
              </div>

              {/* Quick Time Bookmarks */}
              <div className="flex items-center gap-1.5">
                {[
                  { label: '捲尺 (0.05s)', t: 0.05 },
                  { label: '靜止 (3.0s)', t: 3.0 },
                  { label: '撞擊 (5.5s)', t: 5.5 },
                  { label: '振動 (7.0s)', t: 7.0 },
                ].map((bm) => (
                  <button
                    key={bm.t}
                    type="button"
                    onClick={() => seekTo(bm.t)}
                    className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {bm.label}
                  </button>
                ))}
              </div>
            </div>

            {videoError ? (
              <div className="h-[480px] flex items-center justify-center bg-slate-100 rounded border border-slate-200 text-xs text-rose-700 px-4 text-center">
                {videoError}
              </div>
            ) : (
              <div className="flex justify-center bg-slate-950 rounded-md overflow-hidden border border-slate-200">
                <div
                  className="relative max-h-[560px]"
                  style={{ aspectRatio: `${videoDims.w} / ${videoDims.h}` }}
                >
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    playsInline
                    muted
                    preload="auto"
                    onLoadedMetadata={handleVideoLoaded}
                    onSeeked={() => {
                      if (!isTracking) inspectCurrentFrame();
                    }}
                    onEnded={() => setIsPlaying(false)}
                    onError={() =>
                      setVideoError('無法載入影片，請嘗試點擊左側「更換其他影片」上傳 MP4。')
                    }
                    className="w-full h-full object-contain block"
                  />
                  <canvas
                    ref={overlayCanvasRef}
                    onClick={handleCanvasClick}
                    onMouseMove={(e) => setCursorCoord(getCanvasVideoCoords(e))}
                    onMouseLeave={() => setCursorCoord(null)}
                    className="absolute inset-0 w-full h-full cursor-crosshair"
                  />
                </div>
              </div>
            )}

            {/* Playback & Frame Step Controls */}
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={togglePlay}
                disabled={isTracking}
                className="inline-flex items-center justify-center w-9 h-9 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors shrink-0 cursor-pointer disabled:opacity-40"
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={() => seekTo(currentTime - 1 / DEFAULT_FPS)}
                disabled={isTracking}
                className="inline-flex items-center justify-center w-9 h-9 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors shrink-0 cursor-pointer disabled:opacity-40"
                title="上一格 (-1 frame)"
              >
                <SkipBack className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => seekTo(currentTime + 1 / DEFAULT_FPS)}
                disabled={isTracking}
                className="inline-flex items-center justify-center w-9 h-9 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors shrink-0 cursor-pointer disabled:opacity-40"
                title="下一格 (+1 frame)"
              >
                <SkipForward className="w-4 h-4" />
              </button>

              <input
                type="range"
                min={0}
                max={duration || 1}
                step={1 / DEFAULT_FPS}
                value={currentTime}
                disabled={isTracking}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="flex-1 accent-blue-600 cursor-pointer"
                aria-label="Video timeline"
              />

              <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                {currentTime.toFixed(2)} / {duration.toFixed(2)}s
              </span>
            </div>
          </div>
        </section>

        {/* 4-Column Tabular Telemetry Metrics */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              追蹤影格數
            </div>
            <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {metrics.sampleCount}
              <span className="text-xs font-normal text-slate-500 ml-1.5">frames</span>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              最大垂直振幅
            </div>
            <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {metrics.sampleCount > 0 ? metrics.peakAmplitudeCm.toFixed(3) : '—'}
              <span className="text-xs font-normal text-slate-500 ml-1.5">cm</span>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              平衡基準高度
            </div>
            <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {metrics.sampleCount > 0 ? metrics.equilibriumYPx.toFixed(1) : '—'}
              <span className="text-xs font-normal text-slate-500 ml-1.5">px</span>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              估計主振動頻率
            </div>
            <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {metrics.estimatedFreqHz !== null ? metrics.estimatedFreqHz.toFixed(2) : '—'}
              <span className="text-xs font-normal text-slate-500 ml-1.5">Hz</span>
            </div>
          </div>
        </section>

        {/* Time-Series Chart */}
        <DisplacementChart
          points={trackPoints}
          currentTime={currentTime}
          onSeekTime={seekTo}
          onExportCsv={handleDownloadCsv}
        />

        {/* Synchronized Google Colab Python Cells & .ipynb Export */}
        <ColabNotebookPanel cells={colabCells} onDownloadIpynb={handleDownloadIpynb} />
      </main>
    </div>
  );
}
