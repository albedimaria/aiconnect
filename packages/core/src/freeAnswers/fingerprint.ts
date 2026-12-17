// The fingerprint of the visitor's device that the free answers send to TensorPass's gateway (the owner's decision of
// 17 December 2026). It reads traits a private window, another browser profile or a cleared storage leaves as they
// were: how the device draws a line of text on a canvas, the graphics card WebGL names, how the audio stack renders a
// tone, the screen, the processor's cores, the memory, the time zone, the languages and the fonts installed. The
// browser's version is left out, so an update keeps the same fingerprint. The traits never leave the page: the gateway
// receives their SHA-256 only. A trait the browser does not
// give, or one that fails, counts as absent, so the fingerprint is computed on every browser.

const FONTS = [
  'Arial', 'Arial Black', 'Calibri', 'Cambria', 'Comic Sans MS', 'Consolas', 'Courier New', 'Georgia', 'Helvetica',
  'Helvetica Neue', 'Menlo', 'Monaco', 'Noto Sans', 'Roboto', 'Segoe UI', 'SF Pro Text', 'Tahoma', 'Times New Roman',
  'Trebuchet MS', 'Ubuntu', 'Verdana',
];
const FALLBACKS = ['monospace', 'serif', 'sans-serif'];
const PROBE_TEXT = 'mmmmmmmmmmlli1|WMwQ@#';
const AUDIO_SAMPLES = 5000;
const AUDIO_WAIT_MS = 400;

const attempt = <T>(read: () => T): T | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

function canvasTrait(): string | null {
  return attempt(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 60;
    const context = canvas.getContext('2d');
    if (!context) {
      return null;
    }
    context.textBaseline = 'top';
    context.font = '16px Arial';
    context.fillStyle = '#f60';
    context.fillRect(100, 1, 62, 20);
    context.fillStyle = '#069';
    context.fillText('TensorPass, 17 déc. ✓ 🙂', 2, 15);
    context.fillStyle = 'rgba(102, 204, 0, 0.7)';
    context.fillText('TensorPass, 17 déc. ✓ 🙂', 4, 17);
    return canvas.toDataURL();
  });
}

function webglTrait(): string | null {
  return attempt(() => {
    const gl = document.createElement('canvas').getContext('webgl') as WebGLRenderingContext | null;
    if (!gl) {
      return null;
    }
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return `${vendor}|${renderer}|${gl.getParameter(gl.MAX_TEXTURE_SIZE)}`;
  });
}

function fontTrait(): string | null {
  return attempt(() => {
    const context = document.createElement('canvas').getContext('2d');
    if (!context) {
      return null;
    }
    const width = (font: string) => {
      context.font = `72px ${font}`;
      return context.measureText(PROBE_TEXT).width;
    };
    const base = FALLBACKS.map(width);
    return FONTS.filter((font) => FALLBACKS.some((fallback, index) => width(`'${font}', ${fallback}`) !== base[index]))
      .join(',');
  });
}

// The sum of a tone rendered through a compressor, which differs with the audio stack and the processor.
async function audioTrait(): Promise<string | null> {
  const Offline = (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Offline) {
    return null;
  }
  try {
    const context = new Offline(1, AUDIO_SAMPLES, 44_100);
    const oscillator = context.createOscillator();
    oscillator.type = 'triangle';
    oscillator.frequency.value = 10_000;
    const compressor = context.createDynamicsCompressor();
    oscillator.connect(compressor);
    compressor.connect(context.destination);
    oscillator.start(0);
    const rendering = context.startRendering().then((buffer) => {
      const samples = buffer.getChannelData(0);
      let sum = 0;
      for (let index = 4500; index < AUDIO_SAMPLES; index += 1) {
        sum += Math.abs(samples[index]);
      }
      return sum.toFixed(6);
    });
    const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), AUDIO_WAIT_MS));
    return await Promise.race([rendering, late]);
  } catch {
    return null;
  }
}

function deviceTraits(): Record<string, unknown> {
  const nav = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  const screen = globalThis.screen as Screen | undefined;
  return {
    screen: screen ? [screen.width, screen.height, screen.colorDepth] : null,
    ratio: globalThis.devicePixelRatio ?? null,
    cores: nav?.hardwareConcurrency ?? null,
    memory: nav?.deviceMemory ?? null,
    touch: nav?.maxTouchPoints ?? null,
    platform: nav?.platform ?? null,
    languages: nav?.languages ? [...nav.languages] : null,
    zone: attempt(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
  };
}

// The SHA-256 of the text, in base64url.
async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

let computed: Promise<string> | null = null;

/** The device's fingerprint, computed once for the page. */
export function visitorFingerprint(): Promise<string> {
  computed ??= (async () => {
    const hasDocument = typeof document !== 'undefined';
    const traits = {
      ...deviceTraits(),
      canvas: hasDocument ? canvasTrait() : null,
      webgl: hasDocument ? webglTrait() : null,
      fonts: hasDocument ? fontTrait() : null,
      audio: await audioTrait(),
    };
    return sha256(JSON.stringify(traits));
  })();
  return computed;
}
