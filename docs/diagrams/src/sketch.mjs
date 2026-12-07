// A small hand-drawn diagram library: rough.js strokes, Patrick Hand text,
// and a font subset embedded in every SVG so it renders the same everywhere
// (GitHub shows SVGs as images, which can't load outside fonts).
import fs from 'node:fs';
import rough from 'roughjs';
import opentype from 'opentype.js';
import subsetFont from 'subset-font';

const FONT_FILE = new URL('./fonts/PatrickHand-Regular.latin.ttf', import.meta.url);
const FONT_FAMILY = 'Patrick Hand';
const FONT_STACK = `'${FONT_FAMILY}', 'Comic Sans MS', 'Segoe Print', cursive`;
const fontBytes = fs.readFileSync(FONT_FILE);
const font = opentype.parse(fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength));

export const ink = '#1e1e1e';
export const muted = '#5c636a';
export const paper = '#fffdf7';

// Fill and accent colors, after Excalidraw's palette.
export const colors = {
  blue: { fill: '#d0ebff', accent: '#1971c2' },
  green: { fill: '#d3f9d8', accent: '#2f9e44' },
  violet: { fill: '#e5dbff', accent: '#6741d9' },
  yellow: { fill: '#fff3bf', accent: '#e67700' },
  red: { fill: '#ffe3e3', accent: '#e03131' },
  orange: { fill: '#ffe8cc', accent: '#e8590c' },
  pink: { fill: '#ffdeeb', accent: '#c2255c' },
  teal: { fill: '#c3fae8', accent: '#0c8599' },
  gray: { fill: '#f1f3f5', accent: '#495057' },
  white: { fill: '#ffffff', accent: ink },
  none: { fill: 'none', accent: ink },
};

function color(name) {
  if (!name) return colors.white;
  if (typeof name === 'object') return name;
  const c = colors[name];
  if (!c) throw new Error(`unknown color ${name}`);
  return c;
}

// FNV-1a, so a shape keeps its wobble when unrelated shapes change.
function seedOf(...parts) {
  let h = 0x811c9dc5;
  for (const ch of parts.join('|')) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h % 2147483646) + 1;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const r1 = (n) => Math.round(n * 10) / 10;

export function textWidth(text, size) {
  return font.getAdvanceWidth(text, size);
}

class Shape {
  constructor(x, y, w, h) {
    Object.assign(this, { x, y, w, h });
  }
  get cx() { return this.x + this.w / 2; }
  get cy() { return this.y + this.h / 2; }
  get right() { return this.x + this.w; }
  get bottom() { return this.y + this.h; }
  // A point on one side; t runs from 0 to 1 along it (left to right, top to bottom).
  anchor(side, t = 0.5) {
    switch (side) {
      case 'top': return { x: this.x + this.w * t, y: this.y };
      case 'bottom': return { x: this.x + this.w * t, y: this.bottom };
      case 'left': return { x: this.x, y: this.y + this.h * t };
      case 'right': return { x: this.right, y: this.y + this.h * t };
      case 'center': return { x: this.cx, y: this.cy };
      default: throw new Error(`unknown side ${side}`);
    }
  }
}

// Ellipse anchors: the box anchor moved onto the cloud's outline.
class Cloud extends Shape {
  anchor(side, t = 0.5) {
    const p = super.anchor(side, t);
    if (side === 'center') return p;
    const rx = (this.w / 2) * 0.95;
    const ry = (this.h / 2) * 0.9;
    const dx = p.x - this.cx;
    const dy = p.y - this.cy;
    const k = 1 / Math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2);
    return { x: this.cx + dx * k, y: this.cy + dy * k };
  }
}

export class Diagram {
  constructor({ name, width, height, title, description }) {
    Object.assign(this, { name, width, height, title, description });
    this.gen = rough.generator();
    this.items = [];
    this.chars = new Set();
    this.warnings = [];
  }

