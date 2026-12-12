import { init } from 'echarts/core';
import { ingest, diagnose, phases } from './servo-analysis.js';
import './servo-scope.css';

const axes = [0,1,2,3,4,5];
export const servoScope = `
<section id="servo-scope" aria-label="六轴舵机监测">
  <div class="ss-tools">
    <h2>舵机实时监测</h2><b id="ss-live">等待反馈</b><span id="ss-state"></span>
    <label>时间窗 <select id="ss-range"><option value="5">5 秒</option><option value="15" selected>15 秒</option><option value="30">30 秒</option><option value="60">60 秒</option></select></label>
    <button type="button" id="ss-freeze" title="仅暂停曲线显示，不影响控制器">冻结画面</button>
    <button type="button" id="ss-save">导出 CSV ↓</button>
  </div>
  <div class="ss-body">
    <div class="ss-data">
      <div class="ss-meta" id="ss-meta"></div>
      <div class="ss-scroll"><table>
        <thead><tr><th>舵机</th><th title="本次会话的使能指令">使能</th><th>终点</th><th>指令</th><th>实测</th><th title="指令计数减实测计数">偏差</th><th>计数/s</th><th>区间判读</th></tr></thead>
        <tbody>${axes.map(i => `<tr data-axis="${i}"><td><button type="button" aria-label="查看 J${i+1} 的脉冲曲线">J${i+1}</button></td>${'<td>—</td>'.repeat(7)}</tr>`).join('')}</tbody>
      </table></div>
      <div class="ss-summary" id="ss-summary"></div>
      <details><summary>判读规则与信号来源</summary>
      指令取自串口发送记录，实测取自编码器，单位为脉冲计数。点击任意轴切换曲线。
      0.85 秒内出现至少三次超过 2 计数的反向变化，排除明显指令换向后提示疑似抖动。
      有持续跟随误差时，超过 0.34 秒位移不超过 2 计数提示跟随停顿。间隔超过 280 毫秒断开曲线。
      使能来自下发指令。电压为主板最近读数。控制板未提供电机电流和实时扭矩。采样频率以上的振动可能无法观察。</details>
    </div>
    <div class="ss-plot">
      <div class="ss-plot-head"><strong id="ss-axis">J1</strong>
        <span style="--c:#116ba1">实测</span><span style="--c:#de7622">指令</span>
        <span style="--c:#008472">速度</span><span style="--c:#8c51ae">偏差</span>
        <span style="--c:#bb3529">异常</span>
      </div>
      <div id="ss-chart" role="img" aria-label="指令与实测脉冲、速度及跟随偏差趋势图"></div>
    </div>
  </div>
</section>`;

