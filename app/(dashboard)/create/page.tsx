import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { getSafeImageModels } from '@/lib/db/image-catalog';
import { getSafeVideoModels } from '@/lib/db/video-catalog';
import { getPendingGenerations, getUserGenerations } from '@/lib/db/generation-list-reads';
import { buildTaskFromGeneration } from '@/lib/generation-state';
import { imageVideoLimits } from '@/lib/image-capabilities';
import { MediaStudio } from '@/components/generator/media-studio';
import { withMediaLinks } from '@/lib/media-links';

async function initialFeed(userId: string) {
  const [recent, pending] = await Promise.all([
    getUserGenerations(userId, 36, 0, { kind: 'all', status: 'feed' }),
    getPendingGenerations(userId, 200, { kind: 'all' }),
  ]);
  const completed = recent.filter(g => g.status === 'completed');
  const tasks = [...pending, ...recent.filter(g => g.status === 'failed')].map(buildTaskFromGeneration);
  return { viewerId: userId, completed: await withMediaLinks(completed, userId), tasks };
}

export default async function CreatePage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/login');
  const [images, videos, initial] = await Promise.all([
    getSafeImageModels(true), getSafeVideoModels(true),
    initialFeed(session.user.id).catch(error => {
      console.error('Initial generation feed unavailable', error);
      return undefined;
    }),
  ]);
  return <MediaStudio
    initial={initial}
    models={[...images.map(m => ({
      kind: 'image' as const,
      id: m.id, name: m.name, apiModel: m.apiModel, provider: m.channelType,
      description: m.description, highlight: m.highlight,
      ratios: m.aspectRatios.map(value => ({ value, label: value })),
      defaultRatio: m.aspectRatios.includes(m.defaultAspectRatio) ? m.defaultAspectRatio : m.aspectRatios[0],
      sizes: m.imageSizes, defaultSize: m.defaultImageSize && m.imageSizes?.includes(m.defaultImageSize)
        ? m.defaultImageSize : m.imageSizes?.[0],
      resolutions: m.resolutions, allowEmpty: m.allowEmptyPrompt,
      qualityOptions: m.features.qualityOptions, multiple: m.features.multipleImages,
      cost: m.costPerGeneration, reference: m.features.imageToImage,
      videoReference: !!imageVideoLimits(m.channelType, m.apiModel)?.videos,
      required: m.requiresReferenceImage || !m.features.textToImage,
    })), ...videos.map(m => ({
      kind: 'video' as const,
      id: m.id, name: m.name, apiModel: m.apiModel, provider: m.channelType,
      description: m.description, highlight: m.highlight,
      ratios: m.aspectRatios, durations: m.durations,
      defaultRatio: m.aspectRatios.find(item => item.value === m.defaultAspectRatio)?.value ?? m.aspectRatios[0]?.value,
      defaultDuration: m.durations.find(item => item.value === m.defaultDuration)?.value ?? m.durations[0]?.value,
      reference: m.features.imageToVideo, videoReference: m.features.videoToVideo,
      required: !m.features.textToVideo,
    }))]}
  />;
}
