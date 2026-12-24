'use client';

import { useState, useEffect } from 'react';
import { X, Megaphone } from 'lucide-react';

interface Announcement {
  title: string;
  content: string;
  updatedAt: number;
}

export function AnnouncementBanner() {
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const fetchAnnouncement = async () => {
      try {
        const dismissedAt = localStorage.getItem('announcement_dismissed_at');
        const announcementUrl = dismissedAt
          ? `/api/announcement?since=${encodeURIComponent(dismissedAt)}`
          : '/api/announcement';
        const res = await fetch(announcementUrl);
        if (res.ok) {
          const data = await res.json();
          if (data.success && data.data) {
            setAnnouncement(data.data);
          }
        }
      } catch (err) {
        console.error('Failed to fetch announcement:', err);
      }
    };

    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void fetchAnnouncement(); });
    return () => { cancelled = true; };
  }, []);

  const handleDismiss = () => {
    if (announcement) {
      localStorage.setItem('announcement_dismissed_at', String(announcement.updatedAt));
    }
    setDismissed(true);
  };

  if (!announcement || dismissed) return null;

  return (
    <div className="app-panel mx-auto max-w-7xl p-4 mb-4 break-words">
      <div className="flex items-start gap-3">
        <div className="w-8 h-8 bg-accent rounded-md flex items-center justify-center shrink-0">
          <Megaphone className="w-4 h-4 text-foreground" />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="font-medium text-foreground mb-1">{announcement.title}</h3>
          <div
            className="text-sm text-foreground/70 prose prose-invert prose-sm max-w-none"
            dangerouslySetInnerHTML={{ __html: announcement.content }}
          />
        </div>
        <button
          aria-label="关闭公告" onClick={handleDismiss}
          className="p-1 text-foreground/40 hover:text-foreground/70 transition-colors shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
