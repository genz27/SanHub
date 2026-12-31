// Public /api/pricing snapshot (2026-12-31). Model names are opaque: a suffix
// need not be the resolution, and two variants can have different media limits.
export const MEAICC_MODEL = 'sd-2-c1';
export const meaiccRatios = ['16:9', '9:16', '1:1'];
const allRatios = [...meaiccRatios, '4:3', '3:4', '21:9'];

type Profile = {
  seconds: number[];
  outputs: Record<string, number>;
  images: number;
  videos: number;
  audios: number;
  ratios: string[];
  pairOnly?: boolean;
  maxMotionSeconds?: number;
  maxPrompt?: number;
};

const profiles = new Map<string, Profile>();

function add(
  ids: string[], resolution: string, from: number, to: number,
  images: number, videos: number, audios: number,
  overrides: Partial<Pick<Profile, 'seconds' | 'outputs' | 'ratios' | 'pairOnly' | 'maxMotionSeconds' | 'maxPrompt'>> = {}
) {
  const profile: Profile = {
    seconds: Array.from({ length: to - from + 1 }, (_, i) => from + i),
    outputs: { [resolution]: to }, images, videos, audios, ratios: meaiccRatios, ...overrides,
  };
  for (const id of ids) profiles.set(id, profile);
}

// Preserve existing tariffs and the documented presets of the original example.
add([MEAICC_MODEL], '720p', 10, 15, 20, 5, 3, { seconds: [10, 15] });
add(['sd-2-c4'], '720p', 4, 15, 9, 3, 3, { maxPrompt: 15000 });
add(['sd-2-c5'], '720p', 4, 15, 9, 0, 3, { ratios: allRatios });
add(['sd-2-c7'], '720p', 4, 15, 9, 3, 3, { ratios: allRatios, maxPrompt: 15000 });
add(['sd-2-c8'], '720p', 4, 15, 9, 3, 3, { ratios: allRatios });
add(['cc-sd2-fast-900'], '720p', 4, 15, 9, 0, 0);
for (const height of [480, 720]) {
  add(['cc-sd2-', 'cc-sd2-fast-', 'cc-sd2-mini-'].map(prefix => prefix + height), height + 'p', 4, 15, 9, 0, 3);
  add(['cc-sd2.5-flash-t-', 'sd-2.5-f2-'].map(prefix => prefix + height), height + 'p', 5, 30, 10, 0, 5);
}
add(['sd-2.5-c2', 'sd-2.5-d3'], '720p', 5, 30, 30, 0, 10);
add(['sd-2.5-d2'], '480p', 5, 30, 30, 0, 10);
add(['cc-sd2.5-t-720'], '720p', 5, 30, 30, 10, 10);
add(['cc-sd2.5-flash-480'], '480p', 5, 30, 10, 5, 5);
add(['cc-sd2.5-flash-720'], '720p', 5, 30, 10, 0, 5);
add(['cc-sd2.5-flash-nv-480', 'cc-sd2.6-flash-480', 'cc-sd2.6-flash-t-480'], '480p', 5, 30, 10, 0, 5);
add(['cc-sd2.6-flash-720', 'cc-sd2.6-flash-t-720'], '720p', 4, 30, 10, 0, 5);
add(['cc-sd2.6-jm-720'], '720p', 4, 30, 30, 0, 10);
add(['cc-sd2.6-t-720'], '720p', 4, 30, 30, 10, 10, { maxMotionSeconds: 30 });

for (const height of [480, 720, 1080]) {
  add(['cc-happywan-', 'happywan-', 'happywan-prime-'].map(prefix => prefix + height), height + 'p', 4, 45, 50, 0, 10);
  add(['cc-happywan-t-', 'cc-happywan-prime-t-'].map(prefix => prefix + height), height + 'p', 4, 45, 50, 10, 10);
}
add(['cc-happywan-pic-480'], '480p', 4, 45, 50, 0, 0);
add(['cc-happywan-t-480-720'], '480p', 4, 39, 50, 10, 10, { outputs: { '480p': 39, '720p': 19 } });
for (const height of [480, 1080]) {
  add(['cc-kling-4.5-t-' + height], height + 'p', 4, 45, 2, 0, 0, { pairOnly: true });
}
add(['cc-magi2'], '1080p', 5, 30, 10, 5, 5);
add(['cc-magi2-28'], '1080p', 5, 28, 10, 5, 5);
add(['cc-magi2.5'], '1080p', 5, 30, 50, 10, 10);
add(['cc-muse2'], '720p', 5, 60, 20, 5, 5);

export const meaiccModels = Array.from(profiles.keys());
// This spelling appeared in an account list. Never rewrite it on the wire or
// advertise it as a public model when the account did not return it.
add(['c-sd2.5-flash-t-480'], '480p', 5, 30, 10, 0, 5);

export function meaiccProfile(id: string) {
  return profiles.get(id);
}

// Translate a service client's pixel size into the upstream ratio and resolution.
export function meaiccOutput(id: string, size: unknown) {
  const profile = meaiccProfile(id);
  if (!profile || typeof size !== 'string') return;
  for (const resolution of Object.keys(profile.outputs)) {
    const short = parseInt(resolution, 10);
    for (const ratio of profile.ratios) {
      const [w, h] = ratio.split(':').map(Number);
      const long = Math.round(short * Math.max(w, h) / Math.min(w, h) / 2) * 2;
      if (size === (w > h ? long + 'x' + short : short + 'x' + long)) return { ratio, resolution };
    }
  }
}

export function meaiccDescription(id: string) {
  const profile = meaiccProfile(id);
  if (!profile) return;
  return Object.entries(profile.outputs).map(([resolution, max]) => {
    const times = profile.seconds.length === 2 ? profile.seconds.join(' / ') : profile.seconds[0] + '–' + max;
    return resolution + ' · ' + times + ' 秒';
  }).join(' / ');
}