  opts(kind, key, extra = {}) {
    return {
      seed: seedOf(this.name, kind, key),
      roughness: 1.1,
      bowing: 1,
      stroke: ink,
      strokeWidth: 1.6,
      fixedDecimalPlaceDigits: 1,
      fillWeight: 1.2,
      hachureGap: 7,
      ...extra,
    };
  }

  draw(drawable, extra = '') {
    // Built from the sets rather than toPaths(), which ignores
    // fixedDecimalPlaceDigits and drops the dash pattern.
    const o = drawable.options;
    const dash = o.strokeLineDash;
    for (const set of drawable.sets) {
      const d = this.gen.opsToPath(set, 1);
      let stroke = 'none';
      let width = 0;
      let fill = 'none';
      if (set.type === 'path') {
        stroke = o.stroke;
        width = o.strokeWidth;
      } else if (set.type === 'fillPath') {
        fill = o.fill || 'none';
      } else if (set.type === 'fillSketch') {
        stroke = o.fill || 'none';
        width = o.fillWeight < 0 ? o.strokeWidth / 2 : o.fillWeight;
      }
      if (stroke === 'none' && fill === 'none') continue;
      const dashAttr = dash && set.type === 'path' ? ` stroke-dasharray="${dash.join(' ')}"` : '';
      this.items.push(`<path d="${d.trim()}" stroke="${stroke}" stroke-width="${r1(width)}" fill="${fill}"${dashAttr}${extra}/>`);
    }
  }

  // text draws one or more lines ("\n") centered on (x, y) unless anchor says otherwise.
  text(x, y, text, { size = 18, anchor = 'middle', fill = ink, maxWidth, halo = false, lineHeight = 1.22, italic = false } = {}) {
    const lines = String(text).split('\n');
    for (const ch of lines.join('')) this.chars.add(ch);
    const lh = size * lineHeight;
    const y0 = y - ((lines.length - 1) * lh) / 2;
    const attrs = [
      `font-size="${size}"`,
      `text-anchor="${anchor}"`,
      `dominant-baseline="central"`,
      `fill="${fill}"`,
      italic ? `font-style="italic"` : '',
      halo ? `stroke="${paper}" stroke-width="5" stroke-linejoin="round" paint-order="stroke"` : '',
    ].filter(Boolean).join(' ');
    const spans = lines.map((line, i) => `<tspan x="${r1(x)}" y="${r1(y0 + i * lh)}">${esc(line.replace(/^ +/, (m) => '\u00a0'.repeat(m.length)))}</tspan>`).join('');
    this.items.push(`<text ${attrs}>${spans}</text>`);
    if (maxWidth) {
      for (const line of lines) {
        const w = textWidth(line, size);
        if (w > maxWidth + 0.5) this.warnings.push(`"${line}" is ${Math.round(w)}px wide, room for ${Math.round(maxWidth)}`);
      }
    }
    const widest = Math.max(...lines.map((l) => textWidth(l, size)));
    return { w: widest, h: lines.length * lh };
  }

