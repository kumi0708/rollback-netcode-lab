import { DataTexture, DoubleSide, Mesh, NearestFilter, LinearMipmapLinearFilter, PlaneGeometry, RGBAFormat, ShaderMaterial, Vector3 } from 'three';
import { TUNING } from '../game/simulation/constants';
import type { FloorTextures } from './sprites';

export const MAX_LIGHTS = 24;

const FRAG = /* glsl */ `
#define LIGHTS ${MAX_LIGHTS}
uniform sampler2D albedo;
uniform sampler2D emissive;
uniform vec2 texel;
uniform float time;
uniform float glow;
uniform int lightCount;
uniform vec3 lightPos[LIGHTS];   // xy, 半径
uniform vec3 lightColor[LIGHTS];
varying vec2 vUv;
void main() {
  vec4 base = texture2D(albedo, vUv);
  vec4 em = texture2D(emissive, vUv);
  // 高さ(A)の差分から法線を作り、動く光で床の継ぎ目と壁の縁を浮かせる
  float hx = texture2D(albedo, vUv + vec2(texel.x, 0.0)).a - texture2D(albedo, vUv - vec2(texel.x, 0.0)).a;
  float hy = texture2D(albedo, vUv + vec2(0.0, texel.y)).a - texture2D(albedo, vUv - vec2(0.0, texel.y)).a;
  vec3 n = normalize(vec3(-hx * 1.8, -hy * 1.8, 1.0));
  // 照明もテクセル単位で計算し、ピクセルアートの粒を揃える
  vec2 world = (floor(vUv / texel) + 0.5) * 2.0;
  vec3 light = vec3(0.82, 0.88, 1.05);
  for (int i = 0; i < LIGHTS; i++) {
    if (i >= lightCount) break;
    vec3 l = vec3(lightPos[i].xy - world, 26.0);
    float d = length(l);
    float f = max(0.0, 1.0 - d / lightPos[i].z);
    light += lightColor[i] * f * f * max(0.0, dot(n, l / d)) * (0.6 + glow * 2.6);
  }
  vec2 c = vUv - 0.5;
  float vignette = 1.0 - dot(c, c) * 0.75;
  float pulse = 0.74 + 0.26 * sin(time * 1.6 + em.a * 6.2831);
  vec3 rgb = base.rgb * light * vignette + em.rgb * pulse * (0.35 + glow * 0.75);
  gl_FragColor = vec4(rgb, 1.0);
}`;

export interface Light {
  x: number;
  y: number;
  radius: number;
  r: number;
  g: number;
  b: number;
}

export class Floor {
  readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  private readonly textures: DataTexture[];

  constructor(source: FloorTextures) {
    const make = (data: Uint8Array): DataTexture => {
      const t = new DataTexture(data as Uint8Array<ArrayBuffer>, source.width, source.height, RGBAFormat);
      t.magFilter = NearestFilter;
      t.minFilter = LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      t.needsUpdate = true;
      return t;
    };
    this.textures = [make(source.albedo), make(source.emissive)];
    const material = new ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: FRAG,
      uniforms: {
        albedo: { value: this.textures[0] },
        emissive: { value: this.textures[1] },
        texel: { value: [1 / source.width, 1 / source.height] },
        time: { value: 0 },
        glow: { value: 1 },
        lightCount: { value: 0 },
        lightPos: { value: Array.from({ length: MAX_LIGHTS }, () => new Vector3()) },
        lightColor: { value: Array.from({ length: MAX_LIGHTS }, () => new Vector3()) },
      },
      depthTest: false,
      depthWrite: false,
      side: DoubleSide,
    });
    const geometry = new PlaneGeometry(TUNING.arenaWidth, TUNING.arenaHeight);
    // world は y が下向き。uv も上端を 0 に揃える
    const uv = geometry.getAttribute('uv');
    const position = geometry.getAttribute('position');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, position.getX(i) / TUNING.arenaWidth + 0.5, position.getY(i) / TUNING.arenaHeight + 0.5);
    this.mesh = new Mesh(geometry, material);
    this.mesh.position.set(TUNING.arenaWidth / 2, TUNING.arenaHeight / 2, 0);
    this.mesh.renderOrder = 0;
  }

  update(time: number, glow: number, lights: readonly Light[]): void {
    const u = this.mesh.material.uniforms as Record<string, { value: unknown }>;
    u.time!.value = time;
    u.glow!.value = glow;
    const count = Math.min(MAX_LIGHTS, lights.length);
    u.lightCount!.value = count;
    const pos = u.lightPos!.value as Vector3[];
    const color = u.lightColor!.value as Vector3[];
    for (let i = 0; i < count; i++) {
      const l = lights[i]!;
      pos[i]!.set(l.x, l.y, l.radius);
      color[i]!.set(l.r, l.g, l.b);
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    for (const t of this.textures) t.dispose();
  }
}
