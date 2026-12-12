import { motionReceipts } from './fastrua-endpoint.js';
import { motionGroups, mountMotionReport, saveFile, tracePath, workspaceAxes } from './fastrua-motion-analysis.js';

export const trajectoryPanel = `<figure class="panel scientific-chart trajectory-panel">
  <figcaption class="panel-header">
    <h2>末端三维轨迹</h2>
    <div class="trajectory-tools"><select data-trajectory-motion aria-label="筛选运动轨迹"><option value="">最近 8 次</option></select><button type="button" data-trajectory-reset>重置</button><button type="button" data-trajectory-export class="figure-export">SVG ↓</button></div>
  </figcaption>
  <div class="figure-surface trajectory-surface" tabindex="0" role="group" aria-label="末端实测轨迹，以基座为原点，单位毫米。拖动或方向键旋转，Ctrl 加滚轮缩放。">
    <svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="末端实测三维轨迹"></svg>
    <span class="trajectory-empty">等待末端实测记录</span>
  </div>
  <div class="figure-note trajectory-note"><div data-trajectory-legend></div><output data-trajectory-summary></output></div>
</figure>`;

const xyz = ['X', 'Y', 'Z'];
const corners = Array.from({ length: 8 }, (_, mask) => xyz.map((_, axis) => (mask >> axis) & 1));
const defaultView = { azimuth: -37.5, elevation: 30, zoom: 1 };
const colors = { box: '#687179', axis: '#24282c', grid: '#dbdfe3', background: '#fff' };
const isPoint = point => point?.length === 3 && point.every(Number.isFinite);
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const decimal = value => Number(value.toFixed(2));

function projection(bounds, view, width, height) {
  const azimuth = view.azimuth * Math.PI / 180;
  const elevation = view.elevation * Math.PI / 180;
  const right = [Math.cos(azimuth), Math.sin(azimuth), 0];
  const above = [-Math.sin(azimuth) * Math.sin(elevation), Math.cos(azimuth) * Math.sin(elevation), Math.cos(elevation)];
  const toward = [Math.sin(azimuth) * Math.cos(elevation), -Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation)];
  const center = bounds.map(([low, high]) => (low + high) / 2);
  const half = bounds.map(([low, high]) => (high - low) / 2);
  const size = Math.min((width / 2 - 42) / dot(half, right.map(Math.abs)), (height / 2 - 32) / dot(half, above.map(Math.abs))) * view.zoom;
  const point = world => {
    const offset = world.map((value, i) => value - center[i]);
    return [decimal(width / 2 + size * dot(offset, right)), decimal(height / 2 - size * dot(offset, above))];
  };
  return { point, toward };
}

const segment = (from, to) => `M${from.join(',')}L${to.join(',')}`;
const path = (shape, color, width) => `<path d="${shape}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round"/>`;
const circle = ([x, y], radius, color, label, stroke = '#fff') => `<circle cx="${x}" cy="${y}" r="${radius}" fill="${color}" stroke="${stroke}" stroke-width="1"><title>${label}</title></circle>`;

