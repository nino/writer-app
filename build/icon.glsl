#version 300 es
// The app icon as a small scene: a pad of yellow paper with a smile and a fool’s cap.
// Each pixel follows rays through it. icon.ts draws it many times with different random numbers and takes the average.
// Lengths are in units of about half the pad’s width; the pad’s centre is the origin.
precision highp float;
precision highp int;

uniform float size;       // of the whole picture, in pixels
uniform vec2 corner;      // the lower left corner of the tile that is being drawn
uniform int first, count; // which samples to take
uniform float small;      // 0, or 1 for 32 pixels and 2 for 16, which have fewer and thicker details
out vec4 result;

const float PI = 3.14159265;
const float W = 1.02, H = 1.12, FRONT = .2, BACK = -.22, CARD = -.15;  // the pad: half its width and height, and its front and back

const int PAPER = 1, SHEET = 2, RED = 3, PURPLE = 4, YELLOW = 5, BAND = 6, GOLD = 7, INK = 8, CHEEK = 9;

// ---- Random numbers ----

// Each use has a sequence of its own that fills the range evenly, which needs far fewer samples than plain chance.
const float STEPS[20] = float[](.41421356, .73205081, .23606798, .64575131, .31662479, .60555128, .12310563, .35889894, .79583152, .38516481,
  .56776436, .08276253, .40312424, .55743852, .85565460, .28010989, .68114575, .81024968, .18535277, .42614977);
uvec2 place;
int sample_, use;
float random() {
  uint h = (place.x * 1973u + place.y * 9277u + uint(use) * 26699u) * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  float start = float((h >> 22u) ^ h) / 4294967296.;
  return fract(start + float(sample_) * STEPS[use++ % 20]);
}
vec3 randomDir() {
  float z = random() * 2. - 1., a = random() * 2. * PI, r = sqrt(1. - z * z);
  return vec3(r * cos(a), r * sin(a), z);
}

// ---- Shapes: the distance from a point to each of them ----

mat3 turn(vec3 a) {
  vec3 s = sin(a), c = cos(a);
  return mat3(c.z, s.z, 0, -s.z, c.z, 0, 0, 0, 1) * mat3(c.y, 0, -s.y, 0, 1, 0, s.y, 0, c.y) * mat3(1, 0, 0, 0, c.x, s.x, 0, -s.x, c.x);
}
mat3 pose;  // from the pad’s coordinates to the world’s
const float FLOOR = -1.3;

float box(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b + r;
  return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r;
}
float box2(vec2 p, vec2 b) {
  vec2 q = abs(p) - b;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.);
}

/** One point of the cap: cloth along a curve, thick at the band and thin at the bell, with soft folds. */
float horn(vec3 p, vec2 A, vec2 B, vec2 C, float thick, float folds) {
  vec2 low = min(min(A, mix(A, C, .5)), C) - thick * .5, high = max(max(A, mix(mix(A, C, .5), B, .5)), C) + thick * .5;
  float around = length(vec3(max(abs(p.xy - (low + high) / 2.) - (high - low) / 2., 0.), max(abs(p.z) - .42, 0.)));
  if (around > .3) return around - .05;
  p.z *= 1.22;
  // The place on the curve whose surface is closest: first roughly, then more exactly.
  float d = 1e3, t = 0., step_ = 1. / 7.;
  #define AT(u) (length(vec3(p.xy - mix(mix(A, B, u), mix(B, C, u), u), p.z)) - mix(thick, .075, pow(u, 1.15)))
  for (int i = 0; i < 8; i++) {
    float u = float(i) * step_, e = AT(u);
    if (e < d) { d = e; t = u; }
  }
  for (int i = 0; i < 7; i++) {
    step_ *= .5;
    float u = max(t - step_, 0.), v = min(t + step_, 1.), e = AT(u), f = AT(v);
    if (e < d && e <= f) { d = e; t = u; } else if (f < d) { d = f; t = v; }
  }
  d -= folds * .012 * sin(t * 44. + p.z * 5.) * smoothstep(.45, .95, t) * smoothstep(1., .96, t);
  return d * .8;
}