  // box is a rounded rectangle with an optional title, subtitle and left-aligned items.
  box({ x, y, w, h, label, sub, items, color: c, fillStyle = 'solid', dashed = false, radius = 14, size = 20, subSize = 15, itemSize = 16, labelY, strokeWidth = 1.6, key }) {
    const col = color(c);
    const r = Math.min(radius, w / 2, h / 2);
    const path = `M${x + r},${y} L${x + w - r},${y} Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h} L${x + r},${y + h} Q${x},${y + h} ${x},${y + h - r} L${x},${y + r} Q${x},${y} ${x + r},${y} Z`;
    this.draw(this.gen.path(path, this.opts('box', key ?? `${x},${y},${w},${h},${label}`, {
      fill: col.fill === 'none' ? undefined : col.fill,
      fillStyle,
      strokeWidth,
      strokeLineDash: dashed ? [8, 7] : undefined,
      disableMultiStroke: dashed,
    })));
    const pad = 14;
    if (items) {
      let ty = labelY ?? y + 24;
      if (label) {
        this.text(x + w / 2, ty, label, { size, maxWidth: w - 2 * pad });
        ty += size * 0.62 + 8;
      }
      if (sub) {
        const t = this.text(x + w / 2, ty + subSize * 0.6, sub, { size: subSize, fill: muted, maxWidth: w - 2 * pad });
        ty += t.h + 4;
      }
      ty += itemSize * 0.75;
      for (const item of items) {
        const t = this.text(x + pad, ty, item, { size: itemSize, anchor: 'start', maxWidth: w - 2 * pad });
        ty += t.h + 2;
      }
      if (ty - itemSize * 0.6 > y + h + 1) this.warnings.push(`box "${label}" items overflow by ${Math.round(ty - itemSize * 0.6 - y - h)}px`);
    } else if (label) {
      const subH = sub ? String(sub).split('\n').length * subSize * 1.22 + 4 : 0;
      const labelH = String(label).split('\n').length * size * 1.22;
      const top = labelY ?? y + h / 2 - (labelH + subH) / 2 + labelH / 2;
      this.text(x + w / 2, top, label, { size, maxWidth: w - 2 * pad });
      if (sub) this.text(x + w / 2, top + labelH / 2 + 4 + subH / 2, sub, { size: subSize, fill: muted, maxWidth: w - 2 * pad });
    }
    return new Shape(x, y, w, h);
  }

  // group is a dashed container with its title on the top border.
  group({ x, y, w, h, label, color: c = 'none', size = 17, key, labelAlign = 'left' }) {
    const col = color(c);
    this.box({ x, y, w, h, color: col.fill === 'none' ? 'none' : c, fillStyle: 'solid', dashed: true, radius: 18, strokeWidth: 1.3, key: key ?? `group ${label}` });
    if (label) {
      const tw = textWidth(label, size) + 16;
      const lx = labelAlign === 'left' ? x + 22 : x + w / 2 - tw / 2;
      this.items.push(`<rect x="${r1(lx)}" y="${r1(y - size * 0.7)}" width="${r1(tw)}" height="${r1(size * 1.4)}" fill="${paper}"/>`);
      this.text(lx + tw / 2, y, label, { size, fill: muted });
    }
    return new Shape(x, y, w, h);
  }

  cylinder({ x, y, w, h, label, sub, color: c = 'yellow', size = 19, key }) {
    const col = color(c);
    const ry = Math.min(14, h / 6);
    const rx = w / 2;
    const k = key ?? `${x},${y},${label}`;
    const body = `M${x},${y + ry} L${x},${y + h - ry} A${rx},${ry} 0 0 0 ${x + w},${y + h - ry} L${x + w},${y + ry}`;
    this.draw(this.gen.path(`${body} A${rx},${ry} 0 0 0 ${x},${y + ry} Z`, this.opts('cyl', k, { fill: col.fill, fillStyle: 'solid', stroke: 'none' })));
    this.draw(this.gen.path(body, this.opts('cyl-body', k)));
    this.draw(this.gen.ellipse(x + rx, y + ry, w, ry * 2, this.opts('cyl-top', k, { fill: col.fill, fillStyle: 'solid' })));
    const shape = new Shape(x, y, w, h);
    if (label) {
      const cy = y + ry + (h - ry) / 2;
      if (sub) {
        this.text(x + w / 2, cy - 10, label, { size, maxWidth: w - 16 });
        this.text(x + w / 2, cy + 14, sub, { size: 14, fill: muted, maxWidth: w - 16 });
      } else {
        this.text(x + w / 2, cy, label, { size, maxWidth: w - 16 });
      }
    }
    return shape;
  }

