/**
 * Adapted from liquidglass.dev v1.0.0 (MIT License) — refractive "liquid glass" engine
 * using runtime PNG displacement maps and SVG feDisplacementMap filters.
 *
 * Extension-specific upgrades over upstream liquid-glass.js:
 * - Multi-root SVG <defs> registry (WeakMap keyed by Document | ShadowRoot) so SVG filter
 *   references (`backdrop-filter: url(#...)` / `filter: url(#...)`) resolve cleanly inside:
 *   1. Chrome Popup & Side Panel documents
 *   2. Document Picture-in-Picture windows (`pipWindow.document`)
 *   3. Isolated Shadow DOM roots injected into third-party pages (`phoenix.trade`)
 * - Window-scoped `requestAnimationFrame`, `devicePixelRatio`, and `ResizeObserver` via
 *   `target.ownerDocument.defaultView` so portals rendered into Document PiP stay crisp.
 */

const NS = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";
const NEUTRAL = 128;
const MAP_CACHE_SIZE = 48;

export interface GlassOptions {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  radius?: number;
  refraction?: number;
  bezel?: number;
  curvature?: number;
  ior?: number;
  invert?: boolean;
  chroma?: number;
  blur?: number;
  specular?: number;
  specularWidth?: number;
  lightAngle?: number;
  mapScale?: number;
  mode?: "content" | "backdrop";
  fit?: boolean;
  clip?: boolean;
  fallback?: string;
  sync?: boolean;
  hidden?: boolean;
}

export interface GlassParams {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  refraction: number;
  bezel: number;
  curvature: number;
  ior: number;
  invert: boolean;
  chroma: number;
  blur: number;
  specular: number;
  specularWidth: number;
  lightAngle: number;
  mapScale: number;
}

export interface GlassController {
  update: (next?: Partial<GlassParams> & { hidden?: boolean }) => void;
  flush: () => void;
  readonly params: GlassParams;
  readonly filterId: string;
  destroy: () => void;
}

export const DEFAULTS: Readonly<GlassParams> = Object.freeze({
  x: 0,
  y: 0,
  width: 120,
  height: 64,
  radius: 32,
  refraction: 18,
  bezel: 0.6,
  curvature: 4,
  ior: 1.5,
  invert: false,
  chroma: 0.12,
  blur: 0,
  specular: 0.45,
  specularWidth: 2,
  lightAngle: -120,
  mapScale: 0,
});

const MAP_KEYS: ReadonlyArray<keyof GlassParams> = [
  "width",
  "height",
  "radius",
  "bezel",
  "curvature",
  "ior",
  "invert",
  "specular",
  "specularWidth",
  "lightAngle",
];

function detectEngine(): "blink" | "webkit" | "gecko" | "unknown" {
  if (typeof navigator === "undefined") return "unknown";
  const uaData = (navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string }> } })
    .userAgentData;
  if (uaData?.brands?.some((b) => /Chromium/.test(b.brand))) return "blink";
  const ua = navigator.userAgent;
  if (/Firefox\//.test(ua)) return "gecko";
  if (/AppleWebKit\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) return "webkit";
  return /Chrome\//.test(ua) ? "blink" : "unknown";
}

export const engine = detectEngine();

/* -------------------------------------------------------------------------- */
/* Displacement Map                                                           */
/* -------------------------------------------------------------------------- */

const profileCache = new Map<string, Float32Array>();

function profileTable(curvature: number, ior: number): Float32Array {
  const key = `${curvature}|${ior}`;
  let table = profileCache.get(key);
  if (table) return table;
  const N = 512;
  table = new Float32Array(N + 1);
  let max = 0;
  for (let i = 0; i <= N; i++) {
    const s = Math.min(i / N, 1 - 1e-6);
    const a = Math.pow(1 - s, curvature);
    const slope =
      Math.pow(1 - s, curvature - 1) * Math.pow(Math.max(1 - a, 1e-9), 1 / curvature - 1);
    const theta = Math.atan(slope);
    const refracted = Math.asin(Math.sin(theta) / ior);
    const bend = Math.tan(theta - refracted);
    table[i] = bend;
    if (bend > max) max = bend;
  }
  for (let i = 0; i <= N; i++) table[i] /= max || 1;
  table[N] = 0;
  profileCache.set(key, table);
  return table;
}

