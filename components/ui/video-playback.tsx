'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';

export function useVideoHover(enabled: boolean) {
  const [hovered, setHovered] = useState(false);
  const [playing, setPlaying] = useState(false);
  const stop = useCallback(() => {
    setHovered(false);
    setPlaying(false);
  }, []);

  useEffect(() => {
    if (!hovered) return;
    if (!enabled) {
      stop();
      return;
    }
    const timer = setTimeout(() => {
      if (document.hidden) stop();
      else setPlaying(true);
    }, 180);
    window.addEventListener('blur', stop);
    window.addEventListener('scroll', stop, true);
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', stop);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', stop);
      window.removeEventListener('scroll', stop, true);
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', stop);
    };
  }, [hovered, enabled, stop]);

  return {
    playing: enabled && playing,
    stop,
    handlers: enabled ? {
      onPointerEnter: (event: PointerEvent) => {
        if (event.pointerType === 'mouse' && !event.buttons) setHovered(true);
      },
      onPointerLeave: stop,
      onPointerDown: stop,
      onPointerCancel: stop,
      onClickCapture: stop,
    } : {},
  };
}

function silence(video: HTMLVideoElement) {
  if (!video.defaultMuted) video.defaultMuted = true;
  if (!video.muted) video.muted = true;
  if (video.volume !== 0) video.volume = 0;
}

type VideoProps = {
  src: string;
  className: string;
  label?: string;
  poster?: string;
  onRatio?: (ratio: number) => void;
  onError?: () => void;
} & ({ mode: 'preview'; playing: boolean; onStop: () => void } | { mode: 'detail' });

// A new signature for the same object must not remount an active decoder.
export function videoResourceKey(src: string) {
  return /[?&]X-Amz-Signature=/i.test(src) ? src.split('?')[0] : src;
}

export function useVideoSource(src: string, muted: boolean) {
  const [source, setSource] = useState({ url: src, position: 0, resume: false });
  const current = useRef<HTMLVideoElement | null>(null);
  const attach = useCallback((video: HTMLVideoElement | null) => {
    const previous = current.current;
    if (previous && previous !== video) {
      // Cancel pending play() and release the decoder even if the view closes during loading.
      previous.pause();
      previous.removeAttribute('src');
      previous.load();
    }
    if (video && muted) silence(video);
    current.current = video;
  }, [muted]);

  const renew = useCallback((video: HTMLVideoElement) => {
    if (src === source.url || current.current !== video) return false;
    setSource({ url: src, position: video.ended ? 0 : video.currentTime, resume: !video.paused && !video.ended });
    return true;
  }, [src, source.url]);

  useEffect(() => {
    const video = current.current;
    if (video && (video.paused || video.ended || video.error)) renew(video);
  }, [renew]);

  return { current, attach, source, renew };
}

export function GalleryVideo(props: VideoProps) {
  if (!props.src) return null;
  return <VideoPlayer key={videoResourceKey(props.src)} {...props} />;
}

function VideoPlayer(props: VideoProps) {
  const { src, label, className, onRatio, onError } = props;
  const preview = props.mode === 'preview';
  const playing = preview && props.playing;
  const stop = preview ? props.onStop : undefined;
  const { current, attach, source, renew } = useVideoSource(src, preview);

  useEffect(() => {
    const video = current.current;
    if (!video) return;
    if (!preview) {
      const pause = () => video.pause();
      document.addEventListener('visibilitychange', pause);
      window.addEventListener('pagehide', pause);
      return () => {
        document.removeEventListener('visibilitychange', pause);
        window.removeEventListener('pagehide', pause);
      };
    }
    if (!playing) return;
    let active = true;
    // Set DOM properties before playback, including on server-rendered video elements.
    silence(video);
    void video.play().catch(() => { if (active) stop?.(); });
    return () => {
      active = false;
      video.pause();
    };
  }, [current, preview, playing, source.url, stop]);

  return (
    <video ref={attach} src={source.url} className={className} aria-label={label}
      controls={!preview} muted={preview} playsInline poster={props.poster}
      preload={props.poster && !source.position && !source.resume ? 'none' : 'metadata'}
      disablePictureInPicture={preview}
      onVolumeChange={preview ? e => silence(e.currentTarget) : undefined}
      onPause={event => { if (event.currentTarget.paused) renew(event.currentTarget); }}
      onEnded={event => { renew(event.currentTarget); stop?.(); }}
      onError={event => { if (!renew(event.currentTarget)) onError?.(); }}
      onLoadedMetadata={({ currentTarget }) => {
        if (source.position > 0) currentTarget.currentTime = source.position;
        if (source.resume && !preview && !document.hidden) void currentTarget.play().catch(() => {});
        if (currentTarget.videoHeight) onRatio?.(currentTarget.videoWidth / currentTarget.videoHeight);
      }} />
  );
}
