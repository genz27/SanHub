// node --test scripts/verify-direct-studio.cjs
require('./load-typescript.cjs');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
require.extensions['.tsx'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(outputText, filename);
};

const { Composer } = require('../components/generator/media-composer');
const { MediaStudio } = require('../components/generator/media-studio');
const { ReferenceVideoInput } = require('../components/generator/reference-video-input');
const { VideoTrimDialog } = require('../components/generator/video-trim-dialog');
const { ResultGallery } = require('../components/generator/result-gallery');
const { HistoryMediaList } = require('../components/history/history-media-list');
const { ResultGalleryLightbox } = require('../components/generator/result-gallery-lightbox');
const { GenerationReferenceImages } = require('../components/generator/generation-reference-images');
const { GalleryVideo } = require('../components/ui/video-playback');
const { MediaPreview } = require('../components/ui/media-preview');
const { buildReusableImageReference, generationReferenceImageUrls } = require('../lib/generation-reference');
const { fetchImageAsFile, loadImage } = require('../lib/image-canvas');
const { videoReferenceLimits } = require('../lib/video-references');
const render = (type, props) => renderToStaticMarkup(React.createElement(type, props));
const signed = (key, version = 1) => 'https://media.invalid/api/media/' + key + '?X-Amz-Signature=test' + version;
const image = signed('source.png');
const video = signed('source.mp4');

function install(t, globals) {
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
}

// Exercise the actual JSX event callbacks without installing a DOM implementation.
function shallow(t) {
  const slots = [];
  let i;
  t.mock.method(React, 'useState', initial => {
    const slot = slots[i++] ??= { value: typeof initial === 'function' ? initial() : initial };
    return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
  });
  t.mock.method(React, 'useRef', initial => slots[i++] ??= { current: initial });
  t.mock.method(React, 'useContext', () => null);
  t.mock.method(React, 'useMemo', fn => fn());
  t.mock.method(React, 'useCallback', fn => fn);
  t.mock.method(React, 'useEffect', () => {});
  t.mock.method(React, 'useLayoutEffect', () => {});
  return (fn, props) => { i = 0; return fn(props); };
}

function find(node, matches) {
  if (!React.isValidElement(node)) return;
  if (matches(node)) return node;
  for (const child of React.Children.toArray(node.props.children)) {
    const found = find(child, matches);
    if (found) return found;
  }
}

test('reference pointers remain stable and signed previews do not create extra media routes', () => {
  const ref = buildReusableImageReference({ id: 'source', type: 'gemini-image', resultUrl: image });
  assert.equal(ref.sourceUrl, '/api/media/source');
  assert.equal(ref.previewUrl, image);
  const urls = params => generationReferenceImageUrls({ id: 'item', params });
  assert.deepEqual(urls({ imageCount: 2 }), ['/api/media/item?input=0', '/api/media/item?input=1']);
  assert.deepEqual(urls({ sourceGenerationId: 'source' }), ['/api/media/source']);
  assert.deepEqual(urls({ sourceGenerationId: 'revoked', imageCount: 3, mediaExpiresAt: 1 }), []);
  assert.deepEqual(urls({ sourceImageUrl: image, mediaExpiresAt: 1 }), [image]);
  assert.deepEqual(urls({ referenceImages: [image, '/api/media/item?input=1'], mediaExpiresAt: 1 }),
    [image, '/api/media/item?input=1']);
});

