// Draws the last twelve months of GitHub contributions as a 3D heart trace.
// One strip per month, one beat per day, as tall as that day's contributions.
//
//   GITHUB_TOKEN=... node scripts/pulse.mjs <login> <out-dir>
//   node scripts/pulse.mjs --data days.json <out-dir>     [{ "date": "2026-12-23", "count": 11 }, ...]
//
// No packages. The lettering is outlines from Familjen Grotesk (see glyphs-OFL.txt),
// because a picture in a README can't load a font.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const GLYPHS = JSON.parse(readFileSync(new URL('./glyphs.json', import.meta.url)))
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Pink chart paper on surgical green by day, a bedside monitor by night.
const THEMES = {
  light: {
    panel: '#0c4537', paper: '#fdeeeb', rim: '#e3b1a9', fine: '#f7d9d4', bold: '#eeaaa2',
    ink: '#0a2c22', soft: '#47665b', wall: '#1c6450', side: '#0a3a2d', edge: '#fdeeeb',
    now: '#d3222a', nowSide: '#8f0f18', title: '#f2f8f5', sub: '#b4d2c7', tag: '#f2f8f5', flag: '#0a2c22',
    rest: '#47665b', nowEdge: '#fdeeeb',
  },
  dark: {
    panel: '#0a1c15', paper: '#112c21', rim: '#1d4433', fine: '#183a2b', bold: '#275643',
    ink: '#d6efe3', soft: '#86ab9b', wall: '#1f7a5c', side: '#114634', edge: '#7fe3ba',
    now: '#ff7d72', nowSide: '#a33d38', title: '#e6f5ee', sub: '#8fb5a5', tag: '#07140f', flag: '#d6efe3',
    rest: '#3f6b57', nowEdge: '#ffd3cd',
  },
}

const LAYOUTS = {
  wide: {
    w: 880, h: 510, cx: 442, cy: 318, day: 18, lane: 25, thick: 13, peak: 190, edge: 1.1,
    yaw: 27, swing: 7, pitch: 33, label: 17, tag: 16,
    title: { x: 36, y: 74, size: 52, sub: 16, lead: 25, lines: ['contributions in twelve months.', 'Every strip is a month, every beat a day.'] },
  },
  phone: {
    w: 480, h: 524, cx: 240, cy: 358, day: 8.4, lane: 25, thick: 9, peak: 200, edge: 0.7,
    yaw: 32, swing: 5, pitch: 38, label: 21, tag: 19,
    title: { x: 26, y: 66, size: 50, sub: 18, lead: 26, lines: ['contributions in twelve months.', 'Every strip is a month,', 'every beat a day.'] },
  },
}

const SWAY_SECONDS = 16
const SWAYS = 3
const FRAMES = 16
const RIDGE = 14

const rad = (deg) => (deg * Math.PI) / 180
const n = (v, digits = 1) => String(+v.toFixed(digits))
const thousands = (v) => String(v).replace(/\B(?=(\d{3})+$)/g, ',')

// ---------- data ----------

export async function fetchDays(login, token) {
  const query = `query($login: String!) { user(login: $login) { contributionsCollection {
    contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }`
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'profile-pulse' },
    body: JSON.stringify({ query, variables: { login } }),
  })
  const body = await res.json()
  const calendar = body.data?.user?.contributionsCollection?.contributionCalendar
  if (!res.ok || !calendar) throw new Error(`GitHub gave no calendar (HTTP ${res.status}): ${JSON.stringify(body.errors ?? body)}`)
  return calendar.weeks.flatMap((w) => w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount })))
}

