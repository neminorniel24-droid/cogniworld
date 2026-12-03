const el = id => document.getElementById(id);
const grid = el('grid');
const ctx = grid.getContext('2d');
const field = el('field');
const format = value => Number.isFinite(value) ? Number(value.toPrecision(5)).toString() : '—';
const palettes = {
  water:[[17,47,64],[53,140,153],[207,236,219]],
  vegetation:[[49,54,31],[108,139,67],[222,231,154]],
  heat:[[45,58,96],[177,113,83],[253,223,148]],
  cloud:[[49,63,78],[134,157,171],[246,245,230]],
};
function paletteFor(layer) {
  if(layer==='temperature') return palettes.heat;
  if(layer==='vegetation'||layer==='food') return palettes.vegetation;
  if(layer==='cloud') return palettes.cloud;
  return palettes.water;
}
let frame, point, history = [], frozen = false, timer, generation = 0;

function inspect() {
  const trend = el('trend');
  const pen = trend.getContext('2d');
  pen.clearRect(0, 0, trend.width, trend.height);
  if (!frame || !point) return;
  const {x,y} = point;
  const {size, values, step} = frame;
  const value = values[y * size + x];
  Object.assign(el('pin').style, {display:'block',left:((x+.5)/size*100)+'%',top:((y+.5)/size*100)+'%'});
  el('tile').textContent = 'Column ' + x + ' · Row ' + y;
  el('value').textContent = format(value);
  if (history.at(-1)?.step === step) history.pop();
  history.push({step,value});
  if (history.length > 60) history.shift();
  const finite = history.map(sample => sample.value).filter(Number.isFinite);
  const lo = Math.min(...finite), hi = Math.max(...finite);
  pen.strokeStyle = '#327257';
  pen.beginPath();
  let connected = false;
  history.forEach((sample,i) => {
    if (!Number.isFinite(sample.value)) { connected = false; return; }
    const px = i * (trend.width-2) / Math.max(1,history.length-1) + 1;
    const py = hi === lo ? 36 : 68 - 64*(sample.value-lo)/(hi-lo);
    if (connected) pen.lineTo(px,py); else pen.moveTo(px,py);
    pen.fillStyle = pen.strokeStyle;
    pen.fillRect(px-1,py-1,2,2);
    connected = true;
  });
  pen.stroke();
}

function render() {
  const {size,values} = frame;
  const stops=paletteFor(field.value);
  document.querySelector('.scale').style.background='linear-gradient(90deg,'+stops.map(c=>'rgb('+c.join(',')+')').join(',')+')';
  if (grid.width !== size) grid.width = grid.height = size;
  let lo = Infinity, hi = -Infinity;
  for (const v of values) if (Number.isFinite(v)) { lo = Math.min(lo,v); hi = Math.max(hi,v); }
  const image = ctx.createImageData(size,size);
  values.forEach((v,i) => {
    const t = hi === lo ? 1 : (v-lo)/(hi-lo)*2;
    const j = t >= 1 ? 1 : 0;
    for (let c=0;c<3;c++) image.data[i*4+c] = Number.isFinite(v)
      ? stops[j][c]+(stops[j+1][c]-stops[j][c])*(t-j) : 115;
    image.data[i*4+3] = 255;
  });
  ctx.putImageData(image,0,0);
  el('low').textContent = format(lo);
  el('high').textContent = format(hi);
  inspect();
}

async function refresh(id) {
  try {
    const response = await fetch('/environment/'+field.value, {cache:'no-store'});
    if (!response.ok) throw new Error(response.status===503 ? 'World is starting' : 'Layer unavailable ('+response.status+')');
    const size = Number(response.headers.get('X-World-Size'));
    const step = Number(response.headers.get('X-World-Step'));
    const values = new Float32Array(await response.arrayBuffer());
    if (!Number.isInteger(size) || size<1 || values.length !== size*size) throw new Error('Incomplete map');
    if (id !== generation) return;
    if (frame && (frame.size !== size || frame.step > step)) { history=[]; point=null; el('pin').style.display='none'; el('value').textContent='—'; }
    frame = {size, step, values};
    render();
    el('status').textContent = 'World step '+step;
  } catch (error) {
    if (id === generation) el('status').textContent = error.message+' · retrying';
  } finally {
    if (id === generation && !frozen) timer=setTimeout(()=>refresh(id),1000);
  }
}

function select(x,y) {
  if (!frame) return;
  const clamp = v => Math.max(0,Math.min(frame.size-1,v));
  const next = {x:clamp(x),y:clamp(y)};
  if (point?.x !== next.x || point?.y !== next.y) history=[];
  point=next;
  inspect();
}
grid.onclick = event => {
  if (!frame) return;
  const r=grid.getBoundingClientRect();
  select(Math.floor((event.clientX-r.left)*frame.size/r.width),Math.floor((event.clientY-r.top)*frame.size/r.height));
};
grid.onkeydown = event => {
  const move={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
  if (!frame || !move) return;
  event.preventDefault();
  const center=Math.floor(frame.size/2);
  select((point?.x??center)+move[0],(point?.y??center)+move[1]);
};
field.onchange = () => {
  clearTimeout(timer);
  history=[]; frame=null;
  ctx.clearRect(0,0,grid.width,grid.height);
  for(const id of ['value','low','high']) el(id).textContent='—';
  el('trend').getContext('2d').clearRect(0,0,320,72);
  el('status').textContent='Loading layer…';
  refresh(++generation);
};
el('freeze').onclick = () => {
  frozen=!frozen;
  el('freeze').setAttribute('aria-pressed',String(frozen));
  clearTimeout(timer);
  generation++;
  el('freeze').textContent=frozen?'Resume updates':'Freeze view';
  if (frozen) el('status').textContent='View frozen'+(frame?' · step '+frame.step:'');
  else refresh(generation);
};
refresh(generation);