const vec2 LA = vec2(-.56, 1.25), LB = vec2(-1.1, 3.25), LC = vec2(-1.68, 1.3);
const vec2 RA = vec2(.56, 1.25), RB = vec2(1.2, 3.5), RC = vec2(1.74, 1.5);
const vec2 MA = vec2(0., 1.2), MB = vec2(-.14, 2.25), MC = vec2(.12, 2.72);

mat3 hang;  // turns the bells so that their openings show

float bell(vec3 p, float r) {
  float d = length(p) - r;
  if (d > .15) return d;
  p = p * hang;
  float ridge = length(vec2(length(p.xz) - r, p.y)) - .024;
  float slit = max(max(abs(p.x) - .022, p.y + .06), -p.z), hole = length(p - vec3(0, -.07, r)) - .046;
  return min(max(d, -min(slit, hole)), ridge);
}

/** The top sheet, whose corner curls up. Also gives the place on the sheet as if it lay flat. */
float sheet(vec3 p, out vec2 flat_) {
  const vec2 dir = vec2(.766, -.643);
  const float R = .46, start = -.86;
  float u = dot(p.xy - vec2(W, -H), dir) - start, z = p.z - FRONT, thick = .007;
  float level = max(max(abs(z) - thick, u), box2(p.xy, vec2(W, H)));
  flat_ = p.xy;
  vec2 q = vec2(u, z - R);
  float a = atan(q.x, -q.y);
  if (a < -.6) a += 2. * PI;
  vec2 f = p.xy + dir * (R * a - u);
  float curl = max(max(abs(length(q) - R) - thick, box2(f, vec2(W, H))), -a * R);
  if (curl < level) flat_ = f;
  return min(curl, level);
}

vec2 flatPlace;
struct Hit { float d; int id; };
void add(inout Hit h, float d, int id) { if (d < h.d) h = Hit(d, id); }

Hit scene(vec3 world) {
  vec3 p = world * pose;
  Hit h = Hit(1e3, 0);

  // The pad, the sheet on top and the face.
  float around = box(p, vec3(W, H, .2), 0.);
  if (around > .6) h = Hit(around - .45, PAPER);
  else {
    add(h, box(p - vec3(0, 0, (FRONT + BACK) / 2.), vec3(W, H, (FRONT - BACK) / 2.), .012), PAPER);
    vec2 f;
    float s = sheet(p, f) * .8;
    if (s < h.d) flatPlace = f;
    add(h, s, SHEET);
    vec3 q = p - vec3(.07, -.08, FRONT);
    float fat = 1. + small * .35, tiny = step(2., small);
    vec3 e = vec3(abs(q.x) - .34, q.y - .52 - tiny * .1, q.z * 1.25);
    e.y -= clamp(e.y, -.14, .14);
    add(h, (length(e) - .1 * fat) * .85, INK);
    // The mouth is a part of a ring.
    vec2 m = q.xy - vec2(0, .17 - tiny * .07);
    float a = clamp(atan(m.x, -m.y), -1.12, 1.12);
    add(h, (length(vec3(m - .42 * vec2(sin(a), -cos(a)), q.z * 1.25)) - .08 * mix(fat, 1.45, tiny)) * .85, INK);
    vec3 c = vec3(abs(q.x) - .66, q.y - .16, q.z * 2.6);
    if (tiny < 1.) add(h, (length(c) - .15) * .4, CHEEK);
  }

  // The cap.
  vec3 c = p - vec3(0, 2.05, 0);
  float cap = box(c, vec3(1.95, 1.1, .46), 0.);
  if (cap > .5) add(h, cap - .1, BAND);
  else {
    vec3 b = p - vec3(0, 1.13, -.01);
    add(h, box(b, vec3(1.17, .2, .44), .18), BAND);
    vec3 s = b - vec3(0, 0, .43);
    s.x -= .4 * clamp(round(s.x / .4), -2., 2.);
    vec3 k = vec3(.115, .145, .08) * (1. + small * .25);
    // At 16 pixels, they would only make the band brown.
    if (small < 2.) add(h, (dot(abs(s), 1. / k) - 1.) / length(1. / k), GOLD);
    s = b - vec3(1.16, 0, 0);
    k = vec3(.07, .145, .115);
    add(h, (dot(abs(s), 1. / k) - 1.) / length(1. / k), GOLD);

    // The cloth goes into the band.
    float above = 1.2 - p.y;
    add(h, max(horn(p - vec3(0, 0, -.03), LA, LB, LC, .5, 1.), above), RED);
    add(h, max(horn(p - vec3(0, 0, -.03), RA, RB, RC, .5, 1.), above), PURPLE);
    add(h, max(horn(p - vec3(0, 0, .04), MA, MB, MC, .48, .8), above), YELLOW);
    float r = .2 + small * .03;
    add(h, bell(p - vec3(LC - vec2(.02, .15), -.03), r), GOLD);
    add(h, bell(p - vec3(RC + vec2(.02, -.15), -.03), r), GOLD);
    add(h, bell(p - vec3(MC + vec2(.05, .14), .04), r), GOLD);
  }
  return h;
}

