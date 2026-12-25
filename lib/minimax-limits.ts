export const H3_MODEL = 'MiniMax-H3';
export const H3_MAX_AUDIOS = 3;
export const H3_MAX_AUDIO_BYTES = 15 * 1024 * 1024;
export const H3_MAX_AUDIO_SECONDS = 15;
export const H3_MAX_ASSETS = 12;
export const H3_MAX_BODY_BYTES = 64 * 1024 * 1024;

export const frameModes = ['reference', 'first_frame', 'last_frame', 'first_last'] as const;
export type MinimaxFrameMode = typeof frameModes[number];

const outputSizes: Record<string, Record<string, string>> = {
  '768P': {
    '16:9': '1344x768', '9:16': '768x1344', '4:3': '1024x768',
    '3:4': '768x1024', '21:9': '1792x768', '1:1': '768x768',
  },
  '2K': {
    '16:9': '2560x1440', '9:16': '1440x2560', '4:3': '1920x1440',
    '3:4': '1440x1920', '21:9': '3360x1440', '1:1': '1440x1440',
  },
};

export const h3Ratios = Object.keys(outputSizes['768P']);
export const h3Resolutions = Object.keys(outputSizes);

export function minimaxSize(ratio: string, resolution: string) {
  if (h3Ratios.includes(ratio) && h3Resolutions.includes(resolution)) return outputSizes[resolution][ratio];
}

export function minimaxOutput(size: string) {
  for (const resolution of h3Resolutions) {
    const ratio = h3Ratios.find(key => outputSizes[resolution][key] === size);
    if (ratio) return { ratio, resolution };
  }
}
