import workcell from './workcell.json';
import { plotSamples } from './telemetry-series.js';
import { attachChartZoom } from './fastrua-chart-zoom.js';

const limit = Math.ceil(workcell.max_reach_mm / 200) * 200;
const lowerZ = Math.floor(workcell.floor_mm / 200) * 200 - 200;
const ticks = (lo, hi) => Array.from({ length: (hi - lo) / 200 + 1 }, (_, i) => lo + i * 200);
export const workspaceAxes = [ticks(-limit, limit), ticks(-limit, limit), ticks(lowerZ, limit)];
const names = ['X', 'Y', 'Z'];
const palette = ['#0072bd', '#d95319', '#00896d', '#7e2f8e', '#a35b00', '#3e5eac', '#bb436a', '#4d6d29'];
const isPoint = point => point?.length === 3 && point.every(Number.isFinite);

export function motionGroups(history, clock, receipts) {
  const start = history[0]?.stamp;
  const clockValid = Number.isFinite(clock?.unix_s) && Number.isFinite(clock?.host_monotonic_s);
  const offset = clockValid ? clock.unix_s - clock.host_monotonic_s : 0;
  const intervals = clockValid ? receipts.filter(row => row.status !== 'refused' && Number.isFinite(row.submitted_at))
    .map(row => ({ row, from: row.submitted_at - offset, until: row.finished_at == null ? Infinity : row.finished_at - offset }))
    .filter(item => item.until >= start && item.from <= history.at(-1)?.stamp)
    .sort((a, b) => a.from - b.from) : [];
  const groups = [];
  let interval = 0;
  let active;
  let previous;
  for (const sample of history) {
    while (interval < intervals.length && (sample.stamp > intervals[interval].until || sample.stamp >= intervals[interval + 1]?.from)) interval++;
    const candidate = intervals[interval];
    const receipt = sample.stamp >= candidate?.from ? candidate.row : null;
    if (!receipt && !sample.moving) {
      if (active && !active.receipt) active.samples.push(sample);
      active = null;
    } else {
      if (!active || active.receipt !== receipt) {
        active = { receipt, samples: [], ordinal: groups.length + 1 };
        if (!receipt && previous && sample.stamp - previous.stamp <= .6 && isPoint(previous.values)) active.samples.push(previous);
        groups.push(active);
      }
      active.samples.push(sample);
    }
    previous = sample;
  }
  return groups.filter(group => group.samples.some(sample => isPoint(sample.values))).slice(-8).map(group => ({
    ...group, id: group.receipt?.id ?? `observed-${group.samples[0].stamp}`,
    title: `M${String(group.ordinal).padStart(2, '0')}`,
    color: palette[(group.ordinal - 1) % palette.length],
    display: plotSamples(group.samples, 3, 400, 36),
  }));
}

export function tracePath(samples, project) {
  let path = '';
  let joining = false;
  for (const sample of samples) {
    if (!isPoint(sample.values)) {
      joining = false;
      continue;
    }
    path += (joining && !sample.breakBefore ? 'L' : 'M') + project(sample.values).join(',');
    joining = true;
  }
  return path;
}