vec3 normal(vec3 p) {
  const vec2 e = vec2(1, -1) * .0012;
  return normalize(e.xyy * scene(p + e.xyy).d + e.yyx * scene(p + e.yyx).d + e.yxy * scene(p + e.yxy).d + e.xxx * scene(p + e.xxx).d);
}

Hit march(vec3 from, vec3 dir, float far, int steps) {
  float t = 0.;
  for (int i = 0; i < steps && t < far; i++) {
    Hit h = scene(from + dir * t);
    if (h.d < .0006 + t * .00005) return Hit(t, h.id);
    t += h.d;
  }
  return Hit(far, 0);
}

// ---- Colours and light ----

vec3 srgb(int c) { return pow(vec3(c >> 16, (c >> 8) & 255, c & 255) / 255., vec3(2.2)); }

/** The colour of the paper, with its lines. */
vec3 ruled(vec2 p) {
  vec3 c = srgb(0xffdd70);
  if (small > .5) return c;
  float y = mod(p.y - .1, .215);
  if (p.y < 1. && y < .02) c = mix(c, srgb(0x5b9fd6), .85);
  if (abs(abs(p.x + .7) - .022) < .0085) c = mix(c, srgb(0xe8503f), .9);
  return c;
}

vec3 albedo(int id, vec3 world) {
  vec3 p = world * pose;
  if (id == SHEET) return ruled(flatPlace);
  if (id == PAPER) {
    if (p.z < CARD) return srgb(0x8d7558);
    if (p.z > FRONT - .006) return ruled(p.xy);
    // The edges of the pages.
    float lines = .5 + .5 * sin(p.z * 190. + 2. * sin(p.y * 3.) * sin(p.x * 2.));
    return srgb(0xf3d568) * (small > 0. ? 1. : mix(.66, 1., lines));
  }
  if (id == RED) return srgb(0xd81e12);
  if (id == PURPLE) return srgb(0x5b2bb8);
  if (id == YELLOW) return srgb(0xffb010);
  if (id == BAND) return srgb(0x211a5e);
  if (id == GOLD) return srgb(0xffc640);
  if (id == INK) return srgb(0x1d1642);
  if (id == CHEEK) return srgb(0xff7f72);
  return vec3(.5);
}

const vec3 SUN = normalize(vec3(-.3, .85, .8));

/** What the scene stands in: a bright studio with a large lamp above and a floor that is a little darker. */
vec3 studio(vec3 d, bool lamps) {
  vec3 c = mix(vec3(.34, .32, .31), vec3(.62, .68, .78), smoothstep(-.25, .5, d.y));
  c = mix(c, vec3(.11, .1, .12), smoothstep(.22, .0, abs(d.y + .06)) * .75);
  if (lamps) {
    vec2 q = vec2(d.x + .42, d.z - .42);
    if (d.y > 0.) c += 7. * smoothstep(.06, -.02, box2(q, vec2(.34, .26)) - .04);
    c += 1.6 * smoothstep(.1, 0., box2(vec2(d.y - .15, d.z - .25), vec2(.45, .12))) * step(.5, d.x);
  }
  return c;
}

/** The light that leaves a point that another ray came to. It leaves out its shadows. */
vec3 rough(int id, vec3 p, vec3 dir) {
  vec3 n = normal(p);
  vec3 c = albedo(id, p) * (.35 + .25 * n.y + 1.1 * max(dot(n, SUN), 0.));
  return id == GOLD ? c * .6 + albedo(id, p) * .5 * studio(reflect(dir, n), false) : c;
}

