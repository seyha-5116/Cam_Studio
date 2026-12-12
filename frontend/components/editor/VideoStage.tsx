"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type KeyboardEvent } from "react";
import { Film, Languages, RotateCcw, Volume2, VolumeX, ZoomIn, ZoomOut } from "lucide-react";
import { assetUrl } from "@/lib/api";
import type { Segment, Speaker } from "@/lib/types";
import { clampCreatorPosition, CREATOR_ANIMATIONS, type EditorDesign } from "@/lib/editorDesign";
import { cn, formatTime } from "@/lib/utils";

export function VideoStage({
  videoUrl,
  backgroundAudioUrl,
  poster,
  segments,
  speakers,
  selectedId,
  seek,
  onSelect,
  design,
  onDesignChange,
  onTimeUpdate,
  playbackCommand,
  mutedDub,
  mutedBackground,
  showCaptions = true,
  playbackRate = 1,
  dubVolume,
  backgroundVolume,
  hideHeader = false,
  reference = false,
  onRelinkSource,
  relinking = false,
}: {
  videoUrl: string | null | undefined;
  backgroundAudioUrl: string | null | undefined;
  poster: string | null | undefined;
  segments: Segment[];
  speakers: Speaker[];
  selectedId: number | null;
  seek: { time: number; nonce: number } | null;
  onSelect: (id: number) => void;
  design: EditorDesign;
  onDesignChange: (patch: Partial<EditorDesign>) => void;
  /** Throttled video-time callback (only fires when time moved > 0.1s). */
  onTimeUpdate?: (time: number) => void;
  /** Page-level playback requests (Space play/pause, M mute dub). */
  playbackCommand?: { action: "toggle-play" | "toggle-dub"; nonce: number } | null;
  /** Page-level track mutes (editor top bar / timeline mute-solo). Effective
   *  dub = the stage's own dub toggle AND !mutedDub. */
  mutedDub?: boolean;
  /** Page-level mute for the background-music track: silences it (volume 0)
   *  while keeping it in sync, so unmuting resumes instantly. */
  mutedBackground?: boolean;
  /** Hide the Khmer caption overlay (captions track mute). Defaults to true. */
  showCaptions?: boolean;
  /** Page-level playback rate (Phase 4, from the transport bar). 1 = normal
   *  speed. Applied to the video element; the background track already
   *  copies `video.playbackRate`, and each dub clip's fit-rate is
   *  multiplied by it, so video + background + dub stay in sync. */
  playbackRate?: number;
  /** Page-level volumes (Phase 4, lifted from the stage's internal state
   *  so the transport bar owns them). When provided, the stage's own
   *  volume sliders are hidden — the transport bar is the ONE volume
   *  control. Uncontrolled use keeps the internal sliders. */
  dubVolume?: number;
  backgroundVolume?: number;
  /** Hide the stage's own preview header (frame ratio / fit / zoom).
   *  The editor page renders EditorPreviewHeader above the stage
   *  instead (Phase 4) — one primary place for preview framing. */
  hideHeader?: boolean;
  /** Reference-layout variant: fill the centre column, no native controls
   *  and no old bottom chrome (the page owns the one transport). Playback,
   *  dub/background sync, captions and badge drag are unchanged. */
  reference?: boolean;
  /** v3.0: called with the re-uploaded source file when the original
   * video file is missing from disk (preview cannot play). */
  onRelinkSource?: (file: File) => void;
  relinking?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const backgroundRef = useRef<HTMLAudioElement | null>(null);
  const activeAudioId = useRef<number | null>(null);
  const audioCache = useRef<Map<string, HTMLAudioElement>>(new Map());
  const playingAudio = useRef<Set<HTMLAudioElement>>(new Set());
  const shownId = useRef<number | null>(null);
  const dubRef = useRef(true);
  // Refs to the latest props so the sync loop below stays mounted once
  // (per video) and typing/editing never tears down dub playback.
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const backgroundAudioUrlRef = useRef(backgroundAudioUrl);
  backgroundAudioUrlRef.current = backgroundAudioUrl;
  const onTimeUpdateRef = useRef(onTimeUpdate);
  onTimeUpdateRef.current = onTimeUpdate;
  const lastReportedTime = useRef(0);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [dub, setDub] = useState(true);
  const [dubVolumeState, setDubVolumeState] = useState(1);
  const [backgroundVolumeState, setBackgroundVolumeState] = useState(0.12);
  // Phase 4: the page owns speed + volumes (transport bar, persisted in the
  // shell store). The stage keeps its internal sliders only as a fallback
  // for uncontrolled use; the editor page always passes controlled values.
  const dubVolumeValue = dubVolume ?? dubVolumeState;
  const backgroundVolumeValue = backgroundVolume ?? backgroundVolumeState;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const dubVolumeRef = useRef(dubVolumeValue);
  dubVolumeRef.current = dubVolumeValue;
  const backgroundVolumeRef = useRef(backgroundVolumeValue);
  backgroundVolumeRef.current = backgroundVolumeValue;
  const mutedBackgroundRef = useRef(mutedBackground);
  mutedBackgroundRef.current = mutedBackground;
  const [failed, setFailed] = useState(false);
  const [sourceRatio, setSourceRatio] = useState(16 / 9);
  const [videoTime, setVideoTime] = useState(0);
  const [videoPlaying, setVideoPlaying] = useState(false);

  const speakerMap = useMemo(
    () => Object.fromEntries(speakers.map((spk) => [spk.id, spk])),
    [speakers]
  );
  const active = segments.find((seg) => seg.id === activeId) || null;
  const selected = segments.find((seg) => seg.id === selectedId) || null;
  const caption = active || selected;
  const frameNumbers = design.frameRatio === "source" ? [] : design.frameRatio.split(":").map(Number);
  const frameRatio = design.frameRatio === "source"
    ? sourceRatio
    : frameNumbers[0] / (frameNumbers[1] || 1);
  const frameMaxWidth = Math.round(520 * frameRatio);

  // F9: badge state for the status chip in the bottom bar, so a missing
  // badge always explains itself instead of silently not rendering.
  const creatorHasLogo = design.creatorMode !== "text" && Boolean(design.logoData);
  const creatorHasCredit = design.creatorMode !== "logo" && Boolean(design.credit.trim());
  const creatorBadgeState = !design.showLogo
    ? "ស្លាកក្រេឌីត៖ បិទ (showLogo បិទ)"
    : !creatorHasLogo && !creatorHasCredit
      ? "ស្លាកក្រេឌីត៖ មិនទាន់មាន Logo/អត្ថបទ"
      : "ស្លាកក្រេឌីត៖ កំពុងបង្ហាញ";
  const creatorBadgeVisible = design.showLogo && (creatorHasLogo || creatorHasCredit);

  const pauseSpeech = () => {
    playingAudio.current.forEach((audio) => audio.pause());
    playingAudio.current.clear();
    audioRef.current = null;
    activeAudioId.current = null;
  };

  useEffect(() => {
    // Effective dub = the stage's own dub toggle AND the page-level track mute.
    dubRef.current = dub && !mutedDub;
    if (!dubRef.current) pauseSpeech();
  }, [dub, mutedDub]);

  useEffect(() => {
    if (!seek) return;
    const video = videoRef.current;
    if (!video) return;
    try {
      video.currentTime = Math.max(0, seek.time);
    } catch {
      /* metadata not ready yet */
    }
  }, [seek]);

  useEffect(() => {
    pauseSpeech();
    audioCache.current.forEach((audio) => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    });
    audioCache.current.clear();
    backgroundRef.current?.pause();
    if (backgroundRef.current) backgroundRef.current.currentTime = 0;
    setFailed(false);
  }, [videoUrl, backgroundAudioUrl]);

  // Page-level playback commands (Space / M from the editor page).
  useEffect(() => {
    if (!playbackCommand) return;
    const video = videoRef.current;
    if (playbackCommand.action === "toggle-dub") {
      setDub((value) => !value);
      return;
    }
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [playbackCommand]);

  // Page-level playback rate (Phase 4): keep the video element on the
  // transport bar's rate. The background track copies video.playbackRate
  // in the sync loop, and each dub clip multiplies its fit-rate by this
  // rate there, so video + background + dub stay in sync at any speed.
  useEffect(() => {
    const video = videoRef.current;
    if (video) video.playbackRate = playbackRate;
  }, [playbackRate]);

  // Clear cached dub clips + pause everything on unmount.
  useEffect(() => {
    return () => {
      playingAudio.current.forEach((audio) => audio.pause());
      playingAudio.current.clear();
      audioCache.current.forEach((audio) => {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      });
      audioCache.current.clear();
      backgroundRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let raf = 0;

    const syncBackground = (play: boolean) => {
      const background = backgroundRef.current;
      if (!background || !backgroundAudioUrlRef.current) return;
      try {
        if (Math.abs(background.currentTime - video.currentTime) > 0.35) {
          background.currentTime = video.currentTime;
        }
      } catch {
        /* audio metadata may not be ready during the initial seek */
      }
      background.playbackRate = video.playbackRate;
      background.volume = mutedBackgroundRef.current ? 0 : backgroundVolumeRef.current;
      if (play && background.paused) {
        background.play().catch(() => undefined);
      } else if (!play) {
        background.pause();
      }
    };

    const acquire = (segment: Segment) => {
      const url = segment.audio_url;
      if (!url) return null;
      let audio = audioCache.current.get(url);
      if (!audio) {
        audio = new Audio(assetUrl(url));
        audio.preload = "auto";
        audio.load();
        audioCache.current.set(url, audio);
        // Evict oldest clips once the cache grows past ~10, keeping the
        // clip for the current segment and anything still playing.
        if (audioCache.current.size > 10) {
          for (const [key, cached] of audioCache.current) {
            if (audioCache.current.size <= 10) break;
            if (key === url || cached === audioRef.current) continue;
            cached.pause();
            cached.removeAttribute("src");
            cached.load();
            audioCache.current.delete(key);
          }
        }
      }
      if (audioRef.current !== audio) {
        audioRef.current = audio;
        activeAudioId.current = segment.id;
      }
      return audio;
    };

    // Runs every animation frame so speech starts on the exact frame the
    // character appears, instead of on the coarse `timeupdate` clock.
    // Reads segments from segmentsRef so editing text never restarts this loop.
    const sync = () => {
      const t = video.currentTime;
      syncBackground(!video.paused);
      const current = segmentsRef.current.find((seg) => t >= seg.start && t < seg.end) || null;
      if (shownId.current !== (current?.id ?? null)) {
        shownId.current = current?.id ?? null;
        setActiveId(shownId.current);
      }
      if (!dubRef.current || !current?.audio_url) {
        if (video.paused) pauseSpeech();
        return;
      }
      if (video.paused) {
        pauseSpeech();
        return;
      }
      const audio = acquire(current);
      if (!audio) return;
      if (Math.abs(audio.volume - dubVolumeRef.current) > 0.01) {
        audio.volume = dubVolumeRef.current;
      }
      const slot = Math.max(0.2, current.end - current.start);
      const measured = Number(current.tts_duration) || 0;
      const duration = measured > 0 ? measured : slot;
      // Fit-rate: how fast this clip must play to fit its subtitle slot
      // (1–2x). Multiplied by the page-level playback rate (Phase 4), so
      // the Khmer dub stays in sync with the video at any chosen speed.
      const fitRate = Math.min(2, Math.max(1, duration / slot));
      const rate = Math.min(4, Math.max(0.25, fitRate * playbackRateRef.current));
      const target = Math.max(0, t - current.start) / rate;
      if (Math.abs(audio.playbackRate - rate) > 0.001) {
        audio.playbackRate = rate;
      }
      if (audio.readyState < 2) return;
      if (Number.isFinite(audio.duration) && target >= audio.duration - 0.02) {
        return;
      }
      if (audio.paused) {
        if (!playingAudio.current.has(audio) || Math.abs(audio.currentTime - target) > 0.12) {
          try {
            audio.currentTime = target;
          } catch {
            /* seek before metadata is ready */
          }
        }
        playingAudio.current.add(audio);
        audio.play().catch(() => undefined);
        return;
      }
      const drift = audio.currentTime - target;
      if (Math.abs(drift) > 0.3) {
        try {
          audio.currentTime = target;
        } catch {
          /* ignore an out-of-range seek */
        }
      } else if (Math.abs(drift) > 0.09) {
        // Nudge the rate back toward the video clock without restarting.
        audio.playbackRate = drift > 0
          ? Math.max(0.5, rate * 0.97)
          : Math.min(2, rate * 1.03);
      }
    };

    const tick = () => {
      sync();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const onPlay = () => {
      video.muted = true;
      sync();
    };
    const onVolumeChange = () => {
      if (!video.muted) video.muted = true;
    };
    const onPause = () => {
      syncBackground(false);
      pauseSpeech();
    };
    const onSeeking = () => {
      syncBackground(!video.paused);
      pauseSpeech();
    };
    const onSeeked = () => {
      sync();
    };
    const onEnded = () => {
      syncBackground(false);
      pauseSpeech();
    };
    video.addEventListener("play", onPlay);
    video.addEventListener("volumechange", onVolumeChange);
    video.addEventListener("pause", onPause);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("ended", onEnded);
    return () => {
      cancelAnimationFrame(raf);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("ended", onEnded);
      syncBackground(false);
      pauseSpeech();
    };
    // Mounted once per video (videoUrl only): segment edits and background
    // URL changes flow through refs, so typing never interrupts playback.
  }, [videoUrl]);

  if (!videoUrl || failed) {
    return (
      <div className={reference ? "video-stage-reference overflow-hidden bg-black" : "panel overflow-hidden"}>
        <div className={reference ? "relative flex h-full w-full items-center justify-center bg-black/40" : "relative flex aspect-video max-h-[420px] w-full items-center justify-center bg-black/40"}>
          {poster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={assetUrl(poster)} alt="" className="absolute inset-0 h-full w-full object-cover opacity-30" />
          ) : null}
          <div className="relative z-10 flex max-w-md flex-col items-center gap-3 px-6 py-8 text-center">
            <div className="grid h-14 w-14 place-items-center rounded-2xl border border-dashed border-white/15 bg-white/[0.04] text-white/60">
              <Film size={22} />
            </div>
            <div className="font-khmer text-[14px] text-white/80">
              {failed
                ? "រកមិនឃើញឯកសារវីដេអូដើមទេ — វាអាចត្រូវបានលុបចេញពីថាស។ (Source video file is missing from disk.)"
                : "មិនទាន់មានវីដេអូសម្រាប់គម្រោងនេះទេ។ (No source video yet.)"}
            </div>
            <p className="font-khmer text-xs leading-relaxed text-white/60">
              អត្ថបទ និងសំឡេងខ្មែរនៅតែមានដដែល។ សូមផ្ទុកវីដេអូដើមឡើងវិញ ដើម្បីភ្ជាប់វាមកគម្រោងនេះវិញ — មិនចាំបាច់ដំណើរការឡើងវិញទេ។
            </p>
            {onRelinkSource ? (
              <label
                className="btn btn-primary btn-sm cursor-pointer"
                title="Re-upload the original video file to relink it to this project"
              >
                <span className="font-khmer">{relinking ? "កំពុងផ្ទុកឡើង…" : "ផ្ទុកវីដេអូដើមឡើងវិញ (Relink)"}</span>
                <input
                  type="file"
                  accept="video/*,.mkv,.avi,.mov,.mp4,.webm"
                  className="hidden"
                  disabled={relinking}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) onRelinkSource(file);
                  }}
                />
              </label>
            ) : null}
          </div>
          {caption && showCaptions ? <Caption segment={caption} speaker={speakerMap[caption.speaker_id || ""]} design={design} /> : null}
          <CreatorMark design={design} onPosition={onDesignChange} time={videoTime} playing={videoPlaying} />
        </div>
      </div>
    );
  }

  return (
    <div className={reference ? "video-stage-reference flex h-full flex-col overflow-hidden bg-black" : "panel overflow-hidden"}>
      {!hideHeader && !reference && (
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-white/[0.06] bg-black/20 px-3 py-3 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5" role="group" aria-label="Video frame ratio">
            <span className="mr-1 font-khmer text-xs text-white/60">ស៊ុម</span>
            {(["source", "16:9", "9:16", "1:1", "4:5"] as const).map((ratio) => (
              <button
                key={ratio}
                type="button"
                onClick={() => onDesignChange({ frameRatio: ratio })}
                aria-pressed={design.frameRatio === ratio}
                className={cn(
                  "rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition",
                  design.frameRatio === ratio
                    ? "border-emerald-300/40 bg-emerald-300/10 text-emerald-200"
                    : "border-white/[0.08] bg-white/[0.025] text-white/60 hover:text-white/75"
                )}
              >
                {ratio === "source" ? "ដើម" : ratio}
              </button>
            ))}
          </div>
          <div className="flex items-center rounded-lg border border-white/[0.08] bg-white/[0.025] p-0.5" role="group" aria-label="Video fit">
            {(["contain", "cover"] as const).map((fit) => (
              <button
                key={fit}
                type="button"
                onClick={() => onDesignChange({
                  videoFit: fit,
                  videoZoom: fit === "cover" ? Math.max(1, design.videoZoom) : design.videoZoom,
                })}
                aria-pressed={design.videoFit === fit}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-xs transition",
                  design.videoFit === fit ? "bg-white/10 text-white/85" : "text-white/60 hover:text-white/70"
                )}
              >
                {fit === "contain" ? "សមទាំងមូល" : "បំពេញស៊ុម"}
              </button>
            ))}
          </div>
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:flex-none">
          <button
            type="button"
            onClick={() => onDesignChange({ videoZoom: Math.max(design.videoFit === "cover" ? 1 : 0.5, Math.round((design.videoZoom - 0.1) * 10) / 10) })}
            aria-label="Zoom out"
            title="Zoom out"
            disabled={design.videoZoom <= (design.videoFit === "cover" ? 1 : 0.5)}
            className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.08] text-white/55 transition hover:bg-white/[0.06] hover:text-white"
          >
            <ZoomOut size={14} />
          </button>
          <input
            aria-label="Video zoom"
            type="range"
            min={design.videoFit === "cover" ? "100" : "50"}
            max="200"
            step="5"
            value={Math.round(design.videoZoom * 100)}
            onChange={(event) => onDesignChange({ videoZoom: Number(event.target.value) / 100 })}
            className="h-1.5 w-20 min-w-0 accent-emerald-300 sm:w-32"
          />
          <button
            type="button"
            onClick={() => onDesignChange({ videoZoom: Math.min(2, Math.round((design.videoZoom + 0.1) * 10) / 10) })}
            aria-label="Zoom in"
            title="Zoom in"
            className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.08] text-white/55 transition hover:bg-white/[0.06] hover:text-white"
          >
            <ZoomIn size={14} />
          </button>
          <span className="w-11 text-right text-xs tabular-nums text-white/60">{Math.round(design.videoZoom * 100)}%</span>
          <button
            type="button"
            onClick={() => onDesignChange({ videoZoom: 1, videoFit: "contain", frameRatio: "source" })}
            aria-label="Reset preview framing"
            title="កំណត់ស៊ុមឡើងវិញ"
            className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.08] text-white/60 transition hover:bg-white/[0.06] hover:text-white"
          >
            <RotateCcw size={13} />
          </button>
        </div>
      </div>
      )}
      <div className={reference ? "relative min-h-0 flex-1 bg-black" : "bg-[#050909] px-2 py-3 sm:px-5 sm:py-5"}>
        <div
          className={reference ? "relative h-full w-full overflow-hidden bg-black" : "relative mx-auto overflow-hidden bg-black shadow-[0_16px_50px_rgba(0,0,0,0.42)] ring-1 ring-white/[0.08]"}
          style={reference ? undefined : { width: "100%", maxWidth: `${frameMaxWidth}px`, aspectRatio: frameRatio }}
        >
          <video
            ref={videoRef}
            src={assetUrl(videoUrl)}
            poster={poster ? assetUrl(poster) : undefined}
            controls={!reference}
            preload="metadata"
            playsInline
            muted
            onTimeUpdate={(event) => {
              const t = event.currentTarget.currentTime;
              setVideoTime(t);
              // F12: throttled lift, lowered from 0.25s to 0.1s so the
              // playhead (timeline + caption timing) tracks the video
              // more closely. The rAF sync loop above already runs every
              // frame for dub audio; the 0.1s lift is enough for the
              // playhead without re-rendering on every frame.
              if (Math.abs(t - lastReportedTime.current) > 0.1) {
                lastReportedTime.current = t;
                onTimeUpdateRef.current?.(t);
              }
            }}
            onSeeking={(event) => setVideoTime(event.currentTarget.currentTime)}
            onPlay={() => setVideoPlaying(true)}
            onPause={() => setVideoPlaying(false)}
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              if (video.videoWidth > 0 && video.videoHeight > 0) {
                setSourceRatio(video.videoWidth / video.videoHeight);
              }
            }}
            onError={() => setFailed(true)}
            className="h-full w-full transition-transform duration-150"
            style={{ objectFit: design.videoFit, transform: `scale(${design.videoZoom})` }}
          />
          {backgroundAudioUrl ? (
            <audio
              ref={backgroundRef}
              src={assetUrl(backgroundAudioUrl)}
              preload="metadata"
              className="hidden"
            />
          ) : null}
          {active && showCaptions ? <Caption segment={active} speaker={speakerMap[active.speaker_id || ""]} design={design} /> : null}
          {design.creatorSafeZone ? <div aria-hidden="true" className="pointer-events-none absolute inset-[6%_6%_20%] z-[5] rounded-lg border border-dashed border-cyan-200/20"><span className="absolute -bottom-5 left-1 text-xs text-cyan-100/60">SAFE AREA</span></div> : null}
          <CreatorMark design={design} onPosition={onDesignChange} time={videoTime} playing={videoPlaying} />
        </div>
      </div>
      {!reference && (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/[0.06] px-3 py-2.5">
        <button
          onClick={() => setDub((value) => !value)}
          className={cn("btn btn-ghost btn-sm", dub ? "text-emerald-300" : "text-white/60")}
          aria-pressed={dub}
          title={dub ? "បិទសំឡេងខ្មែរ (M)" : "បើកសំឡេងខ្មែរ (M)"}
        >
          {dub ? <Volume2 size={14} /> : <VolumeX size={14} />}
          <span className="font-khmer">សំឡេងខ្មែរ {dub ? "បើក" : "បិទ"}</span>
        </button>
        <span className="flex items-center gap-1.5 text-xs text-white/60">
          <Languages size={13} />
          អក្សររត់ខ្មែរ
        </span>
        <span className="flex items-center gap-1.5 text-xs text-white/60">
          <VolumeX size={13} />
          សំឡេងដើមបិទ{backgroundAudioUrl ? " · រក្សាតន្ត្រី/បរិយាកាស" : ""}
        </span>
        {dubVolume === undefined ? (
          <label className="flex items-center gap-1.5 text-xs text-white/60">
            <Volume2 size={13} />
            <span className="font-khmer">សំឡេងខ្មែរ</span>
            <input
              aria-label="Dub volume"
              type="range"
              min="0"
              max="100"
              step="5"
              value={Math.round(dubVolumeValue * 100)}
              disabled={!dub || mutedDub}
              onChange={(event) => setDubVolumeState(Number(event.target.value) / 100)}
              className="h-1.5 w-20 accent-emerald-300 disabled:opacity-30"
            />
            <span className="w-8 text-right tabular-nums">{Math.round(dubVolumeValue * 100)}%</span>
          </label>
        ) : null}
        {backgroundAudioUrl && backgroundVolume === undefined ? (
          <label className="flex items-center gap-1.5 text-xs text-white/60">
            <span className="font-khmer">តន្ត្រីផ្ទៃខាងក្រោយ</span>
            <input
              aria-label="Background music volume"
              type="range"
              min="0"
              max="100"
              step="5"
              value={Math.round(backgroundVolumeValue * 100)}
              disabled={mutedBackground}
              onChange={(event) => setBackgroundVolumeState(Number(event.target.value) / 100)}
              className="h-1.5 w-20 accent-emerald-300 disabled:opacity-30"
            />
            <span className="w-8 text-right tabular-nums">{Math.round(backgroundVolumeValue * 100)}%</span>
          </label>
        ) : null}
        {/* F9: badge status chip — always states why the creator badge is
            (or is not) visible, so a hidden badge is never a mystery. */}
        <span
          className={cn(
            "chip text-xs",
            creatorBadgeVisible ? "chip-jade" : "chip-gold"
          )}
          title={creatorBadgeState}
        >
          {creatorBadgeState}
        </span>
        {selected ? (
          <button
            onClick={() => onSelect(selected.id)}
            className="ml-auto text-xs text-white/60 transition hover:text-emerald-300"
          >
            {formatTime(selected.start)} – {formatTime(selected.end)}
          </button>
        ) : null}
      </div>
      )}
    </div>
  );
}

