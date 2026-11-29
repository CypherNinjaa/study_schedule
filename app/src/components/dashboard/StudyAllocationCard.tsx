import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronDown } from 'lucide-react';
import { useRangeMetrics } from '@/hooks/useMetrics';
import type { DayMetrics, RangeMetrics } from '@/services/metrics';
import type { ISODate, Targets } from '@/types';
import { Card } from '@/components/ui/Primitives';
import { cn } from '@/utils/misc';
import {
  addDaysISO,
  formatDateShort,
  formatMinutes,
  fromISODate,
  monthName,
  weekdayName,
  weekdayOf,
} from '@/utils/date';
import {
  buildAllocationSeries,
  buildMonotoneSplinePath,
  computeAllocationSplit,
  computeSplineScale,
  pickXAxisLabelIndices,
  type AllocationRangeDays,
} from './allocationScale';

interface StudyAllocationCardProps {
  day: DayMetrics;
  week: RangeMetrics;
  targets: Targets;
  freeMinutes: number;
  today: ISODate;
  onSelectDate: (date: ISODate) => void;
}

const RANGE_OPTIONS: { value: AllocationRangeDays; label: string }[] = [
  { value: 7, label: 'Last 7 days' },
  { value: 14, label: 'Last 14 days' },
  { value: 30, label: 'Last 30 days' },
];

const SVG_W = 460;
const SVG_H = 168;
const PLOT_PAD_X = 18;