// The twelve calendar months that end with the newest day, oldest first.
export function toMonths(days) {
  if (!days.length) throw new Error('No days to draw')
  const counts = new Map(days.map((d) => [d.date, d.count]))
  const today = days.map((d) => d.date).sort().at(-1)
  const [year, month] = today.split('-').map(Number)
  return Array.from({ length: 12 }, (_, i) => {
    const first = new Date(Date.UTC(year, month - 12 + i, 1))
    const y = first.getUTCFullYear()
    const m = first.getUTCMonth()
    const length = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
    const beats = []
    for (let day = 1; day <= length; day++) {
      const date = new Date(Date.UTC(y, m, day))
      const iso = date.toISOString().slice(0, 10)
      if (iso > today) break
      beats.push({ day, count: counts.get(iso) ?? 0, weekday: WEEKDAYS[date.getUTCDay()] })
    }
    return { name: MONTHS[m], length, beats, total: beats.reduce((sum, b) => sum + b.count, 0), now: i === 11 }
  })
}

// ---------- lettering ----------

function text(string, size, weight = 400, anchor = 'start', tracking = 0) {
  const set = GLYPHS[weight]
  let x = 0
  let out = ''
  for (const char of string) {
    const [advance, d] = set[char] ?? set[' ']
    if (d) out += `<path transform="translate(${n(x)})" d="${d}"/>`
    x += advance + tracking * 1000
  }
  const width = (x * size) / 1000
  const shift = anchor === 'end' ? -width : anchor === 'middle' ? -width / 2 : 0
  return { width, svg: `<g transform="translate(${n(shift)}) scale(${n(size / 1000, 4)})">${out}</g>` }
}

// ---------- 3D ----------
// Parallel projection, so every flat plane in the scene lands on screen through one
// 2D matrix. Turning the scene means animating those matrices, never redrawing a shape.

function camera(L, yaw, midX, midZ, size = 1) {
  const [cos, sin, tilt, up] = [Math.cos(rad(yaw)), Math.sin(rad(yaw)), Math.sin(rad(L.pitch)), Math.cos(rad(L.pitch))]
  const at = (x, y, z) => [
    L.cx + size * ((x - midX) * cos + (z - midZ) * sin),
    L.cy + size * ((z - midZ) * cos * tilt - (x - midX) * sin * tilt - y * up),
  ]
  const matrix = (a, b, c, d, [e, f]) => `matrix(${[n(a, 4), n(b, 4), n(c, 4), n(d, 4), n(e, 2), n(f, 2)].join(',')})`
  const m = (a, b, c, d, origin) => matrix(a * size, b * size, c * size, d * size, origin)
  return {
    at,
    upright: (z) => m(cos, -sin * tilt, 0, up, at(0, 0, z)),
    floor: () => m(cos, -sin * tilt, sin, cos * tilt, at(0, 0, 0)),
    end: (x) => m(sin, cos * tilt, 0, up, at(x, 0, 0)),
    facing: (x, y, z) => matrix(1, 0, 0, 1, at(x, y, z)),
    // A step away from the viewer, written in the units of an upright plane.
    behind: (z) => matrix(1, 0, 0, 1, [-z * (sin / cos), (-z * tilt) / (cos * up)]),
  }
}

// One day of the trace: a small bump, the tall spike, a rounder bump, back to rest.
function beat(x, h, w) {
  const p = (dx, y) => `${n(x + dx * w)} ${n(-y)}`
  if (!h) return `L${p(0.5, 0)}`
  return `L${p(-0.5, 0)}Q${p(-0.4, h * 0.16)} ${p(-0.3, 0.06 * h)}L${p(-0.03, h)}L${p(0.03, h)}`
    + `L${p(0.25, 0.1 * h)}Q${p(0.38, h * 0.26)} ${p(0.5, 0)}`
}