function Caption({ segment, speaker, design }: { segment: Segment; speaker?: Speaker; design: EditorDesign }) {
  const text = segment.text_km_final || segment.text_km_draft;
  if (!text) return null;
  return (
    <div className={cn("pointer-events-none absolute inset-x-0 z-10 flex justify-center px-4", design.captionPosition === "top" ? "top-3" : "bottom-3")}>
      <div className="max-w-[92%] rounded-xl bg-black/75 px-4 py-2.5 text-center shadow-[0_10px_40px_rgba(0,0,0,0.65)] backdrop-blur-sm">
        <div className="mb-1 flex items-center justify-center gap-2 text-xs text-white/60">
          {speaker ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: speaker.color }} />
              <span className="font-khmer">{speaker.label}</span>
            </>
          ) : null}
          <span className="tabular-nums">{formatTime(segment.start, true)}</span>
        </div>
        <div className="font-khmer leading-[1.7]" style={{ fontFamily: `"${design.captionFont}", var(--font-khmer)`, fontSize: `clamp(14px, ${design.captionSize / 12}vw, ${design.captionSize}px)`, color: design.captionColor }}>{text}</div>
      </div>
    </div>
  );
}

function CreatorMark({ design, onPosition, time, playing }: { design: EditorDesign; onPosition: (patch: Partial<EditorDesign>) => void; time: number; playing: boolean }) {
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);
  const dragging = useRef(false);
  const rawPosition = dragPoint || { x: design.creatorX, y: design.creatorY };
  const position = clampCreatorPosition(rawPosition.x, rawPosition.y, design);
  const hasLogo = design.creatorMode !== "text" && Boolean(design.logoData);
  const hasCredit = design.creatorMode !== "logo" && Boolean(design.credit.trim());
  if (!design.showLogo || (!hasLogo && !hasCredit)) return null;
  // F7: no timing gate in PREVIEW — the "Custom range" window applies to
  // export only (the export already sends creator_timing_mode/start/end),
  // so the badge used to vanish whenever the playhead was outside the
  // range, including at time 0 on load. The preview now always shows the
  // badge while showLogo is on and logo/credit content exists.
  const animation = CREATOR_ANIMATIONS.find((item) => item.id === design.creatorAnimation);
  const duration = (animation?.period || 2.4) / design.creatorAnimationSpeed;
  const glowDuration = (animation?.glowPeriod || 1.5) / design.creatorAnimationSpeed;
  const moveToPointer = (event: PointerEvent<HTMLButtonElement>) => {
    if (!dragging.current) return;
    const frame = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
    if (!frame) return;
    const nextPosition = clampCreatorPosition(
      ((event.clientX - frame.left) / frame.width) * 100,
      ((event.clientY - frame.top) / frame.height) * 100,
      design,
    );
    setDragPoint({ x: nextPosition.creatorX, y: nextPosition.creatorY });
  };
  const finishDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!dragging.current) return;
    moveToPointer(event);
    const frame = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
    if (frame) {
      onPosition(clampCreatorPosition(
        ((event.clientX - frame.left) / frame.width) * 100,
        ((event.clientY - frame.top) / frame.height) * 100,
        design,
      ));
    }
    dragging.current = false;
    setDragPoint(null);
  };
  const nudge = (event: KeyboardEvent<HTMLButtonElement>) => {
    const frame = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
    const incrementX = frame ? (event.shiftKey ? 10 : 1) / frame.width * 100 : (event.shiftKey ? 1 : 0.1);
    const incrementY = frame ? (event.shiftKey ? 10 : 1) / frame.height * 100 : (event.shiftKey ? 1 : 0.1);
    const move = { x: 0, y: 0 };
    if (event.key === "ArrowLeft") move.x = -incrementX;
    else if (event.key === "ArrowRight") move.x = incrementX;
    else if (event.key === "ArrowUp") move.y = -incrementY;
    else if (event.key === "ArrowDown") move.y = incrementY;
    else return;
    event.preventDefault();
    onPosition(clampCreatorPosition(design.creatorX + move.x, design.creatorY + move.y, design));
  };
  // F28: "double" and "gradient" now render distinctly instead of both
  // falling through to "solid". Gradient uses a border-image so the
  // outline itself is a visible colour gradient.
  const isGradientBorder = design.creatorBorderStyle === "gradient";
  return (
    <div className={cn(
      "credit-frame absolute z-20 flex -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center overflow-hidden rounded-xl bg-black/65 text-white shadow-lg backdrop-blur-sm active:cursor-grabbing",
      design.creatorLogoPosition === "top" && hasLogo ? "flex-col justify-center" : "flex-row",
      `credit-style-${design.creatorAnimation}`,
      design.creatorBorderStyle === "none" ? "credit-border-off" : !design.creatorBorderEnabled ? "credit-animation-off" : "",
      design.creatorBackgroundStyle === "gradient" ? "credit-bg-gradient" : ""
    )} style={{
      "--credit-bg": design.creatorBackgroundStyle === "black" ? "#000000" : design.creatorBackgroundStyle === "white" ? "#ffffff" : design.creatorBackground,
      "--credit-bg-opacity": `${design.creatorBackgroundStyle === "none" ? 0 : 100}%`,
      "--credit-a": design.creatorBorderColor,
      "--credit-b": design.creatorBorderColor,
      "--credit-border-color": design.creatorBorderColor,
      "--credit-speed-scale": design.creatorAnimationSpeed,
      color: design.creatorTextColor,
      // F8: floor preview opacity at 30% — 0–20% made the badge
      // invisible in the preview. Export keeps the real value.
      opacity: Math.max(0.3, design.creatorOpacity / 100),
      left: `${position.creatorX}%`,
      top: `${position.creatorY}%`,
      width: `${design.creatorBadgeWidth}%`,
      height: `${design.creatorBadgeHeight}%`,
      paddingInline: `${design.creatorBadgeWidth * 0.03}%`,
      gap: `${design.creatorBadgeWidth * 0.025}%`,
      borderWidth: `${design.creatorBorderWidth}px`,
      borderStyle: design.creatorBorderStyle === "dashed" ? "dashed" : design.creatorBorderStyle === "double" ? "double" : "solid",
      borderImageSource: isGradientBorder ? "linear-gradient(90deg, #22d3ee, #a78bfa, #f472b6, #fbbf24, #22d3ee)" : undefined,
      borderImageSlice: isGradientBorder ? 1 : undefined,
      animationDuration: `${duration}s, ${glowDuration}s`,
      animationDelay: `-${time}s, -${time}s`,
      animationDirection: design.creatorDirection === "ccw" ? "reverse, reverse" : "normal, normal",
      animationPlayState: playing ? "running" : "paused",
      filter: `drop-shadow(0 0 ${Math.round(design.creatorGlow / 14)}px ${design.creatorBorderColor}80)`,
    } as CSSProperties}>
      <button type="button" aria-label="Drag creator badge; use arrow keys to move" className="absolute inset-0 z-10 cursor-grab touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300" onPointerDown={(event) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={moveToPointer} onPointerUp={finishDrag} onPointerCancel={finishDrag} onKeyDown={nudge} />
      {hasLogo && design.creatorLogoPosition === "left" ? <img src={design.logoData} alt="" className={cn("pointer-events-none h-[80%] shrink-0 object-cover", design.creatorLogoShape === "circle" ? "rounded-full" : design.creatorLogoShape === "rounded" ? "rounded-xl" : "rounded-none")} style={{ width: `${design.creatorLogoSize * 7.4}%` }} /> : null}
      {hasLogo && design.creatorLogoPosition === "top" ? <img src={design.logoData} alt="" className={cn("pointer-events-none h-[42%] shrink-0 object-cover", design.creatorLogoShape === "circle" ? "rounded-full" : design.creatorLogoShape === "rounded" ? "rounded-lg" : "rounded-none")} style={{ width: `${design.creatorLogoSize * 7.4}%` }} /> : null}
      {hasCredit ? <span className="pointer-events-none min-w-0 flex-1 whitespace-pre-line font-medium leading-tight" style={{ fontFamily: `"${design.creatorFont}", var(--font-khmer)`, fontSize: `${design.creatorTextSize}px`, letterSpacing: `${design.creatorLetterSpacing}px`, textAlign: design.creatorTextAlign, WebkitTextStroke: design.creatorOutline ? `0.5px ${design.creatorOutlineColor}` : undefined, textShadow: design.creatorOutline ? `0 1px 2px ${design.creatorOutlineColor}` : undefined }}>{design.credit}</span> : null}
      {hasLogo && design.creatorLogoPosition === "right" ? <img src={design.logoData} alt="" className={cn("pointer-events-none h-[80%] shrink-0 object-cover", design.creatorLogoShape === "circle" ? "rounded-full" : design.creatorLogoShape === "rounded" ? "rounded-xl" : "rounded-none")} style={{ width: `${design.creatorLogoSize * 7.4}%` }} /> : null}
    </div>
  );
}
