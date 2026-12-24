import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { syncUnusedInviteCodeBonuses } from '@/lib/db/codes';
import { getSystemConfig, updateSystemConfig } from '@/lib/db/system-config';
import { editableSettings, normalizeImageStorage, settingsForAdmin, StorageSettingsError } from '@/lib/storage-settings';
import type { SystemConfig } from '@/types';

function settingsResponse(config: SystemConfig) {
  return NextResponse.json({ success: true, data: settingsForAdmin(config) }, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

function normalizePositiveInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.floor(parsed));
}

function normalizeNonNegativeInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.floor(parsed));
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    
    if (!session?.user || session.user.role !== 'admin') {
      return NextResponse.json({ error: '无权限' }, { status: 403 });
    }

    return settingsResponse(await getSystemConfig());
  } catch {
    return NextResponse.json({ error: '获取配置失败' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    
    if (!session?.user || session.user.role !== 'admin') {
      return NextResponse.json({ error: '无权限' }, { status: 403 });
    }

    const updates = await request.json().catch(() => null);

    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      return NextResponse.json({ error: '配置格式无效' }, { status: 400 });
    }

    const current = await getSystemConfig();
    const nextUpdates: Partial<SystemConfig> = editableSettings(updates);

    if (updates.rateLimit && typeof updates.rateLimit === 'object') {
      const rateLimit = updates.rateLimit as Record<string, unknown>;
      nextUpdates.rateLimit = {
        imageMaxRequests: normalizePositiveInt(rateLimit.imageMaxRequests, current.rateLimit.imageMaxRequests),
        imageWindowSeconds: normalizePositiveInt(rateLimit.imageWindowSeconds, current.rateLimit.imageWindowSeconds),
        videoMaxRequests: normalizePositiveInt(rateLimit.videoMaxRequests, current.rateLimit.videoMaxRequests),
        videoWindowSeconds: normalizePositiveInt(rateLimit.videoWindowSeconds, current.rateLimit.videoWindowSeconds),
      };
    }

    if (updates.featureFlags && typeof updates.featureFlags === 'object') {
      const featureFlags = updates.featureFlags as Record<string, unknown>;
      nextUpdates.featureFlags = {
        squareEnabled:
          typeof featureFlags.squareEnabled === 'boolean'
            ? featureFlags.squareEnabled
            : current.featureFlags.squareEnabled,
        gachaEnabled:
          typeof featureFlags.gachaEnabled === 'boolean'
            ? featureFlags.gachaEnabled
            : current.featureFlags.gachaEnabled,
        characterCardEnabled:
          typeof featureFlags.characterCardEnabled === 'boolean'
            ? featureFlags.characterCardEnabled
            : current.featureFlags.characterCardEnabled,
      };
    }

    if (updates.inviteSettings && typeof updates.inviteSettings === 'object') {
      const inviteSettings = updates.inviteSettings as Record<string, unknown>;
      nextUpdates.inviteSettings = {
        enabled:
          typeof inviteSettings.enabled === 'boolean'
            ? inviteSettings.enabled
            : current.inviteSettings.enabled,
        rewardEnabled:
          typeof inviteSettings.rewardEnabled === 'boolean'
            ? inviteSettings.rewardEnabled
            : current.inviteSettings.rewardEnabled,
        inviteeBonusPoints: normalizeNonNegativeInt(
          inviteSettings.inviteeBonusPoints,
          current.inviteSettings.inviteeBonusPoints
        ),
        inviterBonusPoints: normalizeNonNegativeInt(
          inviteSettings.inviterBonusPoints,
          current.inviteSettings.inviterBonusPoints
        ),
      };
    }

    if (updates.imageStorage !== undefined) {
      nextUpdates.imageStorage = normalizeImageStorage(
        updates.imageStorage,
        current.imageStorage
      );
    }

    const config = await updateSystemConfig(nextUpdates);

    if (nextUpdates.inviteSettings) {
      const inviteSettings = config.inviteSettings;
      const inviteeBonusPoints = inviteSettings.rewardEnabled
        ? inviteSettings.inviteeBonusPoints
        : 0;
      const inviterBonusPoints = inviteSettings.rewardEnabled
        ? inviteSettings.inviterBonusPoints
        : 0;
      await syncUnusedInviteCodeBonuses(inviteeBonusPoints, inviterBonusPoints);
    }

    return settingsResponse(config);
  } catch (error) {
    if (error instanceof StorageSettingsError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ error: '更新配置失败' }, { status: 500 });
  }
}