export function draw(months, { layout, theme, motion, turn = 0 }) {
  const L = LAYOUTS[layout]
  const all = months.flatMap((m, i) => m.beats.map((b) => ({ ...b, month: m.name, i })))
  const total = all.reduce((sum, b) => sum + b.count, 0)
  const top = all.reduce((best, b) => (b.count > best.count ? b : best), all[0])

  // The sheet of chart paper: month names and totals in the left margin, then 31 days.
  const nameRoom = text('MMM', L.label, 600).width
  const totalRoom = Math.max(...months.map((m) => text(thousands(m.total), L.label, 600).width))
  const x0 = -(nameRoom + totalRoom + 38)
  const x1 = 31 * L.day + 14
  const z0 = -L.lane * 0.9
  const z1 = 11 * L.lane + L.lane * 0.9
  // As large as the picture allows, wherever the swing takes its corners.
  const yaws = Array.from({ length: FRAMES + 1 }, (_, i) => L.yaw + L.swing * Math.sin((2 * Math.PI * i) / FRAMES))
  const widest = Math.max(...yaws.map((yaw) => (x1 - x0) * Math.cos(rad(yaw)) + (z1 - z0) * Math.sin(rad(yaw))))
  const size = Math.min(1, (L.w - 24) / widest)
  const look = (yaw) => camera(L, yaw, (x0 + x1) / 2, (z0 + z1) / 2, size)
  const rest = look(L.yaw + turn * L.swing)
  const poses = yaws.map(look)

  // The flag on the busiest day has to clear the heading and stay in the picture wherever
  // that day falls, in every position of the swing. Lower the whole trace until it does.
  const tag = text(`${thousands(top.count)} on ${top.weekday} ${top.day} ${top.month}`, L.tag, 600, 'middle')
  const flag = { half: tag.width / 2 + 10, rise: L.tag * 1.35 + 22 }
  const T = L.title
  const lines = T.lines.map((line) => text(line, T.sub))
  const heading = { right: T.x + Math.max(...lines.map((l) => l.width)) + 14, bottom: T.y + T.lead * lines.length + 16 }
  const tip = { x: (top.day - 0.5) * L.day, z: top.i * L.lane + L.thick / 2 }
  const share = (count) => count / Math.max(top.count, 8)
  let peak = L.peak
  let nudge = 0
  for (; peak > 40; peak -= 5) {
    const tips = poses.map((c) => c.at(tip.x, peak, tip.z))
    const xs = tips.map((t) => t[0])
    nudge = Math.max(0, flag.half + 12 - Math.min(...xs)) - Math.max(0, Math.max(...xs) + flag.half + 12 - L.w)
    // Lift it over any other beat it would cover.
    const [restX, restY] = rest.at(tip.x, peak, tip.z)
    flag.lift = Math.max(0, ...all.filter((b) => b.count).map((b) => {
      const [x, y] = rest.at((b.day - 0.5) * L.day, peak * share(b.count), b.i * L.lane)
      return Math.abs(x - restX - nudge) < flag.half + 6 ? restY - y : 0
    }))
    if (tips.every(([x, y]) => y - flag.rise - flag.lift > 12 && (x + nudge - flag.half > heading.right || y - flag.rise - flag.lift > heading.bottom))) break
  }
  const height = (count) => (count ? Math.max(3, share(count) * peak) : 0)

  let css = ''
  let defs = ''
  let planes = 0
  // Registers how a plane moves as the scene turns, and gives the class that does it.
  const turning = (pose) => {
    const name = `t${planes++}`
    css += `@keyframes ${name}{${poses.map((c, i) => `${n((100 * i) / FRAMES, 2)}%{transform:${pose(c)}}`).join('')}}.${name}{animation-name:${name}}`
    return name
  }
  // A group lying on one plane of the scene.
  const plane = (pose, body, name = motion && turning(pose)) =>
    `<g${motion ? ` class="turn ${name}"` : ''} transform="${pose(rest)}">${body}</g>`
  const steps = Array.from({ length: RIDGE }, (_, k) => {
    const pose = (c) => c.behind((L.thick * (RIDGE - k)) / RIDGE)
    return { pose, name: motion && turning(pose) }
  })

  // Its ruling: a fine line a day, a bold line every five days, a line between months.
  let fine = ''
  let bold = ''
  for (let d = 0; d <= 31; d++) {
    const line = `M${n(d * L.day)} ${n(z0)}V${n(z1)}`
    if (d % 5) fine += line
    else bold += line
  }
  for (let i = 0; i < 12; i++) fine += `M${n(x0)} ${n((i - 0.5) * L.lane)}H${n(x1)}`
  const box = `M${n(x0)} ${n(z0)}H${n(x1)}V${n(z1)}H${n(x0)}Z`
  const labels = months.map((m, i) => {
    const y = i * L.lane + L.label * 0.36
    const tone = m.now ? 'now' : m.total ? 'ink' : 'soft'
    const weight = m.total ? 600 : 400
    return `<g class="${tone}"><g transform="translate(${n(x0 + 12)} ${n(y)})">${text(m.name, L.label, weight).svg}</g>`
      + `<g transform="translate(-12 ${n(y)})">${m.total ? text(thousands(m.total), L.label, weight, 'end').svg : ''}</g></g>`
  }).join('')

  let scene = plane((c) => c.end(x0), `<path class="rim" d="M${n(z0)} 0H${n(z1)}V7H${n(z0)}Z"/>`)
    + plane((c) => c.upright(z1), `<path class="rim" d="M${n(x0)} 0H${n(x1)}V7H${n(x0)}Z"/>`)
    + plane((c) => c.floor(), `<path class="paper" d="${box}"/><path class="fine" d="${fine}"/><path class="bold" d="${bold}"/>${labels}`)

  // The months, back to front: a thin line at rest, a solid ridge wherever there were
  // contributions. A ridge is its outline set several times, closely, behind a lit front.
  months.forEach((m, i) => {
    const front = i * L.lane + L.thick / 2
    const end = m.beats.length * L.day
    const tone = m.now ? ' is-now' : ''
    const grow = motion ? ` class="grow" style="animation-delay:${n(0.15 + i * 0.07, 2)}s"` : ''
    const runs = m.beats.reduce((list, b, at) => {
      if (b.count && m.beats[at - 1]?.count) list.at(-1).push(b)
      else if (b.count) list.push([b])
      return list
    }, [])
    const outline = runs.map((run) => `M${n((run[0].day - 1) * L.day)} 0${run.map((b) => beat((b.day - 0.5) * L.day, height(b.count), L.day)).join('')}`)
    let body = `<path class="rest${tone}" d="M0 0H${n(end)}"/>`
    if (runs.length) {
      defs += `<path id="m${i}" d="${outline.map((d) => `${d}Z`).join('')}"/>`
      for (const { pose, name } of steps) body += plane(pose, `<g${grow}><use href="#m${i}" class="side${tone}"/></g>`, name)
      body += `<g${grow}><use href="#m${i}" class="wall${tone}"/><path class="edge${tone}" d="${outline.join('')}"/></g>`
    }
    scene += plane((c) => c.upright(front), body)
    if (m.now) scene += plane((c) => c.facing(end, 0, front), `<circle class="dot halo" r="5"/><circle class="dot" r="5"/>`)
  })

  if (top.count) {
    scene += plane(
      (c) => c.facing(tip.x, peak * share(top.count), tip.z),
      `<g class="tag${motion ? ' late' : ''}"><path class="stem" d="M0 -3V${n(-16 - flag.lift)}"/><rect class="flag" x="${n(nudge - flag.half)}" y="${n(-20 - flag.lift - L.tag * 1.35)}" width="${n(flag.half * 2)}" height="${n(L.tag * 1.35 + 6)}" rx="5"/><g transform="translate(${n(nudge)} ${n(-14 - flag.lift - L.tag * 0.5)})">${tag.svg}</g></g>`,
    )
  }

  const title = `<g class="title" transform="translate(${T.x} ${T.y})">${text(thousands(total), T.size, 600, 'start', -0.03).svg}</g>`
    + lines.map((line, i) => `<g class="${i ? 'sub' : 'title'}" transform="translate(${T.x + 2} ${n(T.y + T.lead * (i + 1) + 4)})">${line.svg}</g>`).join('')

  const colours = (t) => `.panel{fill:${t.panel}}.paper{fill:${t.paper}}.rim{fill:${t.rim}}.fine{stroke:${t.fine}}.bold{stroke:${t.bold}}`
    + `.ink{fill:${t.ink}}.soft{fill:${t.soft}}.now,.dot{fill:${t.now}}.rest{stroke:${t.rest}}.rest.is-now{stroke:${t.now}}`
    + `.side{fill:${t.side};stroke:${t.side}}.wall{fill:${t.wall}}.edge{stroke:${t.edge}}.edge.is-now{stroke:${t.nowEdge}}`
    + `.side.is-now{fill:${t.nowSide};stroke:${t.nowSide}}.wall.is-now{fill:${t.now}}`
    + `.title{fill:${t.title}}.sub{fill:${t.sub}}.tag{fill:${t.tag}}.stem{stroke:${t.ink}}.flag{fill:${t.flag}}`
  const style = (theme === 'auto'
    ? `${colours(THEMES.light)}@media (prefers-color-scheme:dark){${colours(THEMES.dark)}}`
    : colours(THEMES[theme]))
    + `.fine,.bold,.rest,.edge,.stem{fill:none}.fine{stroke-width:.8}.bold{stroke-width:1.3}.rest{stroke-width:1.6}`
    + `.edge{stroke-width:${L.edge};stroke-linejoin:round}.side{stroke-width:.8;stroke-linejoin:round}.stem{stroke-width:1.3}`
    + (motion
      ? `.turn{animation:${SWAY_SECONDS}s linear ${SWAYS}}`
        + `.grow{animation:grow .7s cubic-bezier(.2,.8,.2,1) backwards}@keyframes grow{from{transform:scaleY(0)}}`
        + `.late{animation:late .4s ease-out 1.3s backwards}@keyframes late{from{opacity:0}}`
        + `.halo{animation:beat 1.2s ease-out ${Math.round((SWAY_SECONDS * SWAYS) / 1.2)}}@keyframes beat{from{transform:scale(1);opacity:.7}to{transform:scale(3.4);opacity:0}}`
        + css + `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`
      : '')

  const label = `${thousands(total)} GitHub contributions in twelve months, drawn as a heart trace in 3D. `
    + (top.count ? `The busiest day was ${top.weekday} ${top.day} ${top.month} with ${thousands(top.count)}.` : 'No contributions yet.')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${L.w} ${L.h}" width="${L.w}" height="${L.h}" role="img" aria-label="${label}">`
    + `<style>${style}</style><defs>${defs}</defs><rect class="panel" width="${L.w}" height="${L.h}" rx="12"/>${scene}${title}</svg>\n`
}

export const FILES = {
  'light.svg': { layout: 'wide', theme: 'light', motion: true },
  'dark.svg': { layout: 'wide', theme: 'dark', motion: true },
  'phone.svg': { layout: 'phone', theme: 'auto', motion: true },
  'still.svg': { layout: 'wide', theme: 'auto', motion: false },
  'still-phone.svg': { layout: 'phone', theme: 'auto', motion: false },
}

async function main() {
  const args = process.argv.slice(2)
  const fromFile = args[0] === '--data'
  const [source, out] = fromFile ? args.slice(1) : args
  if (!source || !out) throw new Error('Usage: node scripts/pulse.mjs <login> <out-dir>, or --data <days.json> <out-dir>')
  const days = fromFile ? JSON.parse(readFileSync(source, 'utf8')) : await fetchDays(source, process.env.GITHUB_TOKEN)
  const months = toMonths(days)
  mkdirSync(out, { recursive: true })
  for (const [name, options] of Object.entries(FILES)) writeFileSync(join(out, name), draw(months, options))
  console.log(`${thousands(months.reduce((sum, m) => sum + m.total, 0))} contributions drawn, ${months[0].name} to ${months[11].name}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