function gridPlot(ticks, view, width, height) {
  const bounds = ticks.map(values => [values[0], values.at(-1)]);
  const { point, toward } = projection(bounds, view, width, height);
  const world = bits => bits.map((side, i) => bounds[i][side]);
  const back = toward.map(value => value >= 0 ? 0 : 1);
  const box = corners.flatMap(bits => bits.flatMap((side, i) => {
    if (side) return [];
    const other = bits.with(i, 1);
    return segment(point(world(bits)), point(world(other)));
  })).join('');

  let planes = '';
  let guides = '';
  for (let fixed = 0; fixed < 3; fixed++) {
    const [a, b] = [0, 1, 2].filter(axis => axis !== fixed);
    const wall = [back[0], back[1], back[2]];
    const vertices = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => point(world(wall.with(a, u).with(b, v))));
    planes += `<polygon points="${vertices.map(vertex => vertex.join(',')).join(' ')}" fill="#f7f8fa"/>`;
    for (const [axis, parallel] of [[a, b], [b, a]]) {
      for (const value of ticks[axis].slice(1, -1)) {
        const p = world(wall).with(axis, value);
        guides += segment(point(p.with(parallel, bounds[parallel][0])), point(p.with(parallel, bounds[parallel][1])));
      }
    }
  }

  let markings = '';
  const labels = [];
  const stageCenter = [width / 2, height / 2];
  for (let i = 0; i < 3; i++) {
    // Select an outer edge of the projected box for each axis.
    const candidates = corners.filter(bits => bits[i] === 0).map(bits => {
      const start = point(world(bits));
      const finish = point(world(bits.with(i, 1)));
      const middle = [(start[0] + finish[0]) / 2, (start[1] + finish[1]) / 2];
      const length = Math.hypot(finish[0] - start[0], finish[1] - start[1]);
      const normal = [(finish[1] - start[1]) / length, (start[0] - finish[0]) / length];
      const distance = dot(normal, middle.map((v, j) => v - stageCenter[j]));
      return { bits, start, finish, middle, length, normal: normal.map(n => n * Math.sign(distance)), distance };
    });
    if (candidates[0].length < 26) continue;
    const edge = candidates.reduce((outer, item) => Math.abs(item.distance) > Math.abs(outer.distance) ? item : outer);
    markings += segment(edge.start, edge.finish);
    const shift = (p, d) => p.map((v, j) => decimal(v + d * edge.normal[j]));
    const every = Math.ceil(ticks[i].length / Math.max(2, Math.floor(edge.length / 35)));
    ticks[i].forEach((value, index) => {
      const mark = point(world(edge.bits).with(i, value));
      markings += segment(mark, shift(mark, 4));
      if (index % every === 0) {
        const [x, y] = shift(mark, 11);
        labels.push({ x, y, value: String(value), anchor: edge.normal[0] > .35 ? 'start' : edge.normal[0] < -.35 ? 'end' : 'middle' });
      }
    });
    const [x, y] = shift(edge.middle, 29);
    labels.unshift({ x, y, value: xyz[i], anchor: 'middle', title: true });
  }
  const placed = [];
  const text = labels.map(({ x, y, value, anchor, title }) => {
    const size = value.length * 6.5;
    const left = x - (anchor === 'end' ? size : anchor === 'middle' ? size / 2 : 0);
    const right = left + size;
    if (left < 2 || right > width - 2 || y < 7 || y > height - 7 ||
        placed.some(b => left < b.right + 3 && right + 3 > b.left && Math.abs(y - b.y) < 13)) return '';
    placed.push({ left, right, y });
    return `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="central"${title ? ' font-weight="600"' : ''}>${value}</text>`;
  }).join('');
  return { point, graphics: planes + path(guides, colors.grid, .8) + path(box, colors.box, .75) + path(markings, colors.axis, .95) + text };
}

