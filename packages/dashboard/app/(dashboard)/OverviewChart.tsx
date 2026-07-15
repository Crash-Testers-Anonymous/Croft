'use client';

import { useState } from 'react';

export interface ChartTab {
  key: string;
  label: string;
  unitLabel?: string;
  total: number;
  series: { date: string; value: number }[];
}

const CHART_WIDTH = 720;
const CHART_HEIGHT = 160;
const BAR_GAP = 2;

function formatValue(value: number, unitLabel?: string): string {
  const rounded = Number.isInteger(value) ? value : Math.round(value * 100) / 100;
  return unitLabel ? `${unitLabel}${rounded.toLocaleString()}` : rounded.toLocaleString();
}

export function OverviewChart({ tabs }: { tabs: ChartTab[] }) {
  const [activeKey, setActiveKey] = useState(tabs[0]?.key ?? '');
  const active = tabs.find((t) => t.key === activeKey) ?? tabs[0];

  if (!active) return null;

  const max = Math.max(1, ...active.series.map((d) => d.value));
  const barWidth =
    active.series.length > 0 ? Math.max(2, CHART_WIDTH / active.series.length - BAR_GAP) : 0;

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveKey(tab.key)}
            style={{
              padding: '6px 12px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: tab.key === active.key ? 'var(--accent)' : 'transparent',
              color: tab.key === active.key ? '#fff' : 'var(--text)',
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div style={{ fontSize: 13, color: 'var(--text-faint)', marginBottom: 10 }}>
        {formatValue(active.total, active.unitLabel)} total this month
      </div>

      {active.series.length === 0 ? (
        <div className="empty-note">No {active.label.toLowerCase()} activity this month.</div>
      ) : (
        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT + 4}`}
          width="100%"
          style={{ maxWidth: CHART_WIDTH, display: 'block' }}
          role="img"
          aria-label={`${active.label} by day this month`}
        >
          {active.series.map((point, i) => {
            const barHeight = Math.max(1, (point.value / max) * (CHART_HEIGHT - 4));
            const x = i * (barWidth + BAR_GAP);
            return (
              <rect
                key={point.date}
                x={x}
                y={CHART_HEIGHT - barHeight}
                width={barWidth}
                height={barHeight}
                fill="var(--accent)"
                rx={1}
              >
                <title>
                  {point.date}: {formatValue(point.value, active.unitLabel)}
                </title>
              </rect>
            );
          })}
          <line
            x1={0}
            y1={CHART_HEIGHT}
            x2={CHART_WIDTH}
            y2={CHART_HEIGHT}
            stroke="var(--border)"
            strokeWidth={1}
          />
        </svg>
      )}
    </div>
  );
}