const fmt = v => Number.isFinite(v) ? Math.round(v) : '—';
const $ = id => document.getElementById('ss-'+id);
const full = v => v ?? Array(6).fill(null);
function download(data) {
  const title = ['time_s','period_ms','phase','command_time_s','speed_limit_ticks_s',
    ...['actual','command','goal','error','ticks_per_s'].flatMap(key => axes.map(i => key+'_J'+(i+1)))];
  const rows = data.map(r => [r.t, (1000*r.dt).toFixed(1),r.phase,r.sent,r.speed,...r.pos,...full(r.cmd),
    ...full(r.goal),...r.error,...r.velocity.map(v=>v==null?'':v.toFixed(2))]);
  const file = new Blob(['\ufeff',[title,...rows].map(row=>row.join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const a = document.createElement('a');
  a.href=URL.createObjectURL(file);
  a.download='NexArm-servo-'+Date.now()+'.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

function draw(plot, data, seconds, i, events) {
  if (!data.length) { plot.clear(); return; }
  const last = data.at(-1).t;
  const axis = gridIndex => ({type:'value', gridIndex, min:-seconds, max:0, splitNumber:5,
    axisLabel:{show:gridIndex===1, fontSize:10,formatter:v => v+' s'},
    splitLine:{lineStyle:{color:'#e5ecf2'}},axisLine:{onZero:false}});
  const value = (name,gridIndex,position='left') => ({type:'value',name,gridIndex,position,
    scale:true,minInterval:1,splitNumber:3,nameGap:7,axisLabel:{fontSize:10},nameTextStyle:{fontSize:11},
    splitLine:{show:position!=='right',lineStyle:{color:'#e5ecf2'}}});
  function line(name, key, color, xAxisIndex=0, yAxisIndex=0) {
    const pairs=[];
    for(const r of data) {
      if(r.gap) pairs.push([r.t-last-.001,null]);
      pairs.push([r.t-last,r[key]?.[i] == null ? null : Math.round(r[key][i]*10)/10]);
    }
    return {type:'line',name,data:pairs,xAxisIndex,yAxisIndex,showSymbol:false,smooth:false,
      itemStyle:{color},lineStyle:{width:1.7,color,type:key==='cmd'?'dashed':'solid'}};
  }
  plot.setOption({animation:false,tooltip:{trigger:'axis',confine:true,renderMode:'richText',
      axisPointer:{type:'line',label:{formatter:p=>p.value.toFixed(2)+' s'}}},
    axisPointer:{link:[{xAxisIndex:'all'}]},grid:[{top:25,height:'34%',left:54,right:50},{top:'60%',bottom:26,left:54,right:50}],
    xAxis:[axis(0),axis(1)],yAxis:[value('脉冲',0),value('计数/s',1),value('偏差',1,'right')],
    series:[line('实测','pos','#116ba1'),line('指令','cmd','#de7622'),line('速度','velocity','#008472',1,1),
      line('偏差','error','#8c51ae',1,2),{name:'异常',type:'scatter',symbolSize:9,itemStyle:{color:'#bb3529'},
      data:events.map(([t,y,name])=>({name,value:[t-last,y]}))}]}, {lazyUpdate:true});
}

export function mountScope() {
  const history=[], root=document.getElementById('servo-scope'), rows=[...root.querySelectorAll('tbody tr')];
  let plot, axis=0, frozen=null, shown=[], state={}, delayed=true, lastPaint=-1;
  function paint(force=false) {
    if (!root.clientWidth) return;
    if (!force && performance.now()-lastPaint<175) return;
    lastPaint=performance.now();
    const {servo_scope:scope,fastrua_drive_status:drive} = state;
    const live = !delayed && state.connected && scope?.samples?.length && scope.age_ms<350;
    const stream = frozen || history;
    const seconds = Number($('range').value), end = stream.at(-1)?.t || 0;
    shown=stream.filter(r=>r.t>=end-seconds);
    const last=shown.at(-1), gaps=shown.filter(r=>r.gap).length;
    const readable=(live || frozen) && last;
    $('live').textContent=delayed?'连接延迟':!state.connected?'反馈中断':!scope?'等待驱动更新':
        !live?'等待采样':frozen?'显示已冻结':'实时 · '+state.hz+' Hz';
    $('live').className=!live?'ss-alert':frozen?'ss-still':'';
    $('state').textContent=live ? ('反馈延迟 '+scope.age_ms+' ms  ·  '+(phases[last?.phase] || '等待')+(last?.speed?'  ·  限速 '+last.speed+' 计数/s':'')):'仅显示已有记录';
    $('save').disabled=!shown.length;
    $('axis').textContent='J'+(axis+1);
    const voltage = drive?.board_voltage_v;
    $('meta').textContent=(live?'平滑加减速  ·  ':'')+
      (voltage==null?'主板电压 —':'主板 '+voltage.toFixed(2)+' V（'+fmt(drive.board_voltage_age_s)+' 秒前）')+
      '  ·  '+shown.length+' 帧  ·  采样间断 '+gaps+' 次';
    const stats=axes.map(i=>diagnose(shown,i));
    rows.forEach((row,i)=>{
      const cells=row.cells, stat=stats[i], torque=state.torque?.[i];
      row.classList.toggle('ss-current',axis===i);
      cells[0].firstChild.setAttribute('aria-pressed',axis===i);
      const fields=[!live||frozen||torque==null?'—':torque?'开':'关',fmt(last?.goal?.[i]),fmt(last?.cmd?.[i]),
        fmt(last?.pos[i]),fmt(last?.error[i]),fmt(last?.velocity[i]),
        stat.kind || (gaps?'采样间断':shown.length<4?'采样中':stat.tracking?'未见异常':'静止')];
      fields.forEach((f,j)=>{cells[j+1].textContent=readable?f:'—';});
      cells[7].className=readable && stat.kind ? 'ss-alert':'';
    });
    const a=stats[axis];
    $('summary').textContent='J'+(axis+1)+'  ·  峰值跟随偏差 '+(a.tracking?fmt(a.peak):'—')+
      '  ·  疑似抖动 '+a.suspected+' 次  ·  跟随停顿 '+a.pauses+' 次';
    if (!plot) plot=init($('chart'),null,{renderer:'svg'});
    draw(plot,shown,seconds,axis,a.events);
  }
  rows.forEach((row,i)=>row.addEventListener('click',()=>{axis=i;paint(true);}));
  $('range').onchange=()=>paint(true);
  $('freeze').onclick=()=>{
    frozen=frozen?null:history.slice();
    $('freeze').textContent=frozen?'恢复实时':'冻结画面';
    paint(true);
  };
  $('save').onclick=()=>download(shown);
  new ResizeObserver(()=>{if (root.clientWidth) { plot?.resize(); paint(true); }}).observe($('chart'));
  return (current,stale)=>{
    state=current; delayed=stale;
    const batch=state.servo_scope?.samples;
    if (batch?.length && batch.at(-1)[0]<history.at(-1)?.t) history.length=0;
    if (!stale && state.connected) ingest(history,batch);
    paint();
  };
}
