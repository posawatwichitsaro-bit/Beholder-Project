import { BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, ShaderMaterial, Vector3 } from 'three'
import { faceLabel, type Die } from './plan.ts'
import { bevelRadius, shapeOf } from './shapes.ts'

export const labels = ['0', ...Array.from({ length: 20 }, (_, i) => String(i + 1)),
  ...Array.from({ length: 10 }, (_, i) => i + '0')]
const cells = 6

/** One mipmapped mask for every inscription, with enough padding for minification. */
function inscriptions() {
  const canvas = document.createElement('canvas')
  const cell = 128
  canvas.width = canvas.height = cells * cell
  const pen = canvas.getContext('2d')!
  pen.fillStyle = 'white'
  pen.font = 'bold 88px Georgia, serif'
  pen.textAlign = 'center'
  labels.forEach((text, i) => {
    const x = (i % cells + .5) * cell
    const y = (Math.floor(i / cells) + .5) * cell
    const metrics = pen.measureText(text)
    pen.fillText(text, x, y + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2, 97)
    if (text === '6' || text === '9') pen.fillRect(x - 19, y + 39, 38, 6)
  })
  const texture = new CanvasTexture(canvas)
  texture.flipY = false
  return texture
}

const scale: Record<number, number> = { 4: 1.42, 6: 1.36, 8: 1.2, 10: .86, 12: .98, 20: .76 }
const geometries = new Map<string, BufferGeometry>()

/** Offset a smaller polyhedron along its face normals. Join neighbouring
 * offsets with polished strips and close the gaps at each shared corner. */
