import React from "react";
import "./reply-chart.css";

const numberFormat = new Intl.NumberFormat("zh-CN", {
  maximumSignificantDigits: 21,
});

function displayNumber(value) {
  // Keep small magnitudes readable without rounding measured values to zero.
  return value !== 0 && Math.abs(value) < 1e-6
    ? String(value)
    : numberFormat.format(value);
}

function BarChart({ rows }) {
  const values = rows.map(([, value]) => value);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const percent = (value) =>
    high === low ? 0 : ((value - low) / (high - low)) * 100;
  const zero = percent(0);
  return (
    <dl className="agent-chart-bars" style={{ "--chart-zero": `${zero}%` }}>
      {rows.map(([label, value]) => {
        const end = percent(value);
        return (
          <div className="agent-chart-row" key={label}>
            <dt>{label}</dt>
            <dd>
              <span className="agent-chart-track" aria-hidden="true">
                <span
                  className="agent-chart-bar"
                  style={{
                    left: `${Math.min(zero, end)}%`,
                    width: `${Math.abs(zero - end)}%`,
                  }}
                />
              </span>
              <span className="agent-chart-number">{displayNumber(value)}</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function LineChart({ rows, unit }) {
  const values = rows.map(([, value]) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const points = values.map((value, index) => [
    (index / (values.length - 1)) * 100,
    high === low ? 50 : ((high - value) / (high - low)) * 100,
  ]);
  return (
    <>
      <div className="agent-chart-line" aria-hidden="true">
        <div className="agent-chart-scale" data-flat={low === high}>
          <span>{displayNumber(high)}</span>
          {low !== high && <span>{displayNumber(low)}</span>}
        </div>
        <div className="agent-chart-plot">
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            focusable="false"
          >
            <polyline
              points={points.map((point) => point.join(",")).join(" ")}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {rows.length <= 16 &&
            points.map(([x, y], index) => (
              <i key={rows[index][0]} style={{ left: `${x}%`, top: `${y}%` }} />
            ))}
        </div>
        <div className="agent-chart-dates">
          <span>{rows[0][0]}</span>
          <span>{rows.at(-1)[0]}</span>
        </div>
      </div>
      <details className="agent-chart-values">
        <summary>查看 {rows.length} 个数据点</summary>
        <dl>
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {displayNumber(value)} {unit}
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}

export default function ReplyChart({ chart }) {
  const { title, type, unit, rows } = chart;
  return (
    <figure className="agent-reply-chart">
      <figcaption>
        {title || (type === "bar" ? "数值对比" : "变化趋势")}（{unit}）
      </figcaption>
      {type === "bar" ? (
        <BarChart rows={rows} />
      ) : (
        <LineChart rows={rows} unit={unit} />
      )}
    </figure>
  );
}
