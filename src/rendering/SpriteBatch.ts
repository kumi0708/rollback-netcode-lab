import {
  AdditiveBlending,
  BufferAttribute,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  ShaderMaterial,
  type Texture,
} from 'three';
import type { RGB } from './palette';
import type { Region } from './sprites';

const VERT = /* glsl */ `
attribute vec4 iRect;   // 中心xy, 幅, 高さ
attribute vec4 iUv;
attribute vec4 iColor;
attribute vec2 iMisc;   // 回転, 単色化の割合
varying vec2 vUv;
varying vec4 vColor;
varying float vTint;
void main() {
  vec2 p = position.xy * iRect.zw;
  float c = cos(iMisc.x), s = sin(iMisc.x);
  p = vec2(p.x * c - p.y * s, p.x * s + p.y * c) + iRect.xy;
  vUv = iUv.xy + (position.xy + 0.5) * iUv.zw;
  vColor = iColor;
  vTint = iMisc.y;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vColor;
varying float vTint;
void main() {
  vec4 t = texture2D(map, vUv);
  vec3 rgb = mix(t.rgb * vColor.rgb, vColor.rgb, vTint);
  float a = t.a * vColor.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(rgb, a);
}`;

/** 毎フレーム書き直す即時モードの四角形バッチ。1バッチ = 1ドローコール。 */
export class SpriteBatch {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly rect: InstancedBufferAttribute;
  private readonly uv: InstancedBufferAttribute;
  private readonly color: InstancedBufferAttribute;
  private readonly misc: InstancedBufferAttribute;
  private count = 0;

  constructor(
    texture: Texture,
    private readonly capacity: number,
    additive: boolean,
    order: number,
  ) {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3),
    );
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const attribute = (size: number): InstancedBufferAttribute => {
      const a = new InstancedBufferAttribute(new Float32Array(capacity * size), size);
      a.setUsage(DynamicDrawUsage);
      return a;
    };
    this.rect = attribute(4);
    this.uv = attribute(4);
    this.color = attribute(4);
    this.misc = attribute(2);
    geometry.setAttribute('iRect', this.rect);
    geometry.setAttribute('iUv', this.uv);
    geometry.setAttribute('iColor', this.color);
    geometry.setAttribute('iMisc', this.misc);
    geometry.instanceCount = 0;
    const material = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { map: { value: texture } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: DoubleSide,
      blending: additive ? AdditiveBlending : NormalBlending,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
  }

  begin(): void {
    this.count = 0;
  }

  add(region: Region, x: number, y: number, w: number, h: number, rotation: number, color: RGB, alpha: number, tint = 0): void {
    if (this.count >= this.capacity || alpha <= 0) return;
    const i = this.count++;
    this.rect.setXYZW(i, x, y, w, h);
    this.uv.setXYZW(i, region.u, region.v, region.w, region.h);
    this.color.setXYZW(i, color[0], color[1], color[2], alpha);
    this.misc.setXY(i, rotation, tint);
  }

  end(): void {
    this.mesh.geometry.instanceCount = this.count;
    for (const a of [this.rect, this.uv, this.color, this.misc]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.count * a.itemSize);
      a.needsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
