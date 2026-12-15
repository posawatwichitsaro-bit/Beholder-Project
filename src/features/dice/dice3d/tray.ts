import {
  InstancedMesh, Object3D, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, WebGLRenderer
} from 'three'
import type { Die } from './plan.ts'
import { pose, throwPlan } from './motion.ts'
import { bevel, resin } from './resin.ts'
import { wood } from './wood.ts'
import { playDiceSound } from '../sound.ts'

export type Outcome = 'critical' | 'fumble' | 'normal'

const scene = new Scene()
const camera = new OrthographicCamera(-1, 1, 1, -1, .1, 120)
camera.position.set(0, -9, 48)
camera.lookAt(0, 0, .75)
let renderer: WebGLRenderer | undefined
let finish: (() => void) | undefined
let frameId = 0
let generation = 0

// Two soft lobes on the map: tight contact occlusion and a wider cast shadow.
// The footprint grows and fades in flight, without a shadow-map render pass.
const plane = new PlaneGeometry(1, 1)
const shadow = new ShaderMaterial({
  transparent: true, depthWrite: false,
  vertexShader: `
    varying vec2 coord;
    varying float opacity;
    void main() {
      coord = position.xy*2.;
      opacity = instanceMatrix[2][2];
      gl_Position = projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
    }`,
  fragmentShader: `
    varying vec2 coord;
    varying float opacity;
    void main() {
      vec2 contact = coord+vec2(.13,-.15);
      float ao = exp(-7.*dot(contact,contact));
      float lobe = max(0.,1.-dot(coord,coord));
      gl_FragColor = vec4(.04,.018,.012,opacity*(.55*ao+.43*lobe*lobe));
    }`
})

function setup() {
  const view = new WebGLRenderer({ antialias: true, alpha: true })
  view.domElement.className = 'dice-tray-3d'
  view.domElement.setAttribute('aria-hidden', 'true')
  Object.assign(window, { beholderDice: { renderer: view, scene } })
  return view
}

/** Keep immutable geometry and the atlas. Release per-throw instance buffers. */
function clear() {
  for (const mesh of scene.children) if (mesh instanceof InstancedMesh) mesh.dispose()
  scene.clear()
}

/** The dice get the width between the tool rail and the panels, centred like the total above them. */
function measure(host: HTMLElement, count: number) {
  const phone = window.innerWidth <= 760
  const full = Math.min(count < 3 ? 272 : 316, Math.max(150, window.innerHeight * .4))
  // In a fight the dice rest above the Action Bar (dice.css) and the total stays under the turn pieces (0.32.1).
  // Where that leaves less room the whole throw is drawn smaller; its motion is the same.
  const table = host.closest('.table')
  const turn = [...table?.querySelectorAll('.initiative-bar, .turn-banner') ?? []]
    .map(element => element.getBoundingClientRect().bottom).filter(bottom => bottom < window.innerHeight / 2)
  // Hung from the turn pieces (the DM's combat panel on a phone, dice.css), the throw may reach down to the screen's edge.
  const fromTop = host.parentElement && getComputedStyle(host.parentElement).getPropertyValue('--dice-anchor').trim() === 'top'
  const room = fromTop ? window.innerHeight - 16 - host.getBoundingClientRect().top
    : host.getBoundingClientRect().bottom - host.offsetTop - 8 - Math.max(0, ...turn)
  const height = turn.length || fromTop ? Math.min(full, Math.max(160, room)) : full
  if (phone) return { width: Math.max(1, window.innerWidth - 24), height, inset: 56 }
  const box = host.getBoundingClientRect()
  const centre = (box.left + box.right) / 2
  const dock = table?.querySelector(':scope > .hud-dock:not([hidden])')?.getBoundingClientRect()
  const right = dock?.width ? dock.left - 12 : window.innerWidth - 118
  return { width: Math.max(360, Math.min(1120, 2 * Math.min(centre - 78, right - centre)) * height / full), height }
}