export function mountTrajectory(panel) {
  const host = panel.querySelector('.trajectory-surface');
  const svg = host.querySelector('svg');
  const empty = panel.querySelector('.trajectory-empty');
  const summary = panel.querySelector('[data-trajectory-summary]');
  const legend = panel.querySelector('[data-trajectory-legend]');
  const filter = panel.querySelector('[data-trajectory-motion]');
  const download = panel.querySelector('[data-trajectory-export]');
  const report = mountMotionReport(document.querySelector('.motion-report'));
  let view = { ...defaultView };
  let groups = [];
  let end;
  let lastView;
  let key;
  let frame;
  let drag;

  function draw() {
    frame = undefined;
    const { clientWidth: width, clientHeight: height } = host;
    if (width < 110 || height < 100) return;
    const { point, graphics } = gridPlot(workspaceAxes, view, width, height);
    const shown = visibleGroups();
    const traces = shown.map(group => {
      const start = group.display.find(sample => isPoint(sample.values)).values;
      const finish = group.display.findLast(sample => isPoint(sample.values)).values;
      const mark = point(finish);
      return `<g data-motion="${group.title}">${path(tracePath(group.display, point), group.color, 1.8)}
        ${circle(point(start), 2.8, '#fff', `${group.title} · 起点`, group.color)}
        ${circle(mark, 3.5, group.color, `${group.title} · 末点`)}
        <text x="${mark[0] + 5}" y="${mark[1] - 5}" fill="${group.color}">${group.title}</text></g>`;
    }).join('');
    const origin = point([0, 0, 0]);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.innerHTML = `<rect width="${width}" height="${height}" fill="${colors.background}"/>
      <g font-family="Arial, sans-serif" font-size="11" fill="${colors.axis}">
      ${graphics}
      <circle cx="${origin[0]}" cy="${origin[1]}" r="2" fill="#24282c"/><text x="${origin[0] + 5}" y="${origin[1] + 11}">O</text>
      ${traces}
      ${end && !filter.value ? circle(point(end), 3, colors.axis, `当前样本 · ${end.join(' / ')} mm`) : ''}
      </g>`;
  }

  function repaint() {
    frame ??= requestAnimationFrame(draw);
  }
  function visibleGroups() {
    return filter.value ? groups.filter(group => group.id === filter.value) : groups;
  }
  function updateSelection() {
    const shown = visibleGroups();
    legend.replaceChildren(...shown.map(group => {
      const label = document.createElement('span');
      label.style.color = group.color;
      label.textContent = group.title;
      label.title = group.receipt ? new Date(group.receipt.submitted_at * 1000).toLocaleString() : '按控制器运动状态分段';
      return label;
    }));
    report(shown, groups);
    repaint();
  }
  new ResizeObserver(repaint).observe(host);

  filter.onchange = updateSelection;
  panel.querySelector('[data-trajectory-reset]').onclick = () => { view = { ...defaultView }; repaint(); };
  download.onclick = () => {
    saveFile(new XMLSerializer().serializeToString(svg), 'image/svg+xml;charset=utf-8', 'TCP-trajectory.svg');
  };
  host.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    host.setPointerCapture(event.pointerId);
  });
  host.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    view.azimuth -= (event.clientX - drag.x) * .55;
    view.elevation = clamp(view.elevation + (event.clientY - drag.y) * .55, -85, 85);
    drag.x = event.clientX;
    drag.y = event.clientY;
    repaint();
  });
  host.addEventListener('lostpointercapture', () => { drag = null; });
  host.addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    view.zoom = clamp(view.zoom * Math.exp(-event.deltaY * .002), .55, 2.5);
    repaint();
  }, { passive: false });
  const arrows = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, 8], ArrowDown: [0, -8] };
  host.addEventListener('keydown', event => {
    const delta = arrows[event.key];
    if (!delta) return;
    event.preventDefault();
    view.azimuth += delta[0];
    view.elevation = clamp(view.elevation + delta[1], -85, 85);
    repaint();
  });

  function update(history, revision, archive, clock) {
    lastView = [history, revision, archive, clock];
    const tail = history.at(-1)?.stamp;
    const nextKey = `${tail}:${history.length}:${revision}:${archive}`;
    if (key === nextKey) return;
    key = nextKey;
    end = history.findLast(sample => isPoint(sample.values))?.values;
    groups = motionGroups(history, clock, motionReceipts);
    const selected = filter.value;
    const optionIds = ['', ...groups.map(group => group.id)];
    if ([...filter.options].some((option, i) => option.value !== optionIds[i]) || filter.options.length !== optionIds.length) {
      filter.replaceChildren(new Option('最近 8 次', ''), ...groups.map(group => new Option(group.title, group.id)));
      if (optionIds.includes(selected)) filter.value = selected;
    }
    empty.hidden = Boolean(end);
    download.disabled = !end;
    summary.textContent = end ? `${archive ? '记录' : '实时'} · ${groups.length} 条 · 基座 (mm)` : '基座 (mm)';
    updateSelection();
  }
  document.addEventListener('nexarm-motion-receipts', () => {
    key = undefined;
    if (lastView) update(...lastView);
  });
  return update;
}