  // cloud is a scalloped ellipse that fits in the box.
  cloud({ x, y, w, h, label, sub, color: c = 'violet', size = 22, bumps = 10, key }) {
    const col = color(c);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rx = (w / 2) * 0.84;
    const ry = (h / 2) * 0.76;
    const at = (a, k = 1) => [cx + rx * k * Math.cos(a), cy + ry * k * Math.sin(a)];
    const step = (2 * Math.PI) / bumps;
    let d = '';
    for (let i = 0; i < bumps; i++) {
      const a0 = -Math.PI / 2 + i * step;
      const [px, py] = at(a0);
      const [qx, qy] = at(a0 + step);
      const [mx, my] = at(a0 + step / 2, 1.3);
      d += `${i === 0 ? `M${px},${py}` : ''} Q${mx},${my} ${qx},${qy}`;
    }
    this.draw(this.gen.path(`${d} Z`, this.opts('cloud', key ?? `${x},${y},${label}`, { fill: col.fill, fillStyle: 'solid' })));
    if (label) this.text(x + w / 2, y + h / 2 - (sub ? 10 : 0), label, { size, maxWidth: w * 0.8 });
    if (sub) this.text(x + w / 2, y + h / 2 + 16, sub, { size: 15, fill: muted, maxWidth: w * 0.8 });
    return new Cloud(x, y, w, h);
  }

  // note is a sticky note with a folded corner.
  note({ x, y, w, h, text, color: c = 'yellow', size = 16, align = 'start', key }) {
    const col = color(c);
    const f = 16;
    const d = `M${x},${y} L${x + w - f},${y} L${x + w},${y + f} L${x + w},${y + h} L${x},${y + h} Z`;
    this.draw(this.gen.path(d, this.opts('note', key ?? `${x},${y},${text}`, { fill: col.fill, fillStyle: 'solid', strokeWidth: 1.2 })));
    this.draw(this.gen.linearPath([[x + w - f, y], [x + w - f, y + f], [x + w, y + f]], this.opts('note-fold', key ?? `${x},${y},${text}`, { strokeWidth: 1.2 })));
    if (align === 'middle') this.text(x + w / 2, y + h / 2, text, { size, maxWidth: w - 20 });
    else this.text(x + 12, y + h / 2, text, { size, anchor: 'start', maxWidth: w - 24 });
    return new Shape(x, y, w, h);
  }

  line(points, { color: c, width = 1.6, dashed = false, key, roughness } = {}) {
    const stroke = c ? (colors[c]?.accent ?? c) : ink;
    this.draw(this.gen.linearPath(points.map((p) => [p.x ?? p[0], p.y ?? p[1]]), this.opts('line', key ?? JSON.stringify(points), {
      stroke, strokeWidth: width, strokeLineDash: dashed ? [8, 7] : undefined, disableMultiStroke: dashed, roughness: roughness ?? 1,
    })));
  }