function writePx(
  px: Uint8ClampedArray,
  o: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  px[o] = r;
  px[o + 1] = g;
  px[o + 2] = b;
  px[o + 3] = a;
}

function rimLight(rim: number, facing: number): number {
  const shade = 0.12 + 0.88 * (facing > 0 ? facing : -0.4 * facing);
  return NEUTRAL + Math.round(127 * Math.min(1, rim * shade));
}

export function renderLensMap(
  options: Partial<GlassParams> = {},
  scale = 1,
  doc: Document = document,
): { canvas: HTMLCanvasElement; width: number; height: number; scale: number } {
  const p: GlassParams = { ...DEFAULTS, ...options };
  const w = Math.max(2, Math.round(p.width * scale));
  const h = Math.max(2, Math.round(p.height * scale));
  const canvas = doc.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { canvas, width: w, height: h, scale };
  const image = ctx.createImageData(w, h);
  const px = image.data;

  const sx = p.width / w;
  const sy = p.height / h;
  const hw = p.width / 2;
  const hh = p.height / 2;
  const r = Math.max(0, Math.min(p.radius, hw, hh));
  const bezel = Math.max(0.5, p.bezel * Math.min(hw, hh));
  const table = profileTable(p.curvature, p.ior);
  const N = table.length - 1;
  const rimWidth = Math.max(0.5, p.specularWidth);
  const aa = Math.max(sx, sy);
  const angle = (p.lightAngle * Math.PI) / 180;
  const lx = Math.cos(angle);
  const ly = Math.sin(angle);
  const dir = p.invert ? -1 : 1;

  const qw = Math.ceil(w / 2);
  const qh = Math.ceil(h / 2);
  for (let j = 0; j < qh; j++) {
    const y = (j + 0.5) * sy - hh;
    for (let i = 0; i < qw; i++) {
      const x = (i + 0.5) * sx - hw;
      const qx = -x - (hw - r);
      const qy = -y - (hh - r);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const corner = Math.hypot(ox, oy);
      const dist = corner + Math.min(Math.max(qx, qy), 0) - r;
      const alpha = Math.min(1, Math.max(0, 0.5 - dist / aa));
      if (alpha <= 0) continue;

      let nx: number;
      let ny: number;
      if (qx > 0 && qy > 0) {
        nx = ox / corner;
        ny = oy / corner;
      } else if (qx > qy) {
        nx = 1;
        ny = 0;
      } else {
        nx = 0;
        ny = 1;
      }

      const inset = Math.max(0, -dist);
      const s = inset / bezel;
      const m = s >= 1 ? 0 : table[Math.min(N, Math.round(s * N))];
      const bx = Math.round(127 * m * nx * dir);
      const by = Math.round(127 * m * ny * dir);

      const crisp = Math.max(0, 1 - inset / rimWidth);
      const glow = Math.max(0, 1 - inset / (rimWidth * 5));
      const rim = p.specular * (crisp * crisp + 0.3 * glow * glow);
      const a = Math.round(alpha * 255);

      const i2 = w - 1 - i;
      const j2 = h - 1 - j;
      writePx(px, (j * w + i) * 4, NEUTRAL + bx, NEUTRAL + by, rimLight(rim, -nx * lx - ny * ly), a);
      if (i2 !== i) {
        writePx(px, (j * w + i2) * 4, NEUTRAL - bx, NEUTRAL + by, rimLight(rim, nx * lx - ny * ly), a);
      }
      if (j2 !== j) {
        writePx(px, (j2 * w + i) * 4, NEUTRAL + bx, NEUTRAL - by, rimLight(rim, -nx * lx + ny * ly), a);
      }
      if (i2 !== i && j2 !== j) {
        writePx(px, (j2 * w + i2) * 4, NEUTRAL - bx, NEUTRAL - by, rimLight(rim, nx * lx + ny * ly), a);
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  return { canvas, width: w, height: h, scale };
}

interface LensMapEntry {
  key: string;
  url: string;
  decoded: boolean;
  ready: Promise<void>;
}

const mapCache = new Map<string, LensMapEntry>();

function mapKeyOf(p: GlassParams, scale: number): string {
  return MAP_KEYS.map((k) => String(p[k])).join("|") + "|" + scale;
}

function lensMap(p: GlassParams, scale: number, key: string, doc: Document): LensMapEntry {
  let entry = mapCache.get(key);
  if (entry) {
    mapCache.delete(key);
  } else {
    const url = renderLensMap(p, scale, doc).canvas.toDataURL("image/png");
    const img = new (doc.defaultView?.Image ?? Image)();
    img.src = url;
    const ready = (typeof img.decode === "function" ? img.decode() : Promise.resolve())
      .catch(() => {})
      .then(() => {
        if (entry) entry.decoded = true;
      });
    entry = { key, url, decoded: false, ready };
    if (mapCache.size >= MAP_CACHE_SIZE) {
      const oldest = mapCache.keys().next().value;
      if (oldest !== undefined) mapCache.delete(oldest);
    }
  }
  mapCache.set(key, entry);
  return entry;
}

/* -------------------------------------------------------------------------- */
/* Multi-Root SVG Filter Registry (Document, PiP Document & ShadowRoot safe)  */
/* -------------------------------------------------------------------------- */

const svgRootsByScope = new WeakMap<Node, SVGSVGElement>();

function defsNodeFor(target: HTMLElement): SVGDefsElement {
  const doc = target.ownerDocument || document;
  const rootNode = typeof target.getRootNode === "function" ? target.getRootNode() : doc;
  const scope: Node = rootNode instanceof ShadowRoot ? rootNode : doc;

  const existing = svgRootsByScope.get(scope);
  if (existing?.isConnected && existing.firstChild) {
    return existing.firstChild as SVGDefsElement;
  }

  const svg = doc.createElementNS(NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.cssText =
    "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  const defs = doc.createElementNS(NS, "defs");
  svg.appendChild(defs);

  if (rootNode instanceof ShadowRoot) {
    rootNode.appendChild(svg);
  } else {
    (doc.body || doc.documentElement).appendChild(svg);
  }
  svgRootsByScope.set(scope, svg);
  return defs;
}

function svgNode(doc: Document, name: string, attrs: Record<string, string | number>): SVGElement {
  const n = doc.createElementNS(NS, name);
  for (const k in attrs) n.setAttribute(k, String(attrs[k]));
  return n;
}

const CHANNELS = [
  "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
  "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
  "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",
];

interface FilterGraph {
  image: SVGElement;
  aspect: SVGElement | null;
  blur: SVGElement | null;
  displace: SVGElement[];
  lensRect: SVGElement[];
}

function buildGraph(doc: Document, filter: SVGElement, p: GlassParams): FilterGraph {
  filter.replaceChildren();
  const lensRect: SVGElement[] = [];
  const add = (name: string, attrs: Record<string, string | number>, inLens = false) => {
    const n = svgNode(doc, name, attrs);
    filter.appendChild(n);
    if (inLens) lensRect.push(n);
    return n;
  };

  add("feFlood", { "flood-color": "rgb(128,128,128)", "flood-opacity": "1", result: "neutral" }, true);
  const image = add("feImage", { preserveAspectRatio: "none", result: "lensShape" }, true);
  add("feComposite", { in: "lensShape", in2: "neutral", operator: "over", result: "map" }, true);
  const aspect =
    engine === "webkit"
      ? add("feColorMatrix", { in: "map", type: "matrix", result: "bend" }, true)
      : null;
  const bendMap = aspect ? "bend" : "map";

  let source = "SourceGraphic";
  let blur: SVGElement | null = null;
  if (p.blur > 0) {
    blur = add("feGaussianBlur", { in: "SourceGraphic", result: "frosted" });
    source = "frosted";
  }

  const displace: SVGElement[] = [];
  if (p.chroma > 0) {
    CHANNELS.forEach((values, i) => {
      displace.push(
        add(
          "feDisplacementMap",
          { in: source, in2: bendMap, xChannelSelector: "R", yChannelSelector: "G" },
          true,
        ),
      );
      add("feColorMatrix", { type: "matrix", values, result: `ch${i}` }, true);
    });
    add(
      "feComposite",
      { in: "ch0", in2: "ch1", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0, result: "rg" },
      true,
    );
    add(
      "feComposite",
      {
        in: "rg",
        in2: "ch2",
        operator: "arithmetic",
        k1: 0,
        k2: 1,
        k3: 1,
        k4: 0,
        result: "refracted",
      },
      true,
    );
  } else {
    displace.push(
      add(
        "feDisplacementMap",
        {
          in: source,
          in2: bendMap,
          xChannelSelector: "R",
          yChannelSelector: "G",
          result: "refracted",
        },
        true,
      ),
    );
  }

  let lit = "refracted";
  if (p.specular > 0) {
    add(
      "feColorMatrix",
      {
        in: "map",
        type: "matrix",
        values: `0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 2 0 ${-(2 * NEUTRAL) / 255}`,
        result: "rim",
      },
      true,
    );
    add(
      "feComposite",
      { in: "rim", in2: "refracted", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0, result: "lit" },
      true,
    );
    lit = "lit";
  }

  add("feComposite", { in: lit, in2: "lensShape", operator: "in", result: "lens" }, true);
  add("feComposite", { in: "SourceGraphic", in2: "lensShape", operator: "out", result: "outside" });
  add("feComposite", { in: "lens", in2: "outside", operator: "over" });
  return { image, aspect, blur, displace, lensRect };
}

function bendScale(px: number, w: number, h: number) {
  if (engine === "webkit") {
    const m = Math.min(w, h);
    return { scale: (2 * px) / m, kx: m / w, ky: m / h };
  }
  if (engine === "gecko") {
    return { scale: (2 * px) / Math.sqrt((w * w + h * h) / 2), kx: 1, ky: 1 };
  }
  return { scale: (2 * px) / w, kx: 1, ky: 1 };
}

function setRect(n: SVGElement, x: number, y: number, w: number, h: number): void {
  n.setAttribute("x", String(x));
  n.setAttribute("y", String(y));
  n.setAttribute("width", String(w));
  n.setAttribute("height", String(h));
}

function pick(o: GlassOptions): Partial<GlassParams> {
  const out: Partial<GlassParams> = {};
  for (const k of Object.keys(DEFAULTS) as Array<keyof GlassParams>) {
    if (o[k] !== undefined) {
      (out as Record<string, unknown>)[k] = o[k];
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Controller                                                                 */
/* -------------------------------------------------------------------------- */

let uid = 0;

export function createGlass(target: HTMLElement, options: GlassOptions = {}): GlassController {
  const doc = target.ownerDocument || document;
  const win = doc.defaultView || window;
  const base = `lg${++uid}`;
  const mode = options.mode ?? "content";
  const fallback = options.fallback ?? "blur(18px) saturate(1.75)";
  const p: GlassParams = { ...DEFAULTS, ...pick(options) };
  const flags = {
    fit: Boolean(options.fit),
    clip: Boolean(options.clip),
    sync: Boolean(options.sync),
    hidden: Boolean(options.hidden),
  };
  const useBackdropURL = mode === "backdrop" && engine === "blink";
  const active = mode !== "backdrop" || useBackdropURL;

  if (!active) {
    target.style.backdropFilter = fallback;
    (target.style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter =
      fallback;
  }

  const filter = svgNode(doc, "filter", {
    filterUnits: "objectBoundingBox",
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    primitiveUnits: "objectBoundingBox",
    "color-interpolation-filters": "sRGB",
  });
  if (active) defsNodeFor(target).appendChild(filter);

  let graph: FilterGraph | null = null;
  let structure = "";
  let wanted = "";
  let requested = 0;
  let shown = { key: "", seq: -1 };
  let version = 0;
  let frame = 0;
  let settleTimers: number[] = [];
  let destroyed = false;
  let box = { width: target.offsetWidth, height: target.offsetHeight };

  const ResizeObs = win.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : null);
  const observer =
    active && ResizeObs
      ? new ResizeObs(() => {
          box = { width: target.offsetWidth, height: target.offsetHeight };
          schedule();
        })
      : null;
  observer?.observe(target);

  function settle() {
    settleTimers.forEach((id) => win.clearTimeout(id));
    settleTimers = [60, 220].map((ms) => win.setTimeout(schedule, ms));
  }

  function show(entry: LensMapEntry, seq: number): boolean {
    if (seq <= shown.seq || !graph) return false;
    graph.image.setAttribute("href", entry.url);
    graph.image.setAttributeNS(XLINK, "xlink:href", entry.url);
    shown = { key: entry.key, seq };
    settle();
    return true;
  }

  function flush() {
    frame = 0;
    if (destroyed || !active) return;
    if (flags.hidden) {
      if (useBackdropURL) target.style.backdropFilter = "";
      else target.style.filter = "";
      if (flags.clip) target.style.clipPath = "inset(50%)";
      return;
    }

    const W = box.width;
    const H = box.height;
    if (W < 1 || H < 1) return;
    if (flags.fit) {
      p.x = 0;
      p.y = 0;
      p.width = W;
      p.height = H;
    }
    if (p.width < 1 || p.height < 1) return;

    const s = `${p.chroma > 0}|${p.blur > 0}|${p.specular > 0}`;
    if (s !== structure) {
      graph = buildGraph(doc, filter, p);
      structure = s;
      shown = { key: "", seq: -1 };
      wanted = "";
    }

    const dpr = win.devicePixelRatio || 1;
    const scale = p.mapScale > 0 ? p.mapScale : Math.min(dpr, 2);
    const snap = (v: number) => Math.round(v * dpr) / dpr;
    const x = snap(p.x);
    const y = snap(p.y);
    const w = snap(p.width);
    const h = snap(p.height);

    const key = mapKeyOf(p, scale);
    if (wanted !== key) {
      wanted = key;
      const entry = lensMap(p, scale, key, doc);
      const seq = ++requested;
      if (entry.decoded) show(entry, seq);
      else {
        void entry.ready.then(() => {
          if (!destroyed && show(entry, seq)) schedule();
        });
      }
    }
    if (flags.clip) {
      const r = Math.min(p.radius, w / 2, h / 2);
      target.style.clipPath = `inset(${y}px ${W - x - w}px ${H - y - h}px ${x}px round ${r}px)`;
    }
    if (!shown.key || !graph) return;

    for (const n of graph.lensRect) setRect(n, x / W, y / H, w / W, h / H);
    const { scale: k, kx, ky } = bendScale(p.refraction, W, H);
    const scales =
      graph.displace.length === 3 ? [k, k * (1 + p.chroma / 2), k * (1 + p.chroma)] : [k];
    graph.displace.forEach((n, i) => n.setAttribute("scale", String(scales[i])));
    if (graph.aspect) {
      graph.aspect.setAttribute(
        "values",
        `${kx} 0 0 0 ${(1 - kx) / 2}  0 ${ky} 0 0 ${(1 - ky) / 2}  0 0 1 0 0  0 0 0 1 0`,
      );
    }
    if (graph.blur) {
      graph.blur.setAttribute("stdDeviation", `${p.blur / W} ${p.blur / H}`);
      const pad = Math.ceil(p.refraction * (1 + p.chroma) + 3 * p.blur);
      setRect(graph.blur, (x - pad) / W, (y - pad) / H, (w + 2 * pad) / W, (h + 2 * pad) / H);
    }

    filter.id = `${base}-v${++version}`;
    const ref = `url(#${filter.id})`;
    if (useBackdropURL) {
      // Combine live SVG displacement with saturation boost for crisp dark glass vibrancy
      target.style.backdropFilter = `${ref} saturate(1.45)`;
      (target.style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter =
        `${ref} saturate(1.45)`;
    } else {
      target.style.filter = ref;
    }
  }

  function schedule() {
    if (flags.sync) flush();
    else if (!frame) frame = win.requestAnimationFrame(flush);
  }

  schedule();

  return {
    update(next = {}) {
      const changes = pick(next);
      const hidden = next.hidden === undefined ? flags.hidden : Boolean(next.hidden);
      const same =
        hidden === flags.hidden &&
        (Object.keys(changes) as Array<keyof GlassParams>).every((k) => changes[k] === p[k]);
      if (same) return;
      Object.assign(p, changes);
      flags.hidden = hidden;
      schedule();
    },
    flush() {
      if (frame) win.cancelAnimationFrame(frame);
      flush();
    },
    get params() {
      return { ...p };
    },
    get filterId() {
      return filter.id;
    },
    destroy() {
      destroyed = true;
      if (frame) win.cancelAnimationFrame(frame);
      settleTimers.forEach((id) => win.clearTimeout(id));
      observer?.disconnect();
      filter.remove();
      target.style.filter = "";
      target.style.backdropFilter = "";
      (target.style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter =
        "";
      if (flags.clip) target.style.clipPath = "";
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Spring Physics (from liquidglass.dev)                                      */
/* -------------------------------------------------------------------------- */

export const reducedMotion =
  typeof matchMedia === "function"
    ? matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };

export interface SpringController {
  set: (next: number, opts?: { immediate?: boolean }) => void;
  readonly value: number;
  readonly target: number;
  stop: () => void;
}

export function createSpring(
  initial: number,
  onUpdate: (value: number, velocity: number) => void,
  {
    stiffness = 520,
    damping = 38,
    mass = 1,
    hostWindow,
  }: { stiffness?: number; damping?: number; mass?: number; hostWindow?: Window | null } = {},
): SpringController {
  const win = hostWindow || (typeof window !== "undefined" ? window : null);
  let value = initial;
  let velocity = 0;
  let target = initial;
  let frame = 0;
  let last = 0;

  function step(now: number) {
    let remaining = Math.min(0.1, (now - last) / 1000 || 1 / 60);
    last = now;
    while (remaining > 1e-6) {
      const dt = Math.min(1 / 120, remaining);
      const force = -stiffness * (value - target) - damping * velocity;
      velocity += (force / mass) * dt;
      value += velocity * dt;
      remaining -= dt;
    }
    if (Math.abs(velocity) < 0.01 && Math.abs(value - target) < 0.01) {
      value = target;
      velocity = 0;
      frame = 0;
      onUpdate(value, 0);
      return;
    }
    onUpdate(value, velocity);
    if (win) frame = win.requestAnimationFrame(step);
  }

  return {
    set(next: number, { immediate = false } = {}) {
      target = next;
      if (immediate || reducedMotion.matches || !win) {
        if (frame && win) win.cancelAnimationFrame(frame);
        frame = 0;
        value = next;
        velocity = 0;
        onUpdate(value, 0);
        return;
      }
      if (!frame) {
        last = win.performance.now();
        frame = win.requestAnimationFrame(step);
      }
    },
    get value() {
      return value;
    },
    get target() {
      return target;
    },
    stop() {
      if (frame && win) win.cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