export function saveFile(value, type, filename) {
  const url = URL.createObjectURL(new Blob([value], { type }));
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const titles = ['X–Y 投影', 'X–Z 投影', 'Y–Z 投影', '末端到位残差', 'TCP 实测速率', '六轴跟踪误差 RMSE'];
const plotSize = { width: 372, height: 360 };
const plotLeft = 50;
const plotRight = 350;
const plotTop = 20;
const plotBottom = 320;
const ink = '#282f35';
const frameColor = '#3a434b';
const jointColors = ['#0072bd', '#d95319', '#b47a09', '#7e2f8e', '#558326', '#2788ab'];
const caption = i => `(${'abcdef'[i]}) ${titles[i]}`;

export const motionReportPanel = `<details class="panel motion-report">
  <summary>论文图 · 轨迹与跟踪性能</summary>
  <div class="motion-report-tools"><span>投影等比例 · 残差按回执 · 速率按相邻实测点 · RMSE 取运动中的指令与实测角度差</span>
    <button type="button" data-motion-report-svg>全部 SVG ↓</button><button type="button" data-motion-report-csv>CSV ↓</button>
  </div>
  <div class="paper-grid">${titles.map((title, i) => `<figure class="panel paper-tile">
    <figcaption class="panel-header"><h3>${caption(i)}</h3></figcaption>
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${plotSize.width} ${plotSize.height}" role="img" aria-label="${title}"></svg>
  </figure>`).join('')}</div>
  <div class="paper-legend"></div>
</details>`;

function line(x1, y1, x2, y2, stroke = '#dce1e5') {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width=".9"/>`;
}

function label(x, y, value, anchor = 'middle', size = 12) {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}">${value}</text>`;
}

const mark = value => Number(value.toFixed(3));
const axisTicks = (lo, step, count) => Array.from({ length: count + 1 }, (_, i) => mark(lo + step * i));

function niceStep(value) {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return magnitude * [1, 2, 2.5, 5, 10].find(factor => factor * magnitude >= value);
}

function positiveTicks(maximum, minimum) {
  const top = Math.max(minimum, maximum);
  const step = niceStep(top / 4);
  return axisTicks(0, step, Math.ceil(top / step));
}

function commonSpatialTicks(groups) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const group of groups) {
    for (const { values } of group.samples) {
      if (!isPoint(values)) continue;
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], values[i]);
        hi[i] = Math.max(hi[i], values[i]);
      }
    }
  }
  if (!Number.isFinite(lo[0])) return [workspaceAxes[0], workspaceAxes[1], axisTicks(lowerZ - 200, 200, 6)];
  const span = Math.max(20, ...hi.map((value, i) => value - lo[i]));
  const step = niceStep(span * 1.15 / 4);
  return lo.map((value, i) => {
    const center = (value + hi[i]) / 2;
    return axisTicks(Math.round((center - step * 2.5) / step) * step, step, 5);
  });
}

function axes(xs, ys, xText, yText, categoryNames) {
  const x = value => plotLeft + (value - xs[0]) / (xs.at(-1) - xs[0]) * (plotRight - plotLeft);
  const y = value => plotBottom - (value - ys[0]) / (ys.at(-1) - ys[0]) * (plotBottom - plotTop);
  let graphics = '';
  for (const tick of xs) {
    const p = x(tick);
    graphics += line(p, plotTop, p, plotBottom);
    if (!categoryNames) graphics += line(p, plotBottom - 4, p, plotBottom, frameColor) + label(p, plotBottom + 16, tick);
  }
  categoryNames?.forEach((name, i) => { graphics += label(x(i + .5), plotBottom + 16, name); });
  for (const tick of ys) {
    const p = y(tick);
    graphics += line(plotLeft, p, plotRight, p) + line(plotLeft, p, plotLeft + 4, p, frameColor) + label(plotLeft - 7, p + 4, tick, 'end');
  }
  graphics += `<rect x="${plotLeft}" y="${plotTop}" width="${plotRight - plotLeft}" height="${plotBottom - plotTop}" fill="none" stroke="${frameColor}" stroke-width=".9"/>`;
  graphics += label((plotLeft + plotRight) / 2, plotBottom + 35, xText, 'middle', 13);
  graphics += `<g transform="translate(15 ${(plotTop + plotBottom) / 2}) rotate(-90)">${label(0, 0, yText, 'middle', 13)}</g>`;
  return { x, y, graphics };
}

const emptyPlot = message => label((plotLeft + plotRight) / 2, (plotTop + plotBottom) / 2, message);
const trace = (group, project) => `<path d="${tracePath(group.display, project)}" fill="none" stroke="${group.color}" stroke-width="1.75" stroke-linejoin="round"/>`;

function orthographic(groups, limits, a, b) {
  const { x, y, graphics } = axes(limits[a], limits[b], `${names[a]} (mm)`, `${names[b]} (mm)`);
  if (!groups.length) return graphics + emptyPlot('暂无运动轨迹');
  return graphics + groups.map(group => trace(group, v => [mark(x(v[a])), mark(y(v[b]))])).join('');
}

