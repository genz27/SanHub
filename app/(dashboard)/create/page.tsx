import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { getSafeImageModels } from '@/lib/db/image-catalog';
import { getSafeVideoModels } from '@/lib/db/video-catalog';
import { getPendingGenerations, getUserGenerations } from '@/lib/db/generation-list-reads';
import { getVideoProxyConfig } from '@/lib/db/system-config-video-proxy';
import { withClientMediaUrl } from '@/lib/client-media-url';
import { rewriteOpenAIVideoUrl } from '@/lib/video-proxy-url';
import { buildTaskFromGeneration } from '@/lib/generation-state';
import type { MediaKind } from '@/lib/media-providers';
import { MediaStudio } from '@/components/generator/media-studio';

async function initialFeed(userId: string, kind: MediaKind) {
  const [recent, pending, proxy] = await Promise.all([
    getUserGenerations(userId, 24, 0, { kind, status: 'feed' }),
    getPendingGenerations(userId, 200, { kind }),
    kind === 'video' ? getVideoProxyConfig() : null,
  ]);
  const completed = recent.filter(g => g.status === 'completed').map(g => {
    const media = withClientMediaUrl(g);
    return proxy ? { ...media, resultUrl: rewriteOpenAIVideoUrl(media.resultUrl, proxy) } : media;
  });
  const tasks = [...pending, ...recent.filter(g => g.status === 'failed')].map(buildTaskFromGeneration);
  return { kind, completed, tasks };
}

export default async function CreatePage({ searchParams }: { searchParams: { mode?: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/login');
  const kind = searchParams.mode === 'video' ? 'video' : 'image';
  const [images, videos, initial] = await Promise.all([
    getSafeImageModels(true), getSafeVideoModels(true),
    initialFeed(session.user.id, kind).catch(error => {
      console.error('Initial generation feed unavailable', error);
      return undefined;
    }),
  ]);
  return <MediaStudio
    initial={initial}
    images={images.map(m => ({
      id: m.id, name: m.name, apiModel: m.apiModel, provider: m.channelType,
      description: m.description, highlight: m.highlight,
      ratios: m.aspectRatios.map(value => ({ value, label: value })),
      defaultRatio: m.aspectRatios.includes(m.defaultAspectRatio) ? m.defaultAspectRatio : m.aspectRatios[0],
      sizes: m.imageSizes, defaultSize: m.defaultImageSize && m.imageSizes?.includes(m.defaultImageSize)
        ? m.defaultImageSize : m.imageSizes?.[0],
      resolutions: m.resolutions, allowEmpty: m.allowEmptyPrompt,
      qualityOptions: m.features.qualityOptions, multiple: m.features.multipleImages,
      cost: m.costPerGeneration, reference: m.features.imageToImage,
      required: m.requiresReferenceImage || !m.features.textToImage,
    }))}
    videos={videos.map(m => ({
      id: m.id, name: m.name, apiModel: m.apiModel, provider: m.channelType,
      description: m.description, highlight: m.highlight,
      ratios: m.aspectRatios, durations: m.durations,
      defaultRatio: m.aspectRatios.find(item => item.value === m.defaultAspectRatio)?.value ?? m.aspectRatios[0]?.value,
      defaultDuration: m.durations.find(item => item.value === m.defaultDuration)?.value ?? m.durations[0]?.value,
      reference: m.features.imageToVideo,
      required: !m.features.textToVideo,
    }))}
  />;
}
