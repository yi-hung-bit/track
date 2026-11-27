import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type { TrackPoint } from '../types/tracker';

interface DisplacementChartProps {
  points: TrackPoint[];
  currentTime: number;
  onSeekTime: (timeS: number) => void;
  onExportCsv: () => void;
}

export const DisplacementChart: React.FC<DisplacementChartProps> = ({
  points,
  currentTime,
  onSeekTime,
  onExportCsv,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<'full' | 'impact'>('full');

  const displayPoints = useMemo(() => {
    if (viewMode === 'impact') {
      const sub = points.filter((p) => p.timeS >= 4.0 && p.timeS <= 11.5);
      return sub.length >= 2 ? sub : points;
    }
    return points;
  }, [points, viewMode]);

  const bounds = useMemo(() => {
    if (displayPoints.length === 0) {
      return { tMin: 0, tMax: 10, yMin: -2, yMax: 2 };
    }
    const tMin = displayPoints[0].timeS;
    const tMax = Math.max(tMin + 0.1, displayPoints[displayPoints.length - 1].timeS);
    let maxAbsY = 0.5;
    for (const p of displayPoints) {
      const a = Math.abs(p.yCm);
      if (a > maxAbsY) maxAbsY = a;
    }
    const padY = Math.ceil(maxAbsY * 11.5) / 10;
    return { tMin, tMax, yMin: -padY, yMax: padY };
  }, [displayPoints]);

  const svgW = 860;
  const svgH = 270;
  const padL = 54;
  const padR = 20;
  const padT = 20;
  const padB = 34;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const toX = (t: number) =>
    padL + ((t - bounds.tMin) / (bounds.tMax - bounds.tMin)) * plotW;
  const toY = (y: number) =>
    padT + ((bounds.yMax - y) / (bounds.yMax - bounds.yMin)) * plotH;

  const pathD = useMemo(() => {
    if (displayPoints.length === 0) return '';
    return displayPoints
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(p.timeS).toFixed(2)} ${toY(p.yCm).toFixed(2)}`)
      .join(' ');
  }, [displayPoints, bounds]);

  const yTicks = useMemo(() => {
    const step = bounds.yMax > 2 ? 1.0 : bounds.yMax > 1 ? 0.5 : 0.25;
    const ticks: number[] = [];
    for (let v = -Math.floor(bounds.yMax / step) * step; v <= bounds.yMax + 1e-6; v += step) {
      ticks.push(Number(v.toFixed(2)));
    }
    return ticks;
  }, [bounds]);

  const xTicks = useMemo(() => {
    const span = bounds.tMax - bounds.tMin;
    const step = span <= 8 ? 1 : span <= 16 ? 2 : 4;
    const ticks: number[] = [];
    const start = Math.ceil(bounds.tMin / step) * step;
    for (let v = start; v <= bounds.tMax + 1e-6; v += step) {
      ticks.push(Number(v.toFixed(1)));
    }
    return ticks;
  }, [bounds]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (displayPoints.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * svgW;
    const tGuess =
      bounds.tMin + ((relX - padL) / plotW) * (bounds.tMax - bounds.tMin);
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < displayPoints.length; i++) {
      const d = Math.abs(displayPoints[i].timeS - tGuess);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const handleClick = () => {
    if (hoverIdx !== null && displayPoints[hoverIdx]) {
      onSeekTime(displayPoints[hoverIdx].timeS);
    }
  };

  const hoveredPoint = hoverIdx !== null ? displayPoints[hoverIdx] : null;
  const playheadVisible =
    displayPoints.length > 0 &&
    currentTime >= bounds.tMin &&
    currentTime <= bounds.tMax;

  return (
    <section
      id="timeseries"
      className="bg-white border border-slate-200 rounded-lg p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            尺端垂直位移與時間關係 (y vs. t)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            點擊圖表任意位置可跳轉影片影格 · 向上位移為正值 (cm)
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setViewMode('full')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'full'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              全程時間軸
            </button>
            <button
              type="button"
              onClick={() => setViewMode('impact')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'impact'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              放大振動段 (4–11.5s)
            </button>
          </div>

          <button
            type="button"
            onClick={onExportCsv}
            disabled={points.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>匯出 CSV</span>
          </button>
        </div>
      </div>

      {displayPoints.length === 0 ? (
        <div className="h-[270px] flex flex-col items-center justify-center text-center px-4">
          <p className="text-sm font-medium text-slate-700">
            尚未執行追蹤分析
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-md">
            點擊左側控制列的「開始追蹤影片」，程式會逐格擷取尺端像素重心並即時繪製位移曲線。
          </p>
        </div>
      ) : (
        <div className="relative mt-4">
          {hoveredPoint && (
            <div className="absolute right-3 top-1 z-10 bg-slate-900 text-white px-2.5 py-1.5 rounded text-xs font-mono tabular-nums pointer-events-none">
              t = {hoveredPoint.timeS.toFixed(3)} s · y ={' '}
              {hoveredPoint.yCm >= 0 ? '+' : ''}
              {hoveredPoint.yCm.toFixed(3)} cm ({hoveredPoint.yPx.toFixed(1)} px)
            </div>
          )}

          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="w-full h-auto cursor-crosshair select-none"
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
            onClick={handleClick}
            role="img"
            aria-label="Ruler tip displacement versus time chart"
          >
            {/* Horizontal grid lines */}
            {yTicks.map((tick) => {
              const py = toY(tick);
              const isZero = Math.abs(tick) < 1e-6;
              return (
                <g key={tick}>
                  <line
                    x1={padL}
                    x2={svgW - padR}
                    y1={py}
                    y2={py}
                    stroke={isZero ? '#94A3B8' : '#E2E8F0'}
                    strokeWidth={isZero ? 1.2 : 0.8}
                    strokeDasharray={isZero ? '4 3' : undefined}
                  />
                  <text
                    x={padL - 8}
                    y={py + 3.5}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px] font-mono"
                  >
                    {tick.toFixed(2)}
                  </text>
                </g>
              );
            })}

            {/* Vertical grid lines */}
            {xTicks.map((tick) => {
              const px = toX(tick);
              return (
                <g key={tick}>
                  <line
                    x1={px}
                    x2={px}
                    y1={padT}
                    y2={svgH - padB}
                    stroke="#F1F5F9"
                    strokeWidth={0.9}
                  />
                  <text
                    x={px}
                    y={svgH - 12}
                    textAnchor="middle"
                    className="fill-slate-500 text-[10px] font-mono"
                  >
                    {tick.toFixed(1)}s
                  </text>
                </g>
              );
            })}

            {/* Plot border */}
            <rect
              x={padL}
              y={padT}
              width={plotW}
              height={plotH}
              fill="none"
              stroke="#CBD5E1"
              strokeWidth={1}
            />

            {/* Axis label */}
            <text
              x={14}
              y={padT + plotH / 2}
              transform={`rotate(-90 14 ${padT + plotH / 2})`}
              textAnchor="middle"
              className="fill-slate-600 text-[10px] font-mono"
            >
              y (cm)
            </text>

            {/* Primary displacement curve */}
            <path
              d={pathD}
              fill="none"
              stroke="#2563EB"
              strokeWidth={1.75}
              strokeLinejoin="round"
            />

            {/* Playhead line */}
            {playheadVisible && (
              <line
                x1={toX(currentTime)}
                x2={toX(currentTime)}
                y1={padT}
                y2={svgH - padB}
                stroke="#F59E0B"
                strokeWidth={1.25}
                strokeDasharray="3 3"
              />
            )}

            {/* Hover crosshair */}
            {hoveredPoint && (
              <g>
                <line
                  x1={toX(hoveredPoint.timeS)}
                  x2={toX(hoveredPoint.timeS)}
                  y1={padT}
                  y2={svgH - padB}
                  stroke="#06B6D4"
                  strokeWidth={1}
                />
                <circle
                  cx={toX(hoveredPoint.timeS)}
                  cy={toY(hoveredPoint.yCm)}
                  r={4}
                  fill="#06B6D4"
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              </g>
            )}
          </svg>
        </div>
      )}
    </section>
  );
};