function residualPlot(groups) {
  const measured = groups.filter(group => Number.isFinite(group.receipt?.residual_mm));
  const values = measured.map(group => group.receipt.residual_mm).sort((a, b) => a - b);
  const ys = positiveTicks(values.at(-1) ?? 0, 4);
  const { x, y, graphics } = axes([0, Math.max(1, groups.length)], ys, '运动编号', '残差 (mm)', groups.map(group => group.title));
  if (!values.length) return graphics + emptyPlot('暂无有效终点回执');
  const median = (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2;
  const points = groups.map((group, i) => {
    const value = group.receipt?.residual_mm;
    if (!Number.isFinite(value)) return '';
    const fill = group.receipt.status === 'settled' ? group.color : '#fff';
    return `<circle cx="${x(i + .5)}" cy="${y(value)}" r="4.5" fill="${fill}" stroke="${group.color}" stroke-width="1.4"><title>${group.title} · ${value} mm</title></circle>`;
  }).join('');
  return graphics + `<line x1="${plotLeft}" y1="${y(median)}" x2="${plotRight}" y2="${y(median)}" stroke="#68727b" stroke-dasharray="4 3"/>` +
    points + label(plotRight, 12, `n = ${values.length} · 中位数 ${median.toFixed(2)} mm`, 'end', 11);
}

function tcpSpeeds(samples) {
  return samples.map((sample, i) => {
    const previous = samples[i - 1];
    const dt = sample.stamp - previous?.stamp;
    if (dt <= 0 || dt > .6 + 1e-9 || !isPoint(sample.values) || !isPoint(previous?.values)) return null;
    return Math.hypot(...sample.values.map((value, axis) => value - previous.values[axis])) / dt;
  });
}

function speedPlot(groups) {
  let maximum = 0;
  let duration = 0;
  let count = 0;
  const data = groups.map(group => {
    const speeds = tcpSpeeds(group.samples);
    const origin = group.samples[0].stamp;
    const samples = group.samples.map(({ stamp }, i) => {
      const speed = speeds[i];
      const time = stamp - origin;
      if (speed !== null) {
        count++;
        maximum = Math.max(maximum, speed);
        duration = Math.max(duration, time);
      }
      return { stamp, values: speed === null ? null : [time, speed, 0] };
    });
    return { color: group.color, display: plotSamples(samples, 3, 400, 36) };
  });
  const { x, y, graphics } = axes(positiveTicks(duration, 1), positiveTicks(maximum, 4), '运动开始后时间 (s)', '速率 (mm/s)');
  if (!count) return graphics + emptyPlot('暂无连续的 TCP 采样');
  return graphics + data.map(group => trace(group, v => [mark(x(v[0])), mark(y(v[1]))])).join('') +
    label(plotRight, 12, `有效采样间隔 n = ${count}`, 'end', 11);
}

function trackingPlot(groups) {
  const totals = jointColors.map(() => ({ sum: 0, count: 0 }));
  for (const group of groups) {
    for (const sample of group.samples) {
      if (!sample.moving || !sample.jointError) continue;
      totals.forEach((value, i) => {
        const error = sample.jointError[i];
        if (!Number.isFinite(error)) return;
        value.sum += error ** 2;
        value.count++;
      });
    }
  }
  const errors = totals.map(({ sum, count }) => count ? Math.sqrt(sum / count) : null);
  const maxCount = Math.max(...totals.map(v => v.count));
  const { x, y, graphics } = axes([0, 6], positiveTicks(Math.max(...errors, 0), .4), '关节', 'RMSE (°)',
    jointColors.map((_, i) => `J${i + 1}`));
  if (!maxCount) return graphics + emptyPlot('暂无同步的指令和实测角度');
  const bars = errors.map((value, i) => value === null ? '' : `<rect x="${x(i + .19)}" y="${y(value)}"
    width="${x(.81) - x(.19)}" height="${y(0) - y(value)}" fill="${jointColors[i]}"><title>J${i + 1}: ${value.toFixed(3)}° · n = ${totals[i].count}</title></rect>`).join('');
  const minCount = Math.min(...totals.map(v => v.count));
  return graphics + bars + label(plotRight, 12, `每轴 n = ${minCount === maxCount ? maxCount : `${minCount}–${maxCount}`}`, 'end', 11);
}

export function mountMotionReport(panel) {
  const tiles = [...panel.querySelectorAll('.paper-tile')];
  const legend = panel.querySelector('.paper-legend');
  const exportSvg = panel.querySelector('[data-motion-report-svg]');
  const exportCsv = panel.querySelector('[data-motion-report-csv]');
  let groups = [];
  let compared = [];
  let changed = true;
  for (const tile of tiles) attachChartZoom(tile, true);

  function draw() {
    if (!panel.open || !changed) return;
    changed = false;
    const limits = commonSpatialTicks(compared);
    const contents = [orthographic(groups, limits, 0, 1), orthographic(groups, limits, 0, 2),
      orthographic(groups, limits, 1, 2), residualPlot(groups), speedPlot(groups), trackingPlot(groups)];
    tiles.forEach((tile, i) => {
      tile.querySelector('svg').innerHTML = `<rect width="${plotSize.width}" height="${plotSize.height}" fill="white"/>
        <g font-family="Arial, sans-serif" fill="${ink}">${contents[i]}</g>`;
    });
    legend.replaceChildren(...groups.map(group => {
      const item = document.createElement('span');
      const stroke = document.createElement('i');
      stroke.style.color = group.color;
      item.append(stroke, group.title);
      return item;
    }));
  }
  panel.addEventListener('toggle', draw);
  exportSvg.onclick = () => {
    draw();
    const tileWidth = plotSize.width + 6;
    const tileHeight = plotSize.height + 21;
    const width = tileWidth * 3;
    const height = tileHeight * 2 + 20;
    const artwork = tiles.map((tile, i) => {
      const x = i % 3 * tileWidth;
      const y = Math.floor(i / 3) * tileHeight;
      return `<g transform="translate(${x} ${y})">${label(10, 15, caption(i), 'start', 14)}
        <g transform="translate(0 19)">${tile.querySelector('svg').innerHTML}</g></g>`;
    }).join('');
    const keys = groups.map((group, i) => line(10 + i * 65, height - 7, 26 + i * 65, height - 7, group.color) +
      label(30 + i * 65, height - 3, group.title, 'start')).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="white"/>
      <g font-family="Arial, sans-serif" fill="${ink}">${artwork}${keys}</g></svg>`;
    saveFile(svg, 'image/svg+xml;charset=utf-8', 'NexArm-motion-figures.svg');
  };
  exportCsv.onclick = () => {
    const rows = ['motion_id,label,source,status,t_s,x_mm,y_mm,z_mm,residual_mm,tcp_speed_mm_s,moving,j1_error_deg,j2_error_deg,j3_error_deg,j4_error_deg,j5_error_deg,j6_error_deg'];
    for (const group of groups) {
      const speeds = tcpSpeeds(group.samples);
      group.samples.forEach((sample, i) => {
        if (!isPoint(sample.values)) return;
        rows.push([group.id, group.title, group.receipt?.source ?? 'controller_motion', group.receipt?.status ?? 'observed',
          (sample.stamp - group.samples[0].stamp).toFixed(4), ...sample.values, group.receipt?.residual_mm ?? '',
          speeds[i]?.toFixed(3) ?? '', Number(Boolean(sample.moving)), ...jointColors.map((_, axis) => sample.jointError?.[axis] ?? '')].join(','));
      });
    }
    saveFile(rows.join('\n'), 'text/csv;charset=utf-8', 'NexArm-motion-samples.csv');
  };
  return (value, all) => {
    groups = value;
    compared = all;
    changed = true;
    exportCsv.disabled = !groups.length;
    draw();
  };
}
