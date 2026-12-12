const axes = ['X', 'Y', 'Z'];
const fields = ['actual', 'target', 'command', 'remaining'];
const labels = ['实测位置', '输入目标', '最新下发', '到目标差值'];
const format = value => Number.isFinite(value) ? value.toFixed(1) : '—';
const vector = values => values?.map(format).join(' / ') ?? '—';
const clock = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false });
const stamp = value => value ? clock.format(new Date(value * 1000)) : '—';
const motionNames = {'move-target': '坐标运动', 'move-joints': '关节运动', park: '复位',
  jog: '单轴运动', run: '在线动作组', 'board-run': '板载动作组'};
const receiptStates = {pending: '等待运动回执', settled: '已停稳', refused: '请求被拒绝',
  interrupted: '运动中断', unknown: '终点未确认'};
const receiptSources = {console: '机械臂控制台', fastrua: 'Fast-RUA 真机', calibration: '相机标定'};
export let motionReceipts = [];

export const tcpTelemetry = `<section class="tcp-telemetry" aria-label="实时末端坐标与指令">
  <div class="tcp-heading"><h3>实时坐标与指令</h3><span>基座坐标 · mm</span></div>
  <table aria-label="末端实测、目标和最新指令">
    <thead><tr><th scope="col">坐标</th>${axes.map(axis => `<th scope="col">${axis}</th>`).join('')}</tr></thead>
    <tbody>${fields.map((field, i) => `<tr data-tcp-field="${field}"><th scope="row">${labels[i]}</th><td>—</td><td>—</td><td>—</td></tr>`).join('')}</tbody>
  </table>
  <div class="tcp-footer"><span id="tcp-motion-status">等待反馈</span><span>距目标 <output id="tcp-distance">—</output></span></div>
  <div class="tcp-pose">
    <span>夹爪姿态 R / P / Y <output id="tcp-rpy">—</output></span>
    <span>工具点 <output id="tcp-offset">—</output></span>
  </div>
  <details class="tcp-command"><summary>最新下发的关节指令</summary><output id="tcp-command-axes">—</output></details>
  <details class="tcp-command tcp-receipts">
    <summary>运动到位回执 <span id="motion-receipt-status"></span></summary>
    <div id="motion-receipt-list"></div>
  </details>
</section>`;

export const gripperPanel = `<section class="gripper-control" aria-labelledby="gripper-control-title">
  <div class="gripper-heading"><h3 id="gripper-control-title">夹爪控制</h3><output id="gripper-angle">J6 —</output></div>
  <div class="gripper-actions">
    <button type="button" id="gripper-open" disabled>张开</button>
    <button type="button" id="gripper-close" disabled>闭合</button>
  </div>
  <p id="gripper-status" class="manual-result" role="status"></p>
</section>`;

export function mountGripperControl(perform) {
  const open = document.querySelector('#gripper-open');
  const close = document.querySelector('#gripper-close');
  const angle = document.querySelector('#gripper-angle');
  const status = document.querySelector('#gripper-status');
  open.onclick = () => perform('jog', { device: 6, jaw: 'open' });
  close.onclick = () => perform('jog', { device: 6, jaw: 'close' });
  return (state, enabled) => {
    open.disabled = close.disabled = !enabled;
    const actual = state.connected ? state.angles?.[5] : null;
    const measured = Number.isFinite(actual) ? `J6 ${actual.toFixed(2)}°` : 'J6 —';
    if (angle.textContent !== measured) angle.textContent = measured;
    const motion = state.console_motion;
    const message = motion?.action === 'jog' ? motion.message : '';
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle('gripper-error', motion?.action === 'jog' && motion.status === 'interrupted');
  };
}