vec4 trace(vec3 from, vec3 dir) {
  float toFloor = dir.y < 0. ? (FLOOR - from.y) / dir.y : 1e3;
  Hit h = march(from, dir, 20., 160);
  if (h.id == 0 || h.d > toFloor) {
    if (toFloor > 30.) return vec4(0);
    // The floor is clear and only shows the shadow.
    vec3 p = from + dir * toFloor;
    vec3 sun = normalize(vec3(-.12, 1, .2) + randomDir() * .3), sky = normalize(vec3(0, 1, 0) + randomDir());
    float dark = .6 * float(march(p, sun, 6., 70).id != 0) + .5 * float(march(p + vec3(0, .004, 0), sky, 1.2, 50).id != 0);
    dark *= smoothstep(1., .35, length((p.xz + vec2(0, .25)) * vec2(.5, .8)));
    return vec4(vec3(.01, .008, .02), 1) * min(dark, 1.) * .7;
  }

  vec3 p = from + dir * h.d, base = albedo(h.id, p), n = normal(p), out_ = p + n * .004;
  float facing = max(-dot(n, dir), 0.);

  // Light from the lamp, with a soft shadow.
  vec3 sun = normalize(SUN + randomDir() * .17);
  float lit = max(dot(n, sun), 0.);
  if (lit > 0. && march(out_, sun, 6., 70).id != 0) lit = 0.;
  vec3 light = vec3(1.02, .98, .92) * lit;

  // Light from everywhere else, or from the thing that is in the way.
  vec3 d = normalize(n + randomDir() * .999);
  Hit o = march(out_, d, 3., 50);
  light += o.id == 0 ? studio(d, false) * (d.y < 0. ? .75 : 1.) : rough(o.id, out_ + d * o.d, d) * .55;

  // What the surface reflects.
  float shine = 0., blur = 0.;
  vec3 tint = vec3(1);
  if (h.id == GOLD) { shine = .82; blur = .05; tint = mix(srgb(0xffc23c), vec3(1), pow(1. - facing, 4.)); }
  else if (h.id == INK || h.id == CHEEK) shine = .1;
  else if (h.id == BAND || h.id == RED || h.id == PURPLE || h.id == YELLOW) { shine = .06; blur = .2; }
  vec3 c = base * light * (h.id == GOLD ? .22 : 1.);
  if (shine > 0.) {
    vec3 r = normalize(reflect(dir, n) + randomDir() * blur * random());
    if (dot(r, n) > 0.) {
      Hit s = march(out_, r, 4., 60);
      vec3 seen = s.id == 0 ? studio(r, true) : rough(s.id, out_ + r * s.d, r);
      c += min(seen, 7.) * tint * (shine + (1. - shine) * pow(1. - facing, 5.) * (h.id == GOLD ? 1. : .6));
    }
  }
  // Satin is brighter where it turns away.
  if (h.id == RED || h.id == PURPLE || h.id == YELLOW || h.id == BAND) c += (base * .6 + .03) * pow(1. - facing, 2.5);
  return vec4(min(c, 6.), 1);
}

void main() {
  pose = turn(mix(vec3(-.12, -.4, .15), vec3(-.05, -.12, .05), small / 2.));
  hang = transpose(pose) * turn(vec3(-.62, .12, .1));
  vec2 pixel = corner + floor(gl_FragCoord.xy);
  // The camera looks down a little.
  const float pitch = .2, away = 13.;
  vec3 aim = vec3(mix(-.06, .02, small / 2.), .76, 0);
  vec3 forward = vec3(0, -sin(pitch), -cos(pitch)), up = vec3(0, cos(pitch), -sin(pitch)), right = vec3(1, 0, 0);
  vec3 eye = aim - forward * away;
  result = vec4(0);
  for (int i = first; i < first + count; i++) {
    place = uvec2(pixel);
    sample_ = i;
    use = 0;
    vec2 at = (pixel + vec2(random(), random())) / size - .5;
    vec3 dir = normalize(forward * away + (right * at.x + up * at.y) * mix(4.72, 4.4, small / 2.));
    // The figure begins well away from the camera.
    result += trace(eye + dir * 9., dir);
  }
}