  // arrow connects two points or shapes. Shapes connect at the side facing
  // the other end unless fromSide/toSide say otherwise.
  arrow(from, to, { label, labelAt = 0.5, labelDx = 0, labelDy = -14, labelSize = 15, labelAnchor = 'middle', color: c, width = 1.7, dashed = false, head = 'end', fromSide, toSide, fromT = 0.5, toT = 0.5, via = [], bend = 0, gap = 5, key } = {}) {
    const stroke = c ? (colors[c]?.accent ?? c) : ink;
    const pick = (shape, other, side, t) => {
      if (!(shape instanceof Shape)) return shape;
      if (side) return shape.anchor(side, t);
      const o = other instanceof Shape ? { x: other.cx, y: other.cy } : other;
      const dx = o.x - shape.cx;
      const dy = o.y - shape.cy;
      if (Math.abs(dx) * shape.h > Math.abs(dy) * shape.w) return shape.anchor(dx > 0 ? 'right' : 'left', t);
      return shape.anchor(dy > 0 ? 'bottom' : 'top', t);
    };
    const firstTarget = via.length ? via[0] : to;
    const lastSource = via.length ? via[via.length - 1] : from;
    let a = pick(from, firstTarget, fromSide, fromT);
    let b = pick(to, lastSource, toSide, toT);
    let pts = [a, ...via, b].map((p) => ({ x: p.x ?? p[0], y: p.y ?? p[1] }));
    const shorten = (p, q, by) => {
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      return { x: p.x + ((q.x - p.x) / len) * by, y: p.y + ((q.y - p.y) / len) * by };
    };
    if (from instanceof Shape) pts[0] = shorten(pts[0], pts[1], gap);
    if (to instanceof Shape) pts[pts.length - 1] = shorten(pts[pts.length - 1], pts[pts.length - 2], gap);
    const k = key ?? `${JSON.stringify(pts)}${label ?? ''}`;
    let curve = pts;
    if (pts.length === 2 && bend) {
      const [p, q] = pts;
      const mx = (p.x + q.x) / 2;
      const my = (p.y + q.y) / 2;
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      curve = [p, { x: mx - ((q.y - p.y) / len) * bend, y: my + ((q.x - p.x) / len) * bend }, q];
    }
    const o = this.opts('arrow', k, { stroke, strokeWidth: width, strokeLineDash: dashed ? [9, 7] : undefined, disableMultiStroke: dashed, roughness: 0.9 });
    if (curve.length === 3 && bend) this.draw(this.gen.curve(curve.map((p) => [p.x, p.y]), o));
    else this.draw(this.gen.linearPath(curve.map((p) => [p.x, p.y]), o));
    const drawHead = (tip, prev, which) => {
      const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
      const len = 13;
      const spread = 0.46;
      const l = { x: tip.x - len * Math.cos(ang - spread), y: tip.y - len * Math.sin(ang - spread) };
      const r = { x: tip.x - len * Math.cos(ang + spread), y: tip.y - len * Math.sin(ang + spread) };
      this.draw(this.gen.linearPath([[l.x, l.y], [tip.x, tip.y], [r.x, r.y]], this.opts('head', `${k}${which}`, { stroke, strokeWidth: width, roughness: 0.6 })));
    };
    if (head === 'end' || head === 'both') drawHead(curve[curve.length - 1], curve[curve.length - 2], 'e');
    if (head === 'start' || head === 'both') drawHead(curve[0], curve[1], 's');
    if (label) {
      // Label position: along the polyline, by length.
      const segs = [];
      let total = 0;
      for (let i = 1; i < curve.length; i++) {
        const l = Math.hypot(curve[i].x - curve[i - 1].x, curve[i].y - curve[i - 1].y);
        segs.push(l);
        total += l;
      }
      let want = total * labelAt;
      let lp = curve[0];
      for (let i = 0; i < segs.length; i++) {
        if (want <= segs[i]) {
          const t = want / segs[i];
          lp = { x: curve[i].x + (curve[i + 1].x - curve[i].x) * t, y: curve[i].y + (curve[i + 1].y - curve[i].y) * t };
          break;
        }
        want -= segs[i];
        lp = curve[i + 1];
      }
      this.text(lp.x + labelDx, lp.y + labelDy, label, { size: labelSize, halo: true, fill: c ? stroke : ink, anchor: labelAnchor });
    }
    return { from: pts[0], to: pts[pts.length - 1] };
  }

  // browser draws a small browser window.
  browser({ x, y, w, h, label, key }) {
    const k = key ?? `${x},${y}`;
    this.box({ x, y, w, h, color: 'white', radius: 8, key: `${k}frame` });
    this.line([[x, y + 20], [x + w, y + 20]], { key: `${k}bar`, width: 1.3 });
    for (let i = 0; i < 3; i++) this.draw(this.gen.circle(x + 14 + i * 12, y + 10, 6, this.opts('dot', `${k}${i}`, { strokeWidth: 1 })));
    if (label) this.text(x + w / 2, y + 20 + (h - 20) / 2, label, { size: 17, maxWidth: w - 12 });
    return new Shape(x, y, w, h);
  }

  // vm draws a small microVM tile.
  vm({ x, y, w = 46, h = 30, label = 'VM', color: c = 'teal', key }) {
    return this.box({ x, y, w, h, label, color: c, radius: 6, size: 14, strokeWidth: 1.3, key: key ?? `vm${x},${y}` });
  }

