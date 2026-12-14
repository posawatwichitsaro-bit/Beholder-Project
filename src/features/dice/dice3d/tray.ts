import {
  InstancedMesh, Object3D, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, WebGLRenderer
} from 'three'
import type { Die } from './plan.ts'
import { duration, pose, throwPlan } from './motion.ts'
import { bevel, resin } from './resin.ts'
import { wood } from './wood.ts'
import { playDiceSound } from '../sound.ts'

export type Outcome = 'critical' | 'fumble' | 'normal'
export const rollMs = duration * 1000

const scene = new Scene()
const camera = new OrthographicCamera(-1, 1, 1, -1, .1, 120)
camera.position.set(0, -9, 48)
camera.lookAt(0, 0, .75)
let renderer: WebGLRenderer | undefined
let finish: (() => void) | undefined
let frameId = 0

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

export function playDice(host: HTMLElement, list: Die[], outcome: Outcome, sound = false) {
  const view = renderer ??= setup()
  stopDice()
  const width = Math.max(1, Math.min(window.innerWidth - 24, list.length > 6 ? 480 : host.clientWidth))
  const height = list.length > 6 ? Math.min(240, Math.max(170, list.length * 12)) : host.clientHeight
  host.style.width = width + 'px'
  host.style.height = height + 'px'
  host.appendChild(view.domElement)
  view.setPixelRatio(Math.min(window.devicePixelRatio || 1, list.length > 24 ? 1 : 2))
  view.setSize(width, height, false)
  const aspect = width / height
  const { paths, impacts, rows, columns } = throwPlan(list, aspect)
  const half = Math.max(rows * 1.2 + .27, (columns * 1.21 + .26) / aspect)
  Object.assign(camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half })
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
      die.updateMatrix()
      mesh.setMatrixAt(index, die.matrix)
      const size = 3.24 + z * .72
      footprint.position.set(die.position.x + .21 + z * .18, die.position.y - .24 - z * .18, 0)
      footprint.scale.set(size, size, 1 / (1 + 2.5 * z))
      footprint.updateMatrix()
      shadows.setMatrixAt(i, footprint.matrix)
    })
    shadows.instanceMatrix.needsUpdate = true
    for (const group of groups.values()) group.instanceMatrix.needsUpdate = true
    view.render(scene, camera)
  }

  draw(0)
  if (sound) playDiceSound(rate => wood(impacts, rate))
  const start = performance.now()
  return new Promise<void>(resolve => {
    finish = resolve
    function frame(now: number) {
      const time = Math.max(0, (now - start) / 1000)
      draw(time)
      if (time < duration) frameId = requestAnimationFrame(frame)
      else { finish = undefined; resolve() }
    }
    frameId = requestAnimationFrame(frame)
  })
}

export function stopDice() {
  cancelAnimationFrame(frameId)
  renderer?.domElement.remove()
  clear()
  finish?.()
  finish = undefined
}