function showReceipts(records, list) {
  list.replaceChildren(...records.map(record => {
    const item = document.createElement('details');
    item.className = 'tcp-receipt';
    const title = document.createElement('summary');
    title.textContent = `${motionNames[record.action]} · ${receiptStates[record.status]} · ${stamp(record.submitted_at)}`;
    const detail = document.createElement('dl');
    const fields = [
      ['来源', receiptSources[record.source] ?? record.source],
      ['提交 / 结束', `${stamp(record.submitted_at)} / ${stamp(record.finished_at)}`],
      ['目标 XYZ (mm)', vector(record.target_mm ?? record.request?.xyz)],
      ['最终实测 XYZ (mm)', vector(record.actual_mm)],
      ['末端残差', Number.isFinite(record.residual_mm) ? `${record.residual_mm.toFixed(2)} mm` : '—'],
      ['关节残差 (°)', vector(record.residual_deg)],
      ['控制器结果', record.reason ?? '等待运动结束'],
    ];
    for (const [name, value] of fields) {
      const term = document.createElement('dt');
      const definition = document.createElement('dd');
      term.textContent = name;
      definition.textContent = value;
      detail.append(term, definition);
    }
    item.append(title, detail);
    return item;
  }));
}

function watchReceipts() {
  const list = document.querySelector('#motion-receipt-list');
  const status = document.querySelector('#motion-receipt-status');
  let signature;
  async function refresh() {
    try {
      const response = await fetch('/fastrua/api/motions', { cache: 'no-store', signal: AbortSignal.timeout(1800) });
      if (!response.ok) throw Error();
      const { receipts } = await response.json();
      const signatureNow = receipts.map(row => `${row.id}:${row.status}`).join(',');
      if (signature !== signatureNow) {
        const open = [...list.children].filter(row => row.open).map(row => row.dataset.receiptId);
        showReceipts(receipts, list);
        [...list.children].forEach((row, i) => {
          row.dataset.receiptId = receipts[i].id;
          row.open = open.includes(receipts[i].id);
        });
        signature = signatureNow;
        motionReceipts = receipts;
        document.dispatchEvent(new Event('nexarm-motion-receipts'));
      }
      status.textContent = receipts.length ? receiptStates[receipts[0].status] : '暂无记录';
    } catch {
      status.textContent = '回执服务未连接';
    }
    setTimeout(refresh, document.hidden ? 4000 : 1100);
  }
  refresh();
}

export function createTcpReadout(twin) {
  const cells = fields.map(field => [...document.querySelectorAll(`[data-tcp-field="${field}"] td`)]);
  const distance = document.querySelector('#tcp-distance');
  const motion = document.querySelector('#tcp-motion-status');
  const commands = document.querySelector('#tcp-command-axes');
  const orientation = document.querySelector('#tcp-rpy');
  const offset = document.querySelector('#tcp-offset');
  watchReceipts();
  const write = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
  };

  return (state, target) => {
    const actual = state.connected ? state.tcp : null;
    const angles = state.connected ? state.action_angles : null;
    const command = angles ? twin.commandPosition(angles) : null;
    const remaining = actual && target.every(Number.isFinite) ? target.map((value, i) => value - actual[i]) : null;
    const vectors = [actual, target, command, remaining];
    cells.forEach((row, i) => row.forEach((cell, j) => write(cell, format(vectors[i]?.[j]))));
    write(distance, remaining ? `${format(Math.hypot(...remaining))} mm` : '—');
    write(commands, angles ? angles.map((value, i) => `J${i + 1} ${value.toFixed(2)}°`).join(' · ') : '暂无指令');
    const pose = state.tool_pose;
    write(orientation, actual && pose?.rpy_deg ? `${vector(pose.rpy_deg)}°` : '—');
    write(offset, pose ? `${pose.tool_frame} · ${vector(pose.offset_mm)} mm` : '—');
    const phase = state.motion_phase;
    write(motion, !state.connected ? '等待反馈' : state.console_motion?.active ? state.console_motion.message : phase ? `执行中 · ${phase.index}/${phase.total} 段` :
      state.moving || state.task || state.board != null ? '执行中' : '待命');
  };
}

export function calibratedJoints(state) {
  const profile = state.fastrua_calibrated_model?.joints;
  return Array.isArray(profile) && profile.length === 6 ? profile : null;
}

export const toRadians = (joint, pulse) => (pulse - joint.zero) * joint.sign / joint.ticks;
export const toPulse = (joint, degrees) => Math.round(joint.zero + degrees * Math.PI / 180 * joint.ticks * joint.sign);

export function jointBounds(profile) {
  return profile.map(joint => [joint.min, joint.max]
    .map(pulse => toRadians(joint, pulse) * 180 / Math.PI)
    .sort((a, b) => a - b));
}