  // bar draws a capacity bar: parts are fractions of the width.
  bar({ x, y, w, h = 14, parts, key }) {
    let px = x;
    parts.forEach((p, i) => {
      const pw = w * p.frac;
      if (pw > 0.5) this.draw(this.gen.rectangle(px, y, pw, h, this.opts('barpart', `${key ?? x}${i}`, { fill: color(p.color).accent, fillStyle: p.fillStyle ?? 'hachure', hachureGap: 4, stroke: 'none' })));
      px += pw;
    });
    this.draw(this.gen.rectangle(x, y, w, h, this.opts('bar', key ?? `${x},${y}`, { strokeWidth: 1.2 })));
    return new Shape(x, y, w, h);
  }

  check(x, y, { size = 16, color: c = 'green' } = {}) {
    this.line([[x - size / 2, y], [x - size / 8, y + size / 2.4], [x + size / 2, y - size / 2]], { color: c, width: 2.4, key: `check${x},${y}` });
  }

  cross(x, y, { size = 14, color: c = 'red' } = {}) {
    this.line([[x - size / 2, y - size / 2], [x + size / 2, y + size / 2]], { color: c, width: 2.4, key: `x1${x},${y}` });
    this.line([[x + size / 2, y - size / 2], [x - size / 2, y + size / 2]], { color: c, width: 2.4, key: `x2${x},${y}` });
  }

  // bolt draws a lightning bolt, for "this broke".
  bolt(x, y, { size = 30, color: c = 'red' } = {}) {
    const s = size / 30;
    const pts = [[x + 4 * s, y - 15 * s], [x - 6 * s, y + 2 * s], [x + 2 * s, y + 2 * s], [x - 4 * s, y + 16 * s], [x + 8 * s, y - 3 * s], [x, y - 3 * s], [x + 4 * s, y - 15 * s]];
    this.draw(this.gen.polygon(pts, this.opts('bolt', `${x},${y}`, { fill: color(c).accent, fillStyle: 'solid', stroke: color(c).accent, strokeWidth: 1.4 })));
  }

  // chart draws a sketchy line chart of values (0..1) inside a box.
  chart({ x, y, w, h, series, key }) {
    this.line([[x, y], [x, y + h], [x + w, y + h]], { width: 1.3, key: `${key}axes` });
    series.forEach((s, si) => {
      const pts = s.values.map((v, i) => [x + 4 + (i / (s.values.length - 1)) * (w - 8), y + h - 4 - v * (h - 8)]);
      this.line(pts, { color: s.color, width: 2, key: `${key}${si}`, roughness: 0.6 });
    });
  }

  // cycle draws a small circular arrow, for "this repeats".
  cycle(x, y, { r = 12, color: c } = {}) {
    const stroke = c ? (colors[c]?.accent ?? c) : ink;
    const start = 0.35 * Math.PI;
    const stop = 1.95 * Math.PI;
    this.draw(this.gen.arc(x, y, r * 2, r * 2, start, stop, false, this.opts('cycle', `${x},${y}`, { stroke, strokeWidth: 1.8, roughness: 0.5 })));
    const tip = { x: x + r * Math.cos(stop), y: y + r * Math.sin(stop) };
    const ang = stop + Math.PI / 2;
    const len = 8;
    const l = { x: tip.x - len * Math.cos(ang - 0.5), y: tip.y - len * Math.sin(ang - 0.5) };
    const rr = { x: tip.x - len * Math.cos(ang + 0.5), y: tip.y - len * Math.sin(ang + 0.5) };
    this.draw(this.gen.linearPath([[l.x, l.y], [tip.x, tip.y], [rr.x, rr.y]], this.opts('cyclehead', `${x},${y}`, { stroke, strokeWidth: 1.8, roughness: 0.4 })));
  }