/** `deadline` is the moment an attack needs its dice at rest. Other throws take their natural time. */
export async function playDice(host: HTMLElement, list: Die[], outcome: Outcome, sound = false, deadline?: number) {
  const cold = !renderer
  const view = renderer ??= setup()
  stopDice()
  const id = generation
  const tray = measure(host, list.length)
  const { width, height } = tray
  // Flight reaches above the resting area, over the space kept for the total.
  const headroom = Math.min(96, host.offsetTop)
  host.style.width = width + 'px'
  host.style.height = height + 'px'
  host.appendChild(view.domElement)
  Object.assign(view.domElement.style, { top: -headroom + 'px', height: height + headroom + 'px' })
  view.setPixelRatio(Math.min(window.devicePixelRatio || 1, list.length > 24 ? 1 : 2))
  view.setSize(width, height + headroom, false)
  const left = () => Math.max(.65, (deadline! - performance.now()) / 1000)
  const { paths, impacts, half, duration } = throwPlan(list, tray, deadline === undefined ? undefined : left())
  const aspect = width / height
  Object.assign(camera, { left: -half * aspect, right: half * aspect, top: half * (1 + 2 * headroom / height), bottom: -half })
  camera.updateProjectionMatrix()

  const groups = new Map<ReturnType<typeof bevel>, InstancedMesh>()
  const dice = list.map(die => {
    const geometry = bevel(die)
    let mesh = groups.get(geometry)
    if (!mesh) {
      mesh = new InstancedMesh(geometry, resin(outcome), list.length)
      mesh.frustumCulled = false
      mesh.count = 0
      groups.set(geometry, mesh)
      scene.add(mesh)
    }
    return { mesh, index: mesh.count++ }
  })
  const shadows = new InstancedMesh(plane, shadow, list.length)
  shadows.frustumCulled = false
  scene.add(shadows)
  const die = new Object3D(), footprint = new Object3D()

  function draw(time: number) {
    paths.forEach((path, i) => {
      const { mesh, index } = dice[i]
      const z = pose(path, time, die.position, die.quaternion)
      // Read height from above: the die grows and lifts off its shadow.
      // Both cues vanish on the wood, so the settled faces stay undistorted.
      die.scale.setScalar(1 + .1 * z)
      footprint.position.set(die.position.x + .21 + z * .34, die.position.y - .24 - z * .3, 0)
      die.position.y += .6 * z
      die.updateMatrix()
      mesh.setMatrixAt(index, die.matrix)
      const size = 3.24 + z * .72
      footprint.scale.set(size, size, 1 / (1 + 2.5 * z))
      footprint.updateMatrix()
      shadows.setMatrixAt(i, footprint.matrix)
    })
    shadows.instanceMatrix.needsUpdate = true
    for (const group of groups.values()) group.instanceMatrix.needsUpdate = true
    view.render(scene, camera)
  }

  // Let the driver link the initial shader programs off the drawing path.
  if (cold) {
    await view.compileAsync(scene, camera)
    if (id !== generation) return
  }
  draw(0)
  // Board strike and HP clocks are independent. Compress the playback and
  // the matching impact times when an attack has a shorter visual budget.
  const budget = deadline === undefined ? duration : left()
  const speed = Math.max(1, duration / budget)
  if (sound) playDiceSound(rate => wood(impacts.map(hit => ({ ...hit, time: hit.time / speed })), rate))
  const start = performance.now()
  return new Promise<void>(resolve => {
    finish = resolve
    function frame(now: number) {
      const time = Math.max(0, (now - start) * speed / 1000)
      draw(time)
      if (time < duration) frameId = requestAnimationFrame(frame)
      else { finish = undefined; resolve() }
    }
    frameId = requestAnimationFrame(frame)
  })
}

export function stopDice() {
  generation++
  cancelAnimationFrame(frameId)
  renderer?.domElement.remove()
  clear()
  finish?.()
  finish = undefined
}