test('history and studio show authorized sources directly, including a video-only record', () => {
  for (const sourceImageUrl of [undefined, image]) {
    const html = render(GenerationReferenceImages, { generation: {
      id: 'item', params: { sourceImageUrl, sourceVideoUrl: video, mediaExpiresAt: 1 },
    } });
    assert.equal(html.includes('src="' + video + '"'), true);
    assert.equal(html.includes('src="' + image + '"'), !!sourceImageUrl);
    assert.doesNotMatch(html, /(?:src|href)="\/api\/media\//);
  }
  const legacy = mediaExpiresAt => render(GenerationReferenceImages, { generation: {
    id: 'item', params: { sourceVideoGenerationId: 'local', mediaExpiresAt },
  } });
  assert.ok(legacy(undefined).includes('src="/api/media/local"'));
  assert.equal(legacy(1), '');
});

test('missing or pending source never probes the media route, valid video loads directly', () => {
  const input = sourceUrl => render(ReferenceVideoInput, { clips: [], sourceId: 'source', sourceUrl,
    limits: videoReferenceLimits('meta', 'muse-video-2.0') });
  for (const src of [undefined, '']) assert.doesNotMatch(input(src), /<video|\/api\/media\//);
  assert.ok(input(video).includes('src="' + video + '#t=0.08"'));
});

test('studio uses feed URLs for both references and explains the lifetime of signed links on deletion', async t => {
  const draw = shallow(t);
  const prompts = [];
  install(t, { window: {}, confirm: message => { prompts.push(message); return false; } });
  t.mock.method(React, 'useContext', () => new URLSearchParams('referenceId=img&referenceVideoId=vid'));
  t.mock.method(require('next-auth/react'), 'useSession', () => ({ data: { user: { id: 'viewer' } } }));
  const completed = [
    { id: 'img', resultUrl: image, params: { mediaExpiresAt: Date.now() + 900_000 } },
    { id: 'vid', resultUrl: video, params: { mediaExpiresAt: Date.now() + 900_000 } },
    { id: 'local', resultUrl: '/api/media/local', params: {} },
  ];
  const initial = { viewerId: 'viewer', tasks: [], completed };
  const studio = draw(MediaStudio, { models: [], initial });
  const tree = draw(studio.type, studio.props);
  const switched = draw(MediaStudio, { models: [], initial: { ...initial, viewerId: 'another' } });
  assert.equal(switched.props.initial, undefined);
  const composer = find(tree, e => e.type === Composer);
  assert.equal(composer.props.sourceImageUrl, image);
  assert.equal(composer.props.sourceVideoUrl, video);
  const gallery = find(tree, e => e.props.onRemoveGeneration);
  await gallery.props.onRemoveGeneration(completed[0]);
  await gallery.props.onRemoveGeneration(completed[2]);
  assert.match(prompts[0], /15/);
  assert.doesNotMatch(prompts[1], /15/);
});

test('an open trim editor stays mounted across renewal and disappears on revocation', t => {
  const draw = shallow(t);
  const input = sourceUrl => draw(ReferenceVideoInput, { clips: [], sourceUrl,
    sourceId: 'source', source: { id: 'source', seconds: 10 }, limits: videoReferenceLimits('meta', 'muse-video-2.0') });
  find(input(video), e => e.props['aria-haspopup'] === 'dialog').props.onClick();
  const dialog = url => find(input(url), e => e.type === VideoTrimDialog);
  const next = signed('source.mp4', 2);
  assert.equal(dialog(video).key, dialog(next).key);
  assert.equal(dialog(next).props.src, next);
  assert.equal(dialog(''), undefined);
  assert.equal(find(input(''), e => e.type === 'video'), undefined);
});

test('trim playback stays muted, preserves the draft and releases its decoder on close', t => {
  const draw = shallow(t);
  const dialog = src => draw(VideoTrimDialog, { src, seconds: 10, minMs: 4000, maxMs: 10000, totalMs: 30000, otherMs: 0,
    trim: { startMs: 1000, durationMs: 4500 } });
  const player = src => find(dialog(src), e => e.type === 'video');
  const start = src => find(dialog(src), e => e.props.min === 0 && e.props.ms != null);
  const release = [];
  const element = { paused: false, currentTime: 3, pause() { this.paused = true; },
    removeAttribute: attr => release.push(attr), load: () => release.push('load') };
  player(video).ref(element);
  assert.ok(element.muted && element.volume === 0);
  start(video).props.onChange(2000);
  const next = signed('source.mp4', 2);
  player(next).props.onPause({ currentTarget: element });
  assert.equal(player(next).props.src, next);
  assert.equal(start(next).props.ms, 2000);
  player(next).props.onLoadedMetadata({ currentTarget: element });
  assert.equal(element.currentTime, 3);
  player(next).ref(null);
  assert.deepEqual(release, ['src', 'load']);
});

test('submitting an image and video reference sends only the stable image path and video ID', async t => {
  const draw = shallow(t);
  install(t, { navigator: { onLine: true } });
  t.mock.method(require('next-auth/react'), 'useSession', () => ({ data: { user: { id: 'viewer' } } }));
  t.mock.method(require('../components/ui/toaster'), 'toast', () => {});
  const submit = t.mock.method(require('../lib/generation-submit'), 'submitStudioGeneration', async () => null);
  const selected = { kind: 'video', id: 'test', provider: 'meta', apiModel: 'muse-video-2.0',
    reference: true, videoReference: true, defaultRatio: '16:9', ratios: [{ value: '16:9' }],
    defaultDuration: '10s', durations: [{ value: '10s' }] };
  const props = { selected, models: [selected], referenceId: 'img', referenceVideoId: 'vid',
    sourceImageUrl: image, sourceVideoUrl: video };
  const action = tree => find(tree, e => e.type === 'button' && e.props.className?.includes('ml-auto'));
  const tree = draw(Composer, props);
  find(tree, e => e.type === 'textarea').props.onChange({ target: { value: 'A bird' } });
  find(tree, e => e.type === ReferenceVideoInput).props.onMetadata({ id: 'vid', seconds: 6, width: 1280, height: 720 });
  for (const url of ['', undefined]) {
    assert.ok(action(draw(Composer, { ...props, sourceImageUrl: url })).props.disabled);
    assert.ok(action(draw(Composer, { ...props, sourceVideoUrl: url })).props.disabled);
  }
  const button = action(draw(Composer, props));
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  await Promise.resolve();
  assert.equal(submit.mock.callCount(), 1);
  const body = submit.mock.calls[0].arguments[1];
  assert.doesNotMatch(body, /X-Amz-Signature|media\.invalid/);
  assert.equal(JSON.parse(body).referenceImageUrl, '/api/media/img');
  assert.equal(JSON.parse(body).referenceVideoId, 'vid');
});

test('Seedance composer sends role-specific controls, resets H3 state and never submits a signed URL', async t => {
  const draw = shallow(t);
  install(t, { navigator: { onLine: true } });
  t.mock.method(require('next-auth/react'), 'useSession', () => ({ data: { user: { id: 'viewer' } } }));
  t.mock.method(require('../components/ui/toaster'), 'toast', () => {});
  const submit = t.mock.method(require('../lib/generation-submit'), 'submitStudioGeneration', async () => null);
  const { videoDefaults } = require('../lib/media-providers');
  const { ReferenceAudioInput } = require('../components/generator/reference-audio-input');
  const { InlineToggle } = require('../components/generator/inline-toggle');
  const model = (provider, apiModel) => {
    const options = videoDefaults(provider, apiModel);
    return { kind: 'video', id: apiModel, provider, apiModel, reference: true, videoReference: true,
      ratios: options.aspectRatios, defaultRatio: options.defaultAspectRatio, ...options };
  };
  const h3 = model('minimax', 'MiniMax-H3');
  const seedance = model('meaicc', 'sd-2-c1');
  const props = { selected: h3, models: [h3, seedance], referenceId: 'img', referenceVideoId: null, sourceImageUrl: image };
  const tree = () => draw(Composer, props);
  const modes = () => find(tree(), e => e.props.options?.some(o => o.value === 'first_frame'));
  const action = () => find(tree(), e => e.type === 'button' && e.props.className?.includes('ml-auto'));
  modes().props.onChange('last_frame');
  props.selected = seedance;
  tree();
  assert.equal(modes().props.value, 'reference');
  assert.deepEqual(modes().props.options.map(o => o.value), ['reference', 'first_frame', 'first_last']);
  assert.equal(find(tree(), e => e.type === ReferenceAudioInput).props.h3, false);
  assert.equal(find(tree(), e => e.type === InlineToggle && e.props.label === '\u751f\u6210\u58f0\u97f3'), undefined);
  assert.deepEqual(find(tree(), e => e.props.options?.some(o => o.value === '1:1')).props.options.map(o => o.value),
    ['16:9', '9:16', '1:1']);
  modes().props.onChange('first_last');
  assert.equal(action().props.disabled, true);
  modes().props.onChange('first_frame');
  assert.equal(find(tree(), e => e.type === ReferenceVideoInput || e.type === ReferenceAudioInput), undefined);
  find(tree(), e => e.type === 'textarea').props.onChange({ target: { value: 'A bird' } });
  assert.equal(action().props.disabled, false);
  action().props.onClick();
  await Promise.resolve();
  assert.equal(submit.mock.callCount(), 1);
  const input = JSON.parse(submit.mock.calls[0].arguments[1]);
  assert.equal(input.frameMode, 'first_frame');
  assert.equal(input.resolution, '720p');
  assert.equal(input.duration, '10s');
  assert.equal(input.expectedImageCount, '1');
  assert.equal(input.referenceImageUrl, '/api/media/img');
  assert.equal('generateAudio' in input || 'aspectRatio' in input, false);
});

test('Meaicc import selects all supported remote video IDs, excluding existing or unrelated models', async t => {
  const { MediaChannels } = require('../components/admin/media-channels');
  const { meaiccModels } = require('../lib/meaicc-models');
  const channel = { id: 'demo', enabled: true, type: 'meaicc', name: 'Demo' };
  const remote = [...meaiccModels, 'c-sd2.5-flash-t-480', 'gpt-image-2', 'unverified'];
  const draw = shallow(t);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const load = t.mock.method(React, 'useEffect', fn => fn());
  t.mock.method(require('../lib/client-network'), 'readApiJson', async path => ({
    data: path.endsWith('-channels') ? [channel] : path.endsWith('-models')
      ? [{ channelId: 'demo', apiModel: 'sd-2-c1', name: 'Existing', id: 'one' }] : remote,
  }));
  const page = () => draw(MediaChannels, { kind: 'video' });
  page();
  await flush();
  load.mock.restore();
  find(page(), e => e.type === 'button' && e.props.children === '\u5bfc\u5165\u6a21\u578b').props.onClick();
  const modal = find(page(), e => e.type.name === 'ModelPicker');
  const renderPicker = shallow(t);
  const save = t.mock.fn();
  const picker = () => renderPicker(modal.type, { ...modal.props, save });
  find(picker(), e => e.type === 'button').props.onClick();
  await flush();
  find(picker(), e => e.type === 'button' && String(e.props.children).includes('200')).props.onClick();
  const commit = find(picker(), e => e.type === 'button' && String(e.props.children).includes('\u6dfb\u52a0\u6240\u9009'));
  assert.equal(commit.props.disabled, false);
  commit.props.onClick();
  assert.deepEqual(save.mock.calls[0].arguments, ['/api/admin/video-channels/models', 'POST', {
    channelId: 'demo', modelIds: [...meaiccModels.filter(id => id !== 'sd-2-c1'), 'c-sd2.5-flash-t-480'],
  }]);
});

test('Meaicc composer honors per-model controls, coupled resolution limits and a Kling pair', t => {
  const draw = shallow(t);
  t.mock.method(require('next-auth/react'), 'useSession', () => ({ data: null }));
  const { videoDefaults } = require('../lib/media-providers');
  const { ReferenceAudioInput } = require('../components/generator/reference-audio-input');
  const { ReferenceImageInput } = require('../components/generator/reference-image-input');
  const models = ['cc-happywan-t-480-720', 'cc-happywan-pic-480', 'cc-sd2.5-flash-480',
    'cc-sd2.5-flash-720', 'cc-kling-4.5-t-480'].map(id => {
    const defaults = videoDefaults('meaicc', id);
    return { ...defaults, id, apiModel: id, kind: 'video', provider: 'meaicc', reference: true,
      videoReference: defaults.features.videoToVideo, ratios: defaults.aspectRatios, defaultRatio: defaults.defaultAspectRatio };
  });
  const props = { models, selected: models[0], referenceId: null, referenceVideoId: null };
  const tree = () => draw(Composer, props);
  const element = type => find(tree(), e => e.type === type);
  const choice = value => find(tree(), e => e.props.options?.some(o => o.value === value));
  const select = index => { props.selected = models[index]; tree(); };
  assert.equal(element(ReferenceImageInput).props.maxImages, 50);
  assert.equal(element(ReferenceAudioInput).props.maxAudios, 10);
  assert.equal(choice('4s').props.options.at(-1).value, '39s');
  choice('4s').props.onChange('39s');
  assert.equal(choice('720p').props.value, '480p');
  choice('720p').props.onChange('720p');
  assert.equal(choice('4s').props.value, '19s');
  assert.equal(choice('4s').props.options.at(-1).value, '19s');
  choice('4s').props.onChange('19s');
  assert.equal(choice('720p').props.value, '720p');
  select(1);
  assert.equal(element(ReferenceVideoInput), undefined);
  assert.equal(element(ReferenceAudioInput), undefined);
  assert.equal(choice('4s').props.options.at(-1).value, '45s');
  select(2);
  assert.equal(element(ReferenceVideoInput).props.limits.videos, 5);
  assert.equal(element(ReferenceAudioInput).props.maxAudios, 5);
  select(3);
  assert.equal(element(ReferenceVideoInput), undefined);
  select(4);
  assert.equal(element(ReferenceImageInput).props.maxImages, 2);
  assert.equal(element(ReferenceAudioInput), undefined);
  assert.equal(choice('first_frame'), undefined);
  props.referenceId = 'start';
  props.sourceImageUrl = image;
  assert.equal(find(tree(), e => e.type === 'button' && e.props.className?.includes('ml-auto')).props.disabled, true);
});

test('renewal leaves active playback intact until pause, then restores position on the new URL', t => {
  const draw = shallow(t);
  const player = src => GalleryVideo({ src, mode: 'detail' });
  const a = player(video);
  const b = player(signed('source.mp4', 2));
  assert.equal(a.key, b.key);
  assert.notEqual(b.key, player(signed('other.mp4', 2)).key);
  const element = { currentTime: 3.5, paused: false, ended: false };
  draw(a.type, a.props).ref(element);
  const active = draw(b.type, b.props);
  assert.equal(active.props.src, video);
  element.paused = true;
  active.props.onPause({ currentTarget: element });
  const paused = draw(b.type, b.props);
  assert.equal(paused.props.src, b.props.src);
  element.currentTime = 0;
  paused.props.onLoadedMetadata({ currentTarget: element });
  assert.equal(element.currentTime, 3.5);
});

test('a failed range request switches to the renewed video URL and resumes the current position', t => {
  const draw = shallow(t);
  install(t, { document: { hidden: false } });
  const player = src => GalleryVideo({ src, mode: 'detail' });
  const old = player(video);
  const fresh = player(signed('source.mp4', 2));
  let resumed = 0;
  const element = { currentTime: 2.2, paused: false, ended: false, play: async () => { resumed++; } };
  draw(old.type, old.props).ref(element);
  draw(fresh.type, fresh.props).props.onError({ currentTarget: element });
  const replacement = draw(fresh.type, fresh.props);
  assert.equal(replacement.props.src, fresh.props.src);
  element.currentTime = 0;
  replacement.props.onLoadedMetadata({ currentTarget: element });
  assert.equal(element.currentTime, 2.2);
  assert.equal(resumed, 1);
});

test('studio and history show status without estimated progress for image and video jobs', t => {
  t.mock.method(React, 'useLayoutEffect', () => {});
  const tasks = [
    { id: 'a', type: 'gemini-image', status: 'processing', progress: 10, prompt: 'one', createdAt: 1 },
    { id: 'b', type: 'sora-video', status: 'pending', progress: 30, prompt: 'two', createdAt: 2 },
  ];
  const studio = render(ResultGallery, { tasks, generations: [], onRemoveTask() {} });
  const history = render(HistoryMediaList, { tasks, generations: [], resolveTaskBadge: () => ({ label: 'model' }) });
  for (const html of [studio, history]) {
    assert.match(html, /role="status"[^>]*>\u751f\u6210\u4e2d</);
    assert.match(html, /role="status"[^>]*>\u6392\u961f\u4e2d</);
    assert.doesNotMatch(html, /task-progress|stroke-dashoffset|10%|30%|\u5269\u4f59/);
  }
  assert.match(studio, /aria-label="\u53d6\u6d88\u4efb\u52a1"/);
});

test('open lightbox tracks current results by ID and closes when authorization disappears', t => {
  const draw = shallow(t);
  const item = { id: 'source', type: 'gemini-image', resultUrl: image, params: {} };
  const fresh = { ...item, resultUrl: signed('source.png', 2) };
  const gallery = generations => draw(ResultGallery, { generations });
  const card = find(gallery([item]), e => e.props.generation === item);
  card.props.onSelect(item);
  const lightbox = rows => find(gallery(rows), e => e.props.onCloseSelected);
  assert.equal(lightbox([fresh]).props.selected, fresh);
  assert.equal(lightbox([]), undefined);
});

test('failed previews fall back once and recover on renewed links', t => {
  const draw = shallow(t);
  const preview = version => find(draw(MediaPreview.type, { item: { type: 'gemini-image',
    resultUrl: signed('original.png', version), params: { previewUrl: signed('thumbnail.jpg', version) } } }),
    e => e.type === 'img');
  assert.equal(preview(1).props.src, signed('thumbnail.jpg'));
  preview(1).props.onError();
  assert.equal(preview(1).props.src, signed('original.png'));
  preview(1).props.onError();
  assert.equal(preview(1), undefined);
  assert.equal(preview(2).props.src, signed('thumbnail.jpg', 2));
});

test('lightbox copies a stable authorized route and downloads with a separate attachment signature', t => {
  const draw = shallow(t);
  const copied = [];
  install(t, { document: { body: {} }, window: { location: { origin: 'https://studio.invalid' } },
    navigator: { clipboard: { writeText: text => copied.push(text) } } });
  t.mock.method(require('react-dom'), 'createPortal', children => children);
  t.mock.method(require('../components/ui/toaster'), 'toast', () => {});
  const download = t.mock.method(require('../lib/download'), 'downloadAsset', async () => {});
  const selected = { id: 'item', type: 'gemini-image', resultUrl: image, prompt: 'sample',
    params: { downloadUrl: signed('download.png'), permalink: image } };
  const tree = draw(ResultGalleryLightbox, { selected });
  const copy = find(tree, e => e.type === 'button' && e.props.title?.includes('URL'));
  copy.props.onClick();
  assert.deepEqual(copied, ['https://studio.invalid/api/media/item']);
  assert.equal(find(tree, e => e.type === 'a' && e.props.href === image), undefined);
  find(tree, e => e.type === 'button' && find(e, child => child.type === require('lucide-react').Download)).props.onClick();
  assert.deepEqual(download.mock.calls[0].arguments, [image, 'sanhub-item.png', selected.params.downloadUrl]);
});

test('canvas does not mutate signed query parameters or send cross-origin cookies', async t => {
  const read = t.mock.method(globalThis, 'fetch', async () => new Response('pixels', { headers: { 'Content-Type': 'image/png' } }));
  const file = await fetchImageAsFile(image, 'source.png');
  assert.equal(file.type, 'image/png');
  const [url, init] = read.mock.calls[0].arguments;
  assert.equal(url, image);
  assert.equal(init.mode, 'cors');
  assert.equal(init.credentials, 'same-origin');
  assert.equal(init.referrerPolicy, 'no-referrer');
  install(t, { Image: class {
    set src(value) {
      assert.equal(value, image);
      assert.equal(this.crossOrigin, 'anonymous');
      assert.equal(this.referrerPolicy, 'no-referrer');
      this.onload();
    }
  } });
  await loadImage(image);
});