  // badge draws a numbered circle, to match numbered steps in the text.
  badge(x, y, n, { color: c = 'blue', r = 13 } = {}) {
    const col = color(c);
    this.draw(this.gen.circle(x, y, r * 2, this.opts('badge', `${x},${y},${n}`, { fill: col.accent, fillStyle: 'solid', stroke: col.accent, strokeWidth: 1.2, roughness: 0.6 })));
    this.text(x, y + 0.5, String(n), { size: 15, fill: '#ffffff' });
  }

  // sequence draws lifelines for a sequence diagram and returns helpers that
  // draw messages between them.
  sequence({ top, bottom, columns, headerH = 58 }) {
    const xs = {};
    for (const c of columns) {
      const w = c.w ?? 170;
      xs[c.id] = c.x;
      this.box({ x: c.x - w / 2, y: top, w, h: headerH, label: c.label, sub: c.sub, color: c.color, size: 19, subSize: 14, key: `seqhead${c.id}` });
      this.line([[c.x, top + headerH + 4], [c.x, bottom]], { dashed: true, width: 1.2, color: '#868e96', key: `seqline${c.id}` });
    }
    const d = this;
    return {
      x: (id) => xs[id],
      msg(from, to, y, label, opts = {}) {
        const a = { x: xs[from] + (xs[to] > xs[from] ? 6 : -6), y };
        const b = { x: xs[to] + (xs[to] > xs[from] ? -6 : 6), y };
        return d.arrow(a, b, { label, labelDy: -13, gap: 0, ...opts });
      },
      self(id, y, label, { h = 26, w = 34, labelSide = 'right', ...opts } = {}) {
        const x = xs[id];
        d.arrow({ x: x + 6, y }, { x: x + 6, y: y + h }, { via: [{ x: x + w, y }, { x: x + w, y: y + h }], gap: 0, ...opts });
        if (label) d.text(labelSide === 'right' ? x + w + 10 : x - 10, y + h / 2, label, { size: 15, anchor: labelSide === 'right' ? 'start' : 'end', halo: true });
      },
    };
  }

  // band shades a horizontal strip, to group steps in a sequence diagram.
  band({ x, y, w, h, label, color: c = 'gray' }) {
    const col = color(c);
    this.items.push(`<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="10" fill="${col.fill}" opacity="0.55"/>`);
    if (label) this.text(x + 10, y + 14, label, { size: 14, anchor: 'start', fill: col.accent });
  }

  async render() {
    const used = [...this.chars].join('') + 'abcdefghijklmnopqrstuvwxyz0123456789';
    const woff2 = await subsetFont(fontBytes, used, { targetFormat: 'woff2', preserveNameIds: [0, 13, 14] });
    const fontData = Buffer.from(woff2).toString('base64');
    const titleId = `${this.name}-title`;
    const descId = `${this.name}-desc`;
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${this.width} ${this.height}" width="${this.width}" height="${this.height}" role="img" aria-labelledby="${titleId} ${descId}">`,
      `<title id="${titleId}">${esc(this.title)}</title>`,
      `<desc id="${descId}">${esc(this.description)}</desc>`,
      `<!-- Generated by docs/diagrams/src/build.mjs from diagrams/${this.name}.mjs. Edit the source, not this file. -->`,
      `<!-- Font: a subset of Patrick Hand, Copyright (c) 2010-2012 Patrick Wagesreiter, under the SIL Open Font License 1.1 (docs/diagrams/src/fonts/OFL.txt). -->`,
      `<defs><style>@font-face{font-family:'${FONT_FAMILY}';src:url(data:font/woff2;base64,${fontData}) format('woff2');}text{font-family:${FONT_STACK};}</style></defs>`,
      `<rect width="${this.width}" height="${this.height}" rx="14" fill="${paper}"/>`,
      `<g stroke-linecap="round" stroke-linejoin="round">`,
      ...this.items,
      `</g>`,
      `</svg>`,
      '',
    ].join('\n');
  }
}