export function StudyAllocationCard({
  day,
  week,
  targets,
  freeMinutes,
  today,
  onSelectDate,
}: StudyAllocationCardProps) {
  const uid = useId().replace(/:/g, '');
  const studyRingGradId = `${uid}-ring-study`;
  const codeRingGradId = `${uid}-ring-code`;
  const studyAreaGradId = `${uid}-area-study`;
  const codeAreaGradId = `${uid}-area-code`;

  const [rangeDays, setRangeDays] = useState<AllocationRangeDays>(7);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [focusedSeries, setFocusedSeries] = useState<'study' | 'coding' | null>(null);

  const dropdownRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);

  const rangeFrom = useMemo(() => addDaysISO(today, -(rangeDays - 1)), [today, rangeDays]);
  const selectedRange = useRangeMetrics(rangeFrom, today);

  useEffect(() => {
    if (!dropdownOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDropdownOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [dropdownOpen]);

  const points = useMemo(
    () => buildAllocationSeries(selectedRange.days, today),
    [selectedRange.days, today],
  );
  const split = useMemo(() => computeAllocationSplit(points), [points]);
  const scale = useMemo(() => computeSplineScale(points, targets), [points, targets]);

  const chartGeometry = useMemo(() => {
    const n = points.length;
    const usableW = SVG_W - PLOT_PAD_X * 2;
    const xCoords = points.map((_, idx) =>
      n <= 1 ? SVG_W / 2 : PLOT_PAD_X + (idx / (n - 1)) * usableW,
    );
    const yFor = (minutes: number) =>
      SVG_H - Math.min(1, Math.max(0, minutes / scale.maxMinutes)) * SVG_H;

    const studyCoords = points.map((p, idx) => ({ x: xCoords[idx], y: yFor(p.studyMinutes) }));
    const codingCoords = points.map((p, idx) => ({ x: xCoords[idx], y: yFor(p.codingMinutes) }));

    return {
      xCoords,
      studyCoords,
      codingCoords,
      studySpline: buildMonotoneSplinePath(studyCoords, SVG_H),
      codingSpline: buildMonotoneSplinePath(codingCoords, SVG_H),
    };
  }, [points, scale.maxMinutes]);

  const xLabelIndices = useMemo(() => pickXAxisLabelIndices(points.length), [points.length]);

  const activeRangeLabel =
    RANGE_OPTIONS.find((opt) => opt.value === rangeDays)?.label ?? 'Last 7 days';

  // Donut arc dimensions
  const donutSize = 132;
  const strokeWidth = 15;
  const radius = (donutSize - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const visualStudyFraction =
    split.studyMinutes > 0 && split.codingMinutes > 0
      ? Math.min(0.94, Math.max(0.06, split.studyMinutes / split.totalMinutes))
      : split.studyMinutes > 0
        ? 1
        : 0;
  const studyArcLength = circumference * visualStudyFraction;

  // Donut centerpiece readout
  const defaultFocus: 'study' | 'coding' =
    split.studyMinutes === 0 && split.codingMinutes > 0 ? 'coding' : 'study';
  const activeCenterSeries = focusedSeries ?? defaultFocus;
  const centerPct = !split.hasData
    ? 0
    : activeCenterSeries === 'coding'
      ? split.codingPct
      : split.studyPct;
  const centerLabel = !split.hasData
    ? 'No data'
    : activeCenterSeries === 'coding'
      ? 'Coding'
      : 'Study';

  const handlePlotPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!plotRef.current || points.length === 0) return;
    const rect = plotRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const leftPx = (PLOT_PAD_X / SVG_W) * rect.width;
    const usablePx = ((SVG_W - PLOT_PAD_X * 2) / SVG_W) * rect.width;
    const rel = usablePx > 0 ? (e.clientX - rect.left - leftPx) / usablePx : 0;
    const clamped = Math.min(1, Math.max(0, rel));
    const idx = Math.round(clamped * (points.length - 1));
    setHoveredIdx(idx);
  };

  const activeIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < points.length ? hoveredIdx : null;
  const activePoint = activeIdx !== null ? points[activeIdx] : null;
  const activeXPct =
    activeIdx !== null ? (chartGeometry.xCoords[activeIdx] / SVG_W) * 100 : null;
  const activeStudyYPct =
    activeIdx !== null ? (chartGeometry.studyCoords[activeIdx].y / SVG_H) * 100 : null;
  const activeCodingYPct =
    activeIdx !== null ? (chartGeometry.codingCoords[activeIdx].y / SVG_H) * 100 : null;

  const formatXLabel = (iso: ISODate) => {
    if (rangeDays === 7) return weekdayName(weekdayOf(iso), true);
    const d = fromISODate(iso);
    return `${d.getDate()} ${monthName(d.getMonth(), true)}`;
  };

  const todayCombinedMinutes = day.studyMinutes + day.codingMinutes;
  const combinedTargetMinutes = targets.study + targets.coding;

  return (
    <Card className="flex flex-col justify-between p-5 lg:col-span-2">
      <div>
        {/* Card Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-study" aria-hidden />
            <h2 className="text-sm font-medium text-ink">Study allocation</h2>
          </div>

          <div className="relative" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setDropdownOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={dropdownOpen}
              className="inline-flex items-center gap-2 rounded-ctl border border-line bg-elevated/55 px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-elevated"
            >
              <Calendar size={13} className="text-muted" aria-hidden />
              <span>{activeRangeLabel}</span>
              <ChevronDown
                size={13}
                className={cn(
                  'text-muted transition-transform duration-150',
                  dropdownOpen && 'rotate-180',
                )}
                aria-hidden
              />
            </button>

            {dropdownOpen && (
              <div
                role="listbox"
                aria-label="Select allocation date range"
                className="absolute right-0 z-40 mt-1.5 w-36 rounded-ctl border border-line bg-surface p-1 shadow-pop"
              >
                {RANGE_OPTIONS.map((opt) => {
                  const selected = opt.value === rangeDays;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        setRangeDays(opt.value);
                        setHoveredIdx(null);
                        setDropdownOpen(false);
                      }}
                      className={cn(
                        'flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-left text-xs transition-colors',
                        selected
                          ? 'bg-accent-soft font-medium text-accent'
                          : 'text-muted hover:bg-elevated hover:text-ink',
                      )}
                    >
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Main Split: Left Donut Breakdown | Right Dual-Spline Area Chart */}
        <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-[172px_minmax(0,1fr)] sm:items-center">
          {/* Left Panel: Rounded Split Donut + Legend */}
          <div className="flex flex-col items-center sm:border-r sm:border-line sm:pr-5">
            <div
              className="relative inline-flex items-center justify-center"
              style={{ width: donutSize, height: donutSize }}
            >
              <svg
                width={donutSize}
                height={donutSize}
                viewBox={`0 0 ${donutSize} ${donutSize}`}
                className="overflow-visible"
                aria-hidden
              >
                <defs>
                  <linearGradient id={studyRingGradId} x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="rgb(var(--c-study))" stopOpacity={1} />
                    <stop offset="100%" stopColor="rgb(var(--c-study))" stopOpacity={0.8} />
                  </linearGradient>
                  <linearGradient id={codeRingGradId} x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="rgb(var(--alloc-code))" stopOpacity={1} />
                    <stop offset="100%" stopColor="rgb(var(--alloc-code))" stopOpacity={0.82} />
                  </linearGradient>
                </defs>

                {/* Base track */}
                <circle
                  cx={donutSize / 2}
                  cy={donutSize / 2}
                  r={radius}
                  fill="none"
                  stroke="rgb(var(--line) / 0.55)"
                  strokeWidth={strokeWidth}
                />

                {/* Coding ring underneath when Coding > 0 */}
                {split.hasData && split.codingMinutes > 0 && (
                  <circle
                    cx={donutSize / 2}
                    cy={donutSize / 2}
                    r={radius}
                    fill="none"
                    stroke={`url(#${codeRingGradId})`}
                    strokeWidth={strokeWidth}
                    className={cn(
                      'transition-opacity duration-200',
                      focusedSeries === 'study' && 'opacity-45',
                    )}
                  />
                )}

                {/* Rounded Study arc starting at 12 o'clock */}
                {split.hasData && split.studyMinutes > 0 && (
                  <circle
                    cx={donutSize / 2}
                    cy={donutSize / 2}
                    r={radius}
                    fill="none"
                    stroke={`url(#${studyRingGradId})`}
                    strokeWidth={strokeWidth}
                    strokeLinecap={split.codingMinutes > 0 ? 'round' : 'butt'}
                    strokeDasharray={`${studyArcLength} ${circumference}`}
                    transform={`rotate(-90 ${donutSize / 2} ${donutSize / 2})`}
                    className={cn(
                      'transition-[stroke-dasharray,opacity] duration-300',
                      focusedSeries === 'coding' && 'opacity-45',
                    )}
                  />
                )}
              </svg>

              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-2xl font-semibold tabular leading-none tracking-tight text-ink">
                  {centerPct}%
                </span>
                <span className="mt-1 text-xs text-muted">{centerLabel}</span>
              </div>
            </div>

            {/* Study vs Coding % rows */}
            <div className="mt-4 w-full space-y-1.5">
              <div
                onMouseEnter={() => setFocusedSeries('study')}
                onMouseLeave={() => setFocusedSeries(null)}
                className={cn(
                  'flex w-full items-center justify-between rounded px-1.5 py-0.5 text-xs transition-colors',
                  focusedSeries === 'study' && 'bg-elevated/70',
                )}
                title={`${formatMinutes(split.studyMinutes)} in ${activeRangeLabel.toLowerCase()}`}
              >
                <span className="inline-flex items-center gap-2 text-muted">
                  <span className="h-2 w-2 rounded-full bg-study" aria-hidden />
                  <span>Study</span>
                </span>
                <span className="font-semibold tabular text-ink">{split.studyPct}%</span>
              </div>

              <div
                onMouseEnter={() => setFocusedSeries('coding')}
                onMouseLeave={() => setFocusedSeries(null)}
                className={cn(
                  'flex w-full items-center justify-between rounded px-1.5 py-0.5 text-xs transition-colors',
                  focusedSeries === 'coding' && 'bg-elevated/70',
                )}
                title={`${formatMinutes(split.codingMinutes)} in ${activeRangeLabel.toLowerCase()}`}
              >
                <span className="inline-flex items-center gap-2 text-muted">
                  <span className="h-2 w-2 rounded-full bg-alloc-code" aria-hidden />
                  <span>Coding</span>
                </span>
                <span className="font-semibold tabular text-ink">{split.codingPct}%</span>
              </div>
            </div>
          </div>

          {/* Right Panel: Smooth Dual-Spline Area Chart */}
          <div className="min-w-0 flex flex-col pt-1">
            <div className="relative flex select-none items-stretch">
              {/* Y-axis Hour Ticks */}
              <div
                className="flex h-[168px] w-7 shrink-0 flex-col justify-between pr-2 text-right text-[11px] leading-none text-muted tabular"
                aria-hidden
              >
                {[...scale.yTicksHours].reverse().map((hr) => (
                  <span key={hr} className="-translate-y-[4px]">
                    {hr}h
                  </span>
                ))}
              </div>

              {/* Interactive Plot Area */}
              <div
                ref={plotRef}
                role="region"
                aria-label={`Study and coding hours chart over ${activeRangeLabel}`}
                tabIndex={0}
                onMouseMove={handlePlotPointerMove}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => {
                  if (activePoint) onSelectDate(activePoint.date);
                }}
                onKeyDown={(e) => {
                  if (points.length === 0) return;
                  if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    setHoveredIdx((prev) =>
                      prev === null ? 0 : Math.min(points.length - 1, prev + 1),
                    );
                  } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    setHoveredIdx((prev) =>
                      prev === null ? points.length - 1 : Math.max(0, prev - 1),
                    );
                  } else if (e.key === 'Enter' && activePoint) {
                    e.preventDefault();
                    onSelectDate(activePoint.date);
                  }
                }}
                className="relative h-[168px] flex-1 cursor-pointer focus-visible:outline-none"
              >
                {/* Faint graph-paper horizontal gridlines */}
                <div className="pointer-events-none absolute inset-0" aria-hidden>
                  {[0, 25, 50, 75, 100].map((topPct) => (
                    <div
                      key={topPct}
                      className={cn(
                        'absolute inset-x-0 border-t',
                        topPct === 100 ? 'border-line/75' : 'border-line/45',
                      )}
                      style={{ top: `${topPct}%` }}
                    />
                  ))}
                  {/* Vertical gridlines aligned with X-axis ticks */}
                  {xLabelIndices.map((idx) => {
                    const leftPct = (chartGeometry.xCoords[idx] / SVG_W) * 100;
                    return (
                      <div
                        key={idx}
                        className="absolute inset-y-0 border-l border-line/30"
                        style={{ left: `${leftPct}%` }}
                      />
                    );
                  })}
                </div>

                {/* Smooth Dual Splines + Gradient Fills */}
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                  viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                  preserveAspectRatio="none"
                  aria-hidden
                >
                  <defs>
                    <linearGradient id={studyAreaGradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--c-study))" stopOpacity={0.3} />
                      <stop offset="100%" stopColor="rgb(var(--c-study))" stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id={codeAreaGradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--alloc-code))" stopOpacity={0.28} />
                      <stop offset="100%" stopColor="rgb(var(--alloc-code))" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>

                  {/* Study area & curve */}
                  {chartGeometry.studySpline.areaPath && (
                    <path
                      d={chartGeometry.studySpline.areaPath}
                      fill={`url(#${studyAreaGradId})`}
                      className={cn(
                        'transition-opacity duration-200',
                        focusedSeries === 'coding' ? 'opacity-25' : 'opacity-100',
                      )}
                    />
                  )}
                  {chartGeometry.codingSpline.areaPath && (
                    <path
                      d={chartGeometry.codingSpline.areaPath}
                      fill={`url(#${codeAreaGradId})`}
                      className={cn(
                        'transition-opacity duration-200',
                        focusedSeries === 'study' ? 'opacity-25' : 'opacity-100',
                      )}
                    />
                  )}

                  {chartGeometry.studySpline.linePath && (
                    <path
                      d={chartGeometry.studySpline.linePath}
                      fill="none"
                      stroke="rgb(var(--c-study))"
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                      className={cn(
                        'transition-opacity duration-200',
                        focusedSeries === 'coding' ? 'opacity-30' : 'opacity-100',
                      )}
                    />
                  )}
                  {chartGeometry.codingSpline.linePath && (
                    <path
                      d={chartGeometry.codingSpline.linePath}
                      fill="none"
                      stroke="rgb(var(--alloc-code))"
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                      className={cn(
                        'transition-opacity duration-200',
                        focusedSeries === 'study' ? 'opacity-30' : 'opacity-100',
                      )}
                    />
                  )}
                </svg>

                {/* Active Hover Guide, Glowing Dots & Tooltip */}
                {activePoint !== null &&
                  activeXPct !== null &&
                  activeStudyYPct !== null &&
                  activeCodingYPct !== null && (
                    <>
                      {/* Vertical dashed crosshair */}
                      <div
                        className="pointer-events-none absolute inset-y-0 z-10 border-l border-dashed border-muted/55"
                        style={{ left: `${activeXPct}%` }}
                        aria-hidden
                      />

                      {/* Glowing Study point */}
                      <div
                        className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2"
                        style={{ left: `${activeXPct}%`, top: `${activeStudyYPct}%` }}
                        aria-hidden
                      >
                        <span className="absolute -inset-1.5 rounded-full bg-study/35 blur-[3px]" />
                        <span className="relative flex h-2.5 w-2.5 items-center justify-center rounded-full bg-study ring-2 ring-study/30">
                          <span className="h-1 w-1 rounded-full bg-white" />
                        </span>
                      </div>

                      {/* Glowing Coding point */}
                      <div
                        className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2"
                        style={{ left: `${activeXPct}%`, top: `${activeCodingYPct}%` }}
                        aria-hidden
                      >
                        <span className="absolute -inset-1.5 rounded-full bg-alloc-code/35 blur-[3px]" />
                        <span className="relative flex h-2.5 w-2.5 items-center justify-center rounded-full bg-alloc-code ring-2 ring-alloc-code/30">
                          <span className="h-1 w-1 rounded-full bg-white" />
                        </span>
                      </div>

                      {/* Floating Tooltip positioned beside crosshair inside upper plot band */}
                      <div
                        role="tooltip"
                        style={
                          activeXPct > 55
                            ? { right: `calc(${100 - activeXPct}% + 10px)` }
                            : { left: `calc(${activeXPct}% + 10px)` }
                        }
                        className="pointer-events-none absolute top-0.5 z-30 min-w-[148px] rounded-ctl border border-line bg-surface/95 px-3 py-2 text-xs shadow-pop backdrop-blur-sm"
                      >
                        <div className="flex items-center justify-between gap-2 pb-1.5">
                          <span className="font-medium text-ink">
                            {formatDateShort(activePoint.date)}
                          </span>
                          {activePoint.isToday && (
                            <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                              Today
                            </span>
                          )}
                        </div>
                        <div className="space-y-1 text-[11px] tabular">
                          <div className="flex items-center justify-between gap-4">
                            <span className="inline-flex items-center gap-1.5 text-muted">
                              <span className="h-2 w-2 rounded-full bg-study" aria-hidden />
                              <span>Study</span>
                            </span>
                            <span className="font-semibold text-ink">
                              {formatMinutes(activePoint.studyMinutes, { short: true })}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="inline-flex items-center gap-1.5 text-muted">
                              <span className="h-2 w-2 rounded-full bg-alloc-code" aria-hidden />
                              <span>Coding</span>
                            </span>
                            <span className="font-semibold text-ink">
                              {formatMinutes(activePoint.codingMinutes, { short: true })}
                            </span>
                          </div>
                        </div>
                      </div>
                    </>
                  )}

                {/* Calm empty note when range has zero sessions */}
                {!split.hasData && (
                  <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
                    <span className="rounded-full border border-line/80 bg-surface/95 px-2.5 py-0.5 text-[11px] text-muted shadow-card">
                      No study or coding sessions in this range
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* X-axis Labels aligned with data coordinates */}
            <div className="relative mt-2.5 ml-7 h-4 select-none">
              {xLabelIndices.map((idx) => {
                const pt = points[idx];
                if (!pt) return null;
                const leftPct = (chartGeometry.xCoords[idx] / SVG_W) * 100;
                const alignClass =
                  idx === 0
                    ? '-translate-x-1/3'
                    : idx === points.length - 1
                      ? '-translate-x-2/3'
                      : '-translate-x-1/2';
                return (
                  <span
                    key={pt.date}
                    style={{ left: `${leftPct}%` }}
                    className={cn(
                      'absolute top-0 whitespace-nowrap text-[11px]',
                      alignClass,
                      pt.isToday ? 'font-medium text-ink' : 'text-muted',
                    )}
                  >
                    {formatXLabel(pt.date)}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Hairline Footer Strip */}
      <div className="mt-4 grid grid-cols-3 divide-x divide-line border-t border-line pt-3.5">
        <div className="min-w-0 pr-2 sm:pr-3">
          <p className="text-[11px] font-medium text-muted">Today</p>
          <p className="mt-0.5 truncate text-base font-semibold tabular text-ink">
            {formatMinutes(todayCombinedMinutes)}
          </p>
          <p className="truncate text-[10px] text-muted tabular sm:text-[11px]">
            {formatMinutes(day.studyMinutes, { short: true })}
            <span className="hidden sm:inline"> study</span> ·{' '}
            {formatMinutes(day.codingMinutes, { short: true })}
            <span className="hidden sm:inline"> code</span>
            {combinedTargetMinutes > 0 ? ` / ${formatMinutes(combinedTargetMinutes, { short: true })}` : ''}
          </p>
        </div>
        <div className="min-w-0 px-2 sm:px-3">
          <p className="text-[11px] font-medium text-muted">Free time</p>
          <p className="mt-0.5 truncate text-base font-semibold tabular text-ink">
            {formatMinutes(freeMinutes)}
          </p>
          <p className="truncate text-[10px] text-muted sm:text-[11px]">
            Untracked<span className="hidden sm:inline"> today</span>
          </p>
        </div>
        <div className="min-w-0 pl-2 sm:pl-3">
          <p className="text-[11px] font-medium text-muted">Week score</p>
          <p className="mt-0.5 truncate text-base font-semibold tabular text-ink">
            {Math.round(week.avgScore)}
          </p>
          <p className="truncate text-[10px] text-muted tabular sm:text-[11px]">
            {week.activeDays} active {week.activeDays === 1 ? 'day' : 'days'}
          </p>
        </div>
      </div>
    </Card>
  );
}
