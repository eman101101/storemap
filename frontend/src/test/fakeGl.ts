/**
 * A WebGL 2 context that draws nothing and remembers everything, for tests of
 * the 3D scene (GlScene in lib/threeScene.ts) where there is no GPU. three.js
 * is told what it needs to hear to set a renderer up — a context that loses
 * nothing, compiles everything, and has no uniforms — and what the scene then
 * asks of the GPU is kept, call by call: `calls` holds the name of every
 * method called, in order, with its arguments.
 *
 * Hand it to a canvas in a test (and put the original back afterwards):
 *
 *     const gl = fakeGl();
 *     vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl.context);
 */
import { vi } from 'vitest';

/** What the scene asked of the GPU, in order. */
export interface GlCall {
  name: string;
  args: unknown[];
}

export function fakeGl(): { context: unknown; calls: GlCall[]; draws: () => number; uploads: () => number; restore: () => void } {
  const calls: GlCall[] = [];
  const constants = new Map<string, number>();
  const names = new Map<number, string>();
  let made = 0;

  const constant = (name: string): number => {
    let value = constants.get(name);
    if (value === undefined) {
      value = 0x1000 + constants.size; // any distinct number: it only ever comes back
      constants.set(name, value);
      names.set(value, name);
    }
    return value;
  };

  const parameter = (pname: number): unknown => {
    const name = names.get(pname) ?? String(pname);
    if (name === 'VERSION') return 'WebGL 2.0 (a stand-in)';
    if (name === 'SHADING_LANGUAGE_VERSION') return 'WebGL GLSL ES 3.00 (a stand-in)';
    if (name === 'VENDOR' || name === 'RENDERER') return 'a stand-in';
    if (name === 'VIEWPORT' || name === 'SCISSOR_BOX') return new Int32Array(4);
    if (/^MAX_/.test(name)) return name.includes('TEXTURE_SIZE') || name.includes('TEXTURE_IMAGE_UNITS') ? 16 : 4096;
    return 0;
  };

  const method = (name: string, answer?: (args: unknown[]) => unknown) => (...args: unknown[]) => {
    calls.push({ name, args });
    if (name.startsWith('draw')) return undefined;
    if (/^create/.test(name)) return { [name]: ++made };
    if (name === 'getParameter') return parameter(args[0] as number);
    if (name === 'checkFramebufferStatus') return constant('FRAMEBUFFER_COMPLETE');
    if (name === 'getShaderParameter' || name === 'getProgramParameter') return /INFO_LOG_LENGTH|ACTIVE_/.test(String(names.get(args[1] as number))) ? 0 : true;
    if (name === 'getShaderPrecisionFormat') return { precision: 23, rangeMin: 127, rangeMax: 127 };
    if (name === 'getExtension') {
      // no optional extension is at hand, bar the one that gives a context back
      return args[0] === 'WEBGL_lose_context' ? { loseContext: () => calls.push({ name: 'loseContext', args: [] }) } : null;
    }
    if (name === 'getContextAttributes') return { alpha: true, antialias: true, depth: true, stencil: false, premultipliedAlpha: true };
    if (name === 'getError' || name === 'isContextLost') return 0;
    if (answer) return answer(args);
    return undefined;
  };

  const context = new Proxy({} as Record<string, unknown>, {
    get(target, prop: string) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      if (prop === 'canvas') return null;

      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return constant(prop);
      target[prop] = method(prop); // a method, made once and kept: three.js compares nothing of it
      return target[prop];
    },
  });

  return {
    context,
    calls,
    /** How many draw calls were made so far. */
    draws: () => calls.filter((c) => c.name.startsWith('draw')).length,
    /** How many buffers were filled so far — a geometry's data reaches the GPU only when it is new. */
    uploads: () => calls.filter((c) => c.name === 'bufferData' || c.name === 'bufferSubData').length,
    restore: () => vi.restoreAllMocks(),
  };
}
