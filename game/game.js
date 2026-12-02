'use strict';
/* Sunset Sprint GP — a pseudo-3D sunset racer.
   Canvas road renderer: the track is a loop of short segments, each with a
   curve and a height. The camera projects segments ahead of the car and
   paints them back-to-front, so hills and bends read as real 3D space. */

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = canvas.width, H = canvas.height;

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') || '';
let seed = (parseInt(params.get('seed') || '7', 10) || 7) >>> 0;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
function randInt(a, b) { return a + Math.floor(rnd() * (b - a + 1)); }
function choice(arr) { return arr[Math.floor(rnd() * arr.length)]; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function overlap(x1, w1, x2, w2, pct) {
  const h1 = w1 * pct / 2, h2 = w2 * pct / 2;
  return !(x1 + h1 < x2 - h2 || x1 - h1 > x2 + h2);
}

/* ---------- track ---------- */
const SEG_LEN = 200;            // world units per segment
const ROAD_W = 2100;            // road half-width in world units
const CAM_H = 1150;             // camera height
const CAM_DEPTH = 0.84;         // projection depth
const DRAW_DIST = 140;          // segments painted per frame
const PLAYER_Z = CAM_H * CAM_DEPTH;
const MAX_SPEED = SEG_LEN * 60; // 12000 units/s
const TOTAL_LAPS = 3;

const segments = [];
let trackLength = 0;

function lastY() { return segments.length === 0 ? 0 : segments[segments.length - 1].p2.world.y; }
function addSegment(curve, y) {
  const n = segments.length;
  segments.push({
    index: n,
    curve: curve,
    p1: { world: { y: lastY(), z: n * SEG_LEN }, camera: {}, screen: {} },
    p2: { world: { y: y, z: (n + 1) * SEG_LEN }, camera: {}, screen: {} },
    sprites: [], cars: [], fog: 0, clip: 0,
    color: Math.floor(n / 3) % 2 ? 'dark' : 'light',
  });
}
function addRoad(enter, hold, leave, curve, dy) {
  const startY = lastY();
  const endY = startY + dy * SEG_LEN;
  const total = enter + hold + leave;
  for (let n = 0; n < enter; n++) addSegment(lerp(0, curve, n / enter), lerp(startY, endY, n / total));
  for (let n = 0; n < hold; n++) addSegment(curve, lerp(startY, endY, (enter + n) / total));
  for (let n = 0; n < leave; n++) addSegment(lerp(curve, 0, n / leave), lerp(startY, endY, (enter + hold + n) / total));
}
function addSprite(segIndex, kind, offset) {
  segments[segIndex].sprites.push({ kind: kind, offset: offset });
}
function buildTrack() {
  segments.length = 0;
  addRoad(25, 25, 25, 0, 0);            // start straight
  addRoad(40, 40, 40, 2, 12);           // gentle right climb
  addRoad(30, 30, 30, -3, -6);          // left dip
  addRoad(50, 50, 50, 4, 20);           // big right over the ridge
  addRoad(35, 35, 35, -2, -14);         // downhill left
  addRoad(45, 45, 45, 5, 8);            // fast right sweeper
  addRoad(30, 30, 30, -4, 16);          // left climb
  addRoad(40, 40, 40, 1, -22);          // long fall to the coast
  addRoad(35, 35, 35, -5, 4);           // tight left
  addRoad(45, 45, 45, 3, 10);           // right rise
  addRoad(30, 30, 30, -2, -10);         // settling left
  addRoad(25, 25, 25, 0, 0);            // home straight
  trackLength = segments.length * SEG_LEN;
  // roadside dressing: palms, signs, rocks, lamps, billboards
  for (let n = 10; n < segments.length; n += randInt(2, 5)) {
    const kind = choice(['palm', 'palm', 'sign', 'rock', 'lamp', 'bush']);
    addSprite(n, kind, (rnd() < 0.5 ? -1 : 1) * (1.6 + rnd() * 2.2));
  }
  for (let n = 60; n < segments.length; n += 140) addSprite(n, 'board', -2.4);
  for (let n = 130; n < segments.length; n += 170) addSprite(n, 'board', 2.4);
  // start/finish gantry colours
  for (let n = 0; n < 6; n++) segments[n].color = 'start';
}
function findSegment(z) {
  return segments[Math.floor(z / SEG_LEN) % segments.length];
}

/* ---------- traffic ---------- */
const CAR_COLORS = ['#4fc3f7', '#aed581', '#f06292', '#ffd54f', '#ba68c8', '#e0e0e0'];
const traffic = [];
function resetTraffic() {
  traffic.length = 0;
  for (let n = 0; n < 26; n++) {
    const seg = randInt(30, segments.length - 5);
    traffic.push({
      offset: (rnd() * 1.4 - 0.7),
      z: seg * SEG_LEN + rnd() * SEG_LEN,
      speed: MAX_SPEED * (0.28 + rnd() * 0.22),
      color: choice(CAR_COLORS),
      w: 0.55,
    });
  }
}

/* ---------- state ---------- */
const player = { x: 0, z: 0, speed: 0, steer: 0, nitro: 1, offroad: false };
let state = 'title';            // title | countdown | racing | finished
let countdown = 0, raceTime = 0, lapTime = 0, bestLap = 0, lap = 1;
let lapTimes = [], lastZ = 0, skyOffset = 0, hillOffset = 0, shake = 0;
const keys = {};
let mouseSteer = 0, mouseGas = false;

function fmtTime(t) {
  if (!t || t <= 0) return '--:--.-';
  const m = Math.floor(t / 60), s = t - m * 60;
  return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
}
function resetRace() {
  player.x = 0; player.z = 0; player.speed = 0; player.nitro = 1;
  raceTime = 0; lapTime = 0; bestLap = 0; lap = 1; lapTimes = []; lastZ = 0;
  resetTraffic();
}
function startRace() { resetRace(); state = 'countdown'; countdown = 3.2; }

/* ---------- projection & painting ---------- */
function project(p, camX, camY, camZ) {
  p.camera.x = (p.world.x || 0) - camX;
  p.camera.y = p.world.y - camY;
  p.camera.z = p.world.z - camZ;
  p.screen.scale = CAM_DEPTH / Math.max(1, p.camera.z);
  p.screen.x = Math.round(W / 2 + p.screen.scale * p.camera.x * W / 2);
  p.screen.y = Math.round(H / 2 - p.screen.scale * p.camera.y * H / 2);
  p.screen.w = Math.round(p.screen.scale * ROAD_W * W / 2);
}
function poly(x1, y1, x2, y2, x3, y3, x4, y4, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x3, y3); ctx.lineTo(x4, y4);
  ctx.closePath(); ctx.fill();
}
const PAL = {
  light: { road: '#6b6570', grass: '#c96f4a', rumble: '#f5eedd', lane: '#ffd98a' },
  dark:  { road: '#605a66', grass: '#bd6543', rumble: '#e4572e', lane: null },
  start: { road: '#6b6570', grass: '#c96f4a', rumble: '#222222', lane: '#ffffff' },
};
function drawSegment(seg, x1, y1, w1, x2, y2, w2) {
  const c = PAL[seg.color];
  ctx.fillStyle = c.grass; ctx.fillRect(0, y2, W, y1 - y2);
  const r1 = w1 / 6, r2 = w2 / 6;
  poly(x1 - w1 - r1, y1, x1 - w1, y1, x2 - w2, y2, x2 - w2 - r2, y2, c.rumble);
  poly(x1 + w1 + r1, y1, x1 + w1, y1, x2 + w2, y2, x2 + w2 + r2, y2, c.rumble);
  poly(x1 - w1, y1, x1 + w1, y1, x2 + w2, y2, x2 - w2, y2, c.road);
  if (c.lane) {
    const l1 = w1 / 32, l2 = w2 / 32;
    poly(x1 - l1, y1, x1 + l1, y1, x2 + l2, y2, x2 - l2, y2, c.lane);
  }
  if (seg.color === 'start') { // checkered finish strip
    const sq = w1 / 8;
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 ? '#f5eedd' : '#222222';
      ctx.fillRect(x1 - w1 + i * sq, y2, sq, Math.max(2, y1 - y2));
    }
  }
}
function drawSky() {
  const g = ctx.createLinearGradient(0, 0, 0, H * 0.62);
  g.addColorStop(0, '#3b2d5c'); g.addColorStop(0.45, '#a44a6e');
  g.addColorStop(0.78, '#e97b4f'); g.addColorStop(1, '#f7b267');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // sun
  const sunX = W * 0.72 - skyOffset * 12, sunY = H * 0.34;
  const sg = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 90);
  sg.addColorStop(0, 'rgba(255,230,160,0.95)'); sg.addColorStop(0.35, 'rgba(255,190,110,0.55)');
  sg.addColorStop(1, 'rgba(255,160,90,0)');
  ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(sunX, sunY, 90, 0, 7); ctx.fill();
  ctx.fillStyle = '#ffe9a8'; ctx.beginPath(); ctx.arc(sunX, sunY, 30, 0, 7); ctx.fill();
  // far mountains, two parallax ridges
  ridge(H * 0.52, 46, '#5c3a5e', skyOffset * 30);
  ridge(H * 0.58, 30, '#7a4460', hillOffset * 55);
}
function ridge(baseY, amp, color, off) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, baseY);
  for (let x = 0; x <= W; x += 16) {
    const y = baseY - Math.abs(Math.sin((x + off) * 0.011)) * amp - Math.sin((x + off) * 0.003) * amp * 0.4;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(W, baseY); ctx.closePath(); ctx.fill();
}
function drawSprite(kind, sx, sy, scale) {
  const s = scale * W * 2.2;
  if (s < 2) return;
  ctx.save(); ctx.translate(sx, sy);
  if (kind === 'palm') {
    ctx.strokeStyle = '#5d4037'; ctx.lineWidth = Math.max(1, s * 0.05);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(s * 0.08, -s * 0.5, s * 0.22, -s * 0.85); ctx.stroke();
    ctx.strokeStyle = '#2e7d4f'; ctx.lineWidth = Math.max(1, s * 0.045);
    for (let i = 0; i < 5; i++) {
      const a = -0.4 - i * 0.5;
      ctx.beginPath(); ctx.moveTo(s * 0.22, -s * 0.85);
      ctx.quadraticCurveTo(s * 0.22 + Math.cos(a) * s * 0.4, -s * 0.85 + Math.sin(a) * s * 0.3 - s * 0.12,
        s * 0.22 + Math.cos(a) * s * 0.62, -s * 0.85 + Math.sin(a) * s * 0.3 + s * 0.16);
      ctx.stroke();
    }
  } else if (kind === 'sign') {
    ctx.fillStyle = '#8d6e63'; ctx.fillRect(-s * 0.02, -s * 0.55, s * 0.04, s * 0.55);
    ctx.fillStyle = '#ffd54f'; ctx.fillRect(-s * 0.22, -s * 0.8, s * 0.44, s * 0.26);
    ctx.fillStyle = '#333'; ctx.font = 'bold ' + Math.max(6, s * 0.16) + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.fillText('>', 0, -s * 0.6);
  } else if (kind === 'board') {
    ctx.fillStyle = '#4a3870'; ctx.fillRect(-s * 0.03, -s * 0.5, s * 0.06, s * 0.5);
    ctx.fillStyle = '#f5eedd'; ctx.fillRect(-s * 0.5, -s * 1.05, s, s * 0.55);
    ctx.fillStyle = '#e4572e'; ctx.font = 'bold ' + Math.max(6, s * 0.22) + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.fillText('SUNSET GP', 0, -s * 0.68);
  } else if (kind === 'lamp') {
    ctx.strokeStyle = '#37474f'; ctx.lineWidth = Math.max(1, s * 0.035);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -s * 0.8); ctx.lineTo(s * 0.18, -s * 0.8); ctx.stroke();
    ctx.fillStyle = '#ffe9a8'; ctx.beginPath(); ctx.arc(s * 0.2, -s * 0.78, Math.max(1.5, s * 0.05), 0, 7); ctx.fill();
  } else if (kind === 'rock') {
    ctx.fillStyle = '#8a7f8d';
    ctx.beginPath(); ctx.moveTo(-s * 0.3, 0); ctx.lineTo(-s * 0.12, -s * 0.3);
    ctx.lineTo(s * 0.14, -s * 0.38); ctx.lineTo(s * 0.32, 0); ctx.closePath(); ctx.fill();
  } else { // bush
    ctx.fillStyle = '#3f7d4e';
    ctx.beginPath(); ctx.arc(0, -s * 0.12, s * 0.2, 0, 7); ctx.arc(s * 0.18, -s * 0.08, s * 0.14, 0, 7); ctx.fill();
  }
  ctx.restore();
}
function drawCarShape(x, y, w, color, isPlayer, steer) {
  const h = w * 0.52;
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(0, h * 0.08, w * 0.52, h * 0.14, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#1b1b22'; // wheels
  ctx.fillRect(-w * 0.5, -h * 0.32, w * 0.16, h * 0.34);
  ctx.fillRect(w * 0.34, -h * 0.32, w * 0.16, h * 0.34);
  ctx.fillStyle = color; // body
  ctx.beginPath();
  ctx.moveTo(-w * 0.5, -h * 0.1); ctx.lineTo(-w * 0.46, -h * 0.55);
  ctx.lineTo(-w * 0.3, -h * 0.78); ctx.lineTo(w * 0.3, -h * 0.78);
  ctx.lineTo(w * 0.46, -h * 0.55); ctx.lineTo(w * 0.5, -h * 0.1);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#263238'; // rear window
  ctx.fillRect(-w * 0.28, -h * 0.74, w * 0.56, h * 0.2);
  ctx.fillStyle = '#ff5252'; // tail lights
  ctx.fillRect(-w * 0.44, -h * 0.42, w * 0.2, h * 0.12);
  ctx.fillRect(w * 0.24, -h * 0.42, w * 0.2, h * 0.12);
  ctx.fillStyle = '#37474f'; // spoiler
  ctx.fillRect(-w * 0.52, -h * 0.92, w * 1.04, h * 0.09);
  if (isPlayer) {
    ctx.fillStyle = '#f5eedd'; ctx.font = 'bold ' + Math.max(8, w * 0.16) + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.fillText('7', 0, -h * 0.18);
    if (keys[' '] && player.nitro > 0 && state === 'racing') { // nitro flame
      ctx.fillStyle = 'rgba(90,200,255,0.85)';
      ctx.beginPath(); ctx.moveTo(-w * 0.14, 0); ctx.lineTo(0, h * 0.5); ctx.lineTo(w * 0.14, 0);
      ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}
function render() {
  drawSky();
  for (const seg of segments) seg.cars.length = 0;
  for (const car of traffic) findSegment(car.z).cars.push(car);
  const baseSeg = findSegment(player.z);
  const basePct = (player.z % SEG_LEN) / SEG_LEN;
  const playerSeg = findSegment(player.z + PLAYER_Z);
  const playerPct = ((player.z + PLAYER_Z) % SEG_LEN) / SEG_LEN;
  const playerY = lerp(playerSeg.p1.world.y, playerSeg.p2.world.y, playerPct);
  const maxY = H;
  let x = 0, dx = -(baseSeg.curve * basePct);
  const drawn = [];
  for (let n = 0; n < DRAW_DIST; n++) {
    const seg = segments[(baseSeg.index + n) % segments.length];
    seg.looped = seg.index < baseSeg.index;
    seg.fog = Math.pow(n / DRAW_DIST, 2) * 0.85;
    seg.clip = maxY;
    const camZ = player.z - (seg.looped ? trackLength : 0);
    project(seg.p1, player.x * ROAD_W - x, playerY + CAM_H, camZ);
    project(seg.p2, player.x * ROAD_W - x - dx, playerY + CAM_H, camZ);
    x += dx; dx += seg.curve;
    seg.p1.screen.x += Math.round(shake * (rnd() - 0.5) * 4);
    if (seg.p1.camera.z <= CAM_DEPTH || seg.p2.screen.y >= seg.p1.screen.y || seg.p2.screen.y >= maxY) continue;
    drawSegment(seg, seg.p1.screen.x, seg.p1.screen.y, seg.p1.screen.w, seg.p2.screen.x, seg.p2.screen.y, seg.p2.screen.w);
    drawn.push(seg);
  }
  // sprites & traffic, far to near
  for (let n = drawn.length - 1; n >= 0; n--) {
    const seg = drawn[n];
    for (const sp of seg.sprites) {
      const sx = seg.p1.screen.x + seg.p1.screen.scale * sp.offset * ROAD_W * W / 2;
      drawSprite(sp.kind, sx, seg.p1.screen.y, seg.p1.screen.scale);
    }
    for (const car of seg.cars) {
      const scale = seg.p1.screen.scale;
      const sx = seg.p1.screen.x + scale * car.offset * ROAD_W * W / 2;
      const sy = seg.p1.screen.y;
      if (sy < seg.clip + 4) drawCarShape(sx, sy, seg.p1.screen.w * 0.4, car.color, false, 0);
    }
    if (seg.fog > 0.02) {
      ctx.fillStyle = 'rgba(247,178,103,' + (seg.fog * 0.5).toFixed(3) + ')';
      ctx.fillRect(0, seg.p2.screen.y, W, seg.p1.screen.y - seg.p2.screen.y);
    }
  }
  // player car
  const speedPct = player.speed / MAX_SPEED;
  const carW = W * 0.17;
  const carX = W / 2 + player.steer * W * 0.012;
  const carY = H - 26 - Math.sin(raceTime * 30) * speedPct * 2;
  drawCarShape(carX, carY, carW, '#e4572e', true, player.steer);
  drawHUD();
}

/* ---------- HUD & screens ---------- */
function panel(x, y, w, h) {
  ctx.fillStyle = 'rgba(20,14,32,0.62)';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill();
  ctx.strokeStyle = 'rgba(255,217,138,0.35)'; ctx.stroke();
}
function text(str, x, y, size, color, align, bold) {
  ctx.fillStyle = color; ctx.textAlign = align || 'left';
  ctx.font = (bold ? '700 ' : '') + size + 'px "Segoe UI", sans-serif';
  ctx.fillText(str, x, y);
}
function drawHUD() {
  const kmh = Math.round(player.speed / MAX_SPEED * 212);
  panel(16, 14, 210, 86);
  text('LAP ' + Math.min(lap, TOTAL_LAPS) + ' / ' + TOTAL_LAPS, 30, 42, 24, '#ffd98a', 'left', true);
  text('TIME  ' + fmtTime(raceTime), 30, 68, 16, '#f5eedd');
  text('BEST  ' + fmtTime(bestLap), 30, 90, 16, '#cfc4e8');
  panel(W - 226, 14, 210, 86);
  text(kmh + '', W - 96, 58, 40, '#ffffff', 'right', true);
  text('km/h', W - 88, 58, 15, '#cfc4e8', 'left');
  // nitro bar
  ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(W - 206, 72, 170, 10);
  ctx.fillStyle = '#5ac8ff'; ctx.fillRect(W - 206, 72, 170 * player.nitro, 10);
  text('NITRO', W - 206, 68, 10, '#9fd8ff');
  // lap progress
  const prog = ((player.z % trackLength) / trackLength);
  ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(W / 2 - 160, 22, 320, 8);
  ctx.fillStyle = '#ff8c42'; ctx.fillRect(W / 2 - 160, 22, 320 * prog, 8);
  text('TRACK', W / 2, 48, 11, '#cfc4e8', 'center');
  if (player.offroad && state === 'racing') text('OFF ROAD!', W / 2, 84, 20, '#ff8a80', 'center', true);
  if (state === 'title') {
    panel(W / 2 - 300, H / 2 - 150, 600, 270);
    text('SUNSET SPRINT GP', W / 2, H / 2 - 92, 46, '#ffd98a', 'center', true);
    text('Three laps along the sunset coast. Overtake traffic,', W / 2, H / 2 - 52, 18, '#f5eedd', 'center');
    text('use nitro on the straights, beat your best lap.', W / 2, H / 2 - 26, 18, '#f5eedd', 'center');
    text('Arrow keys / WASD to drive  ·  Space for nitro', W / 2, H / 2 + 12, 16, '#cfc4e8', 'center');
    text('Press ENTER or click Start race', W / 2, H / 2 + 52, 20, '#ff8c42', 'center', true);
  } else if (state === 'countdown') {
    const n = Math.ceil(countdown);
    text(countdown > 0.2 ? String(n) : 'GO!', W / 2, H / 2 - 40, 92, '#ffd98a', 'center', true);
  } else if (state === 'finished') {
    panel(W / 2 - 290, H / 2 - 170, 580, 300);
    text('FINISH!', W / 2, H / 2 - 108, 44, '#ffd98a', 'center', true);
    text('Total time   ' + fmtTime(raceTime), W / 2, H / 2 - 58, 22, '#f5eedd', 'center', true);
    lapTimes.forEach(function (t, i) {
      text('Lap ' + (i + 1) + '   ' + fmtTime(t), W / 2, H / 2 - 22 + i * 28, 18, '#cfc4e8', 'center');
    });
    text('Best lap   ' + fmtTime(bestLap), W / 2, H / 2 + 72, 20, '#ff8c42', 'center', true);
    text('Press R to race again', W / 2, H / 2 + 108, 16, '#cfc4e8', 'center');
  }
}

/* ---------- update ---------- */
function update(dt) {
  const playerSeg = findSegment(player.z + PLAYER_Z);
  const speedPct = player.speed / MAX_SPEED;
  const startZ = player.z;
  // traffic
  for (const seg of segments) seg.cars.length = 0;
  for (const car of traffic) {
    car.z += car.speed * dt;
    if (car.z >= trackLength) car.z -= trackLength;
    findSegment(car.z).cars.push(car);
  }
  if (state === 'countdown') {
    countdown -= dt;
    if (countdown <= 0) state = 'racing';
    return;
  }
  if (state !== 'racing') return;
  raceTime += dt; lapTime += dt;
  const steerIn = (keys['arrowleft'] || keys['a'] ? -1 : 0) + (keys['arrowright'] || keys['d'] ? 1 : 0) + mouseSteer;
  player.steer = clamp(steerIn, -1, 1);
  const dx = dt * 2.1 * speedPct;
  player.x += player.steer * dx;
  player.x -= dx * speedPct * playerSeg.curve * 0.32; // centrifugal push
  const gas = keys['arrowup'] || keys['w'] || mouseGas;
  const brake = keys['arrowdown'] || keys['s'];
  const nitroOn = keys[' '] && player.nitro > 0 && gas;
  if (nitroOn) player.nitro = Math.max(0, player.nitro - dt * 0.35);
  else player.nitro = Math.min(1, player.nitro + dt * 0.06);
  const topSpeed = MAX_SPEED * (nitroOn ? 1.22 : 1);
  if (gas) player.speed += MAX_SPEED * 0.32 * dt;
  else player.speed -= MAX_SPEED * 0.18 * dt;
  if (brake) player.speed -= MAX_SPEED * 0.85 * dt;
  player.offroad = Math.abs(player.x) > 1;
  if (player.offroad && player.speed > MAX_SPEED * 0.3) player.speed -= MAX_SPEED * 0.9 * dt;
  player.speed = clamp(player.speed, 0, topSpeed);
  player.x = clamp(player.x, -2.4, 2.4);
  // traffic collisions
  for (const car of playerSeg.cars) {
    if (player.speed > car.speed && overlap(player.x, 0.5, car.offset, car.w, 0.8)) {
      player.speed = car.speed * 0.92; shake = 1;
    }
  }
  shake = Math.max(0, shake - dt * 3);
  player.z += player.speed * dt;
  skyOffset += playerSeg.curve * speedPct * dt * 0.6;
  hillOffset += playerSeg.curve * speedPct * dt * 1.1;
  // lap crossing
  if (player.z >= trackLength) {
    player.z -= trackLength;
    lapTimes.push(lapTime);
    if (!bestLap || lapTime < bestLap) bestLap = lapTime;
    lapTime = 0; lap++;
    if (lap > TOTAL_LAPS) { state = 'finished'; player.speed = 0; }
  }
  lastZ = startZ;
}

/* ---------- input ---------- */
addEventListener('keydown', function (e) {
  keys[e.key.toLowerCase()] = true;
  if (e.key === 'Enter' && state === 'title') startRace();
  if ((e.key === 'r' || e.key === 'R') && state !== 'title') startRace();
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
});
addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });
canvas.addEventListener('pointerdown', function (e) {
  const r = canvas.getBoundingClientRect();
  const px = (e.clientX - r.left) / r.width;
  mouseSteer = px < 0.42 ? -1 : px > 0.58 ? 1 : 0;
  mouseGas = true;
});
addEventListener('pointerup', function () { mouseSteer = 0; mouseGas = false; });
document.getElementById('startBtn').addEventListener('click', startRace);

/* ---------- boot & loop ---------- */
buildTrack();
resetRace();
if (SHOT === 'play') {           // deterministic mid-race frame for screenshots
  state = 'racing'; lap = 2; raceTime = 96.4; lapTime = 31.2; bestLap = 58.7;
  player.z = trackLength * 0.42; player.x = 0.25; player.speed = MAX_SPEED * 0.86;
  player.nitro = 0.62; player.steer = 0.4;
  const seg = findSegment(player.z + PLAYER_Z * 3);
  traffic[0].z = seg.index * SEG_LEN; traffic[0].offset = -0.35;
  traffic[1].z = (seg.index + 5) * SEG_LEN; traffic[1].offset = 0.3;
} else if (SHOT === 'end') {
  state = 'finished'; lap = TOTAL_LAPS; raceTime = 187.6; bestLap = 59.8;
  lapTimes = [63.4, 61.2, 63.0];
  player.z = trackLength * 0.02; player.speed = 0;
}
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!SHOT) update(dt);
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