export function bevel(die: Die) {
  const key = die.sides + (die.percentile === 'tens' ? 't' : '')
  const cached = geometries.get(key)
  if (cached) return cached
  const positions: number[] = [], normals: number[] = [], ink: number[] = []
  const vertices: { point: Vector3; normals: Vector3[] }[] = []
  const edges = new Map<string, Vector3>()
  const radius = bevelRadius(die.sides)
  const offset = (point: Vector3, normal: Vector3) => point.clone().multiplyScalar(1 - radius).addScaledVector(normal, radius)
  function vertex(p: Vector3, n: Vector3, u = 0, v = 0, label = -1) {
    positions.push(p.x, p.y, p.z)
    normals.push(n.x, n.y, n.z)
    ink.push(u, v, label)
  }
  const shape = shapeOf(die.sides)
  shape.faces.concat(shape.caps).forEach(({ normal, center, up, corners }, i) => {
    const right = up.clone().cross(normal)
    const relative = (p: Vector3) => p.clone().sub(center)
    const angle = (p: Vector3) => Math.atan2(relative(p).dot(up), relative(p).dot(right))
    const loop = [...corners].sort((a, b) => angle(a) - angle(b))
    const ids = loop.map(point => {
      const id = vertices.findIndex(v => v.point.distanceToSquared(point) < 1e-10)
      if (id < 0) return vertices.push({ point, normals: [normal] }) - 1
      vertices[id].normals.push(normal)
      return id
    })
    const label = i >= die.sides ? -1 : labels.indexOf(faceLabel(die.sides, i + 1, die.percentile))
    const size = scale[die.sides]
    loop.forEach((a, j) => {
      const k = (j + 1) % loop.length
      const b = loop[k]
      for (const p of [center, a, b]) {
        const q = relative(p)
        vertex(offset(p, normal), normal, q.dot(right) / size, -q.dot(up) / size, label)
      }
      const edge = [ids[j], ids[k]].sort().join(',')
      const other = edges.get(edge)
      if (!other) { edges.set(edge, normal); return }
      const x = offset(a, normal), y = offset(b, normal)
      const z = offset(a, other), w = offset(b, other)
      vertex(y, normal); vertex(x, normal); vertex(z, other)
      vertex(y, normal); vertex(z, other); vertex(w, other)
    })
  })
  for (const { point, normals: ring } of vertices) {
    const axis = point.clone().normalize()
    const u = axis.clone().cross(ring[0]).normalize(), v = axis.clone().cross(u)
    const angle = (n: Vector3) => Math.atan2(n.dot(v), n.dot(u))
    ring.sort((a, b) => angle(a) - angle(b))
    ring.forEach((n, i) => {
      const next = ring[(i + 1) % ring.length]
      vertex(offset(point, axis), axis)
      vertex(offset(point, n), n)
      vertex(offset(point, next), next)
    })
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  geometry.setAttribute('ink', new Float32BufferAttribute(ink, 3))
  geometries.set(key, geometry)
  return geometry
}

const palettes = {
  normal: ['#071328', '#12b6ab'],
  critical: ['#411404', '#ffbd32'],
  fumble: ['#28051c', '#ef3c36']
}
let atlas: CanvasTexture | undefined
const materials = new Map<string, ShaderMaterial>()

/** Approximate light through coloured resin with a view-dependent inner
 * layer. This avoids a framebuffer copy and another pass for transmission. */
export function resin(outcome: keyof typeof palettes) {
  const old = materials.get(outcome)
  if (old) return old
  const [deep, clear] = palettes[outcome]
  const material = new ShaderMaterial({
    uniforms: {
      deep: { value: new Color(deep) }, clearTint: { value: new Color(clear) },
      atlas: { value: atlas ??= inscriptions() }
    },
    vertexShader: `
      attribute vec3 ink;
      varying vec3 mark, n, p;
      void main() {
        mark = ink;
        n = normalMatrix * mat3(instanceMatrix) * normal;
        p = position + .24 * (vec3(0.,0.,1.) * mat3(modelViewMatrix * instanceMatrix));
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      uniform sampler2D atlas;
      uniform vec3 deep, clearTint;
      varying vec3 mark, n, p;
      void main() {
        vec3 N = normalize(n);
        float light = max(dot(N,normalize(vec3(-.55,.8,.75))),0.);
        float rim = pow(1.-clamp(N.z,0.,1.), 2.);
        float swirl = sin(8.*p.x+6.*p.z+2.*sin(5.*p.y+3.*p.x));
        float vein = pow(.5+.5*swirl, 6.);
        float pool = .5+.5*sin(5.*p.y-4.*p.z+swirl);
        vec3 color = deep + clearTint * (.055+.23*pool+.17*vein) * (.22+light);
        color += clearTint * rim * (.4+.6*pool);
        vec3 grid = p*16.;
        vec3 seed = fract(floor(grid)*vec3(.1031,.11369,.13787));
        seed += dot(seed,seed.yzx+19.19);
        vec3 flakes = fract(grid)-.2-.6*fract((seed.xxy+seed.yzz)*seed.zyx);
        float glint = 1.-smoothstep(.045,.18,length(flakes));
        color += glint*vec3(.96,.59,.16);
        if(mark.z < 0.) color += vec3(.032,.059,.073) * (.28+light);
        vec3 R = reflect(vec3(0.,0.,-1.),N);
        float windowLight = smoothstep(.68,.77,R.y) * (1.-smoothstep(.3,.9,abs(R.x+.32)));
        color += vec3(.52,.76,.96) * windowLight * (.16+rim);
        color += vec3(1.,.9,.65)*pow(max(dot(R, normalize(vec3(-.48,.58,.66))),0.),32.);
        color += vec3(.23,.43,.54)*pow(max(dot(R, normalize(vec3(.85,-.44,-.25))),0.),18.);
        vec2 cell = vec2(mod(mark.z,6.),floor(mark.z/6.));
        vec2 uv = (cell+.5+clamp(mark.xy,-.46,.46))/6.;
        float mask = texture2D(atlas,uv).a;
        float edge = texture2D(atlas,uv+vec2(.002,-.003)).a;
        if(mark.z >= 0. && max(abs(mark.x),abs(mark.y)) < .46) {
          color *= 1.-.85*edge;
          vec3 gold = mix(vec3(.58,.25,.055),vec3(1.,.85,.48),min(1.,.22+light+N.z*.44));
          gold *= .48 + .52*smoothstep(.79,.96,N.z);
          color = mix(color,gold,mask);
        }
        gl_FragColor = vec4(color,1.);
        #include <colorspace_fragment>
      }`
  })
  materials.set(outcome, material)
  return material
}
