"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Play,
  Pause,
  RotateCcw,
  Volume2,
  Volume1,
  VolumeX,
  Maximize,
  Minimize,
  PictureInPicture2,
  FastForward,
  Rewind,
  AlertTriangle,
} from "lucide-react";
import { getInitialMediaPreference, saveMediaPreference } from "@/lib/mediaPreference";
import { useProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";
import { captureThumbnailFromVideoElement } from "@/lib/thumbnailClient";

interface VideoPlayerProps {
  src: string;
  filename: string;
  allowDownload?: boolean;
  streamTicketUrl?: string;
  fitParent?: boolean;
  poster?: string;
  onThumbnailCaptured?: (dataUrl: string) => void;
}

function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return "00:00";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  src,
  filename,
  allowDownload = true,
  streamTicketUrl,
  fitParent = false,
  poster,
  onThumbnailCaptured,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hideControlsTimer = useRef<NodeJS.Timeout | null>(null);

  const initialPref = getInitialMediaPreference();
  const [ticketRetry, setTicketRetry] = useState(0);
  const { resolvedSrc: streamSrc, error: ticketError } = useProtectedStreamUrl({
    src,
    allowDownload,
    streamTicketUrl,
    retryKey: ticketRetry,
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(initialPref.volume);
  const [isMuted, setIsMuted] = useState(initialPref.isMuted);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [isHoveringTimeline, setIsHoveringTimeline] = useState(false);
  const [hoverTime, setHoverTime] = useState(0);
  const [hoverPosPercent, setHoverPosPercent] = useState(0);
  const posStorageKey = `vid_pos_${src.replace(/\?.*$/, "")}`;
  const restoredPosRef = useRef(false);
  const capturedThumbSrcRef = useRef<string | null>(null);
  const onThumbCapturedRef = useRef(onThumbnailCaptured);
  useEffect(() => {
    onThumbCapturedRef.current = onThumbnailCaptured;
  });

  useEffect(() => {
    setVideoError(ticketError);
  }, [ticketError]);

  useEffect(() => {
    restoredPosRef.current = false;
  }, [posStorageKey]);

  // Restore saved volume preference & sync across players
  useEffect(() => {
    const pref = getInitialMediaPreference();
    setVolume(pref.volume);
    setIsMuted(pref.isMuted);
    if (videoRef.current) {
      videoRef.current.volume = pref.volume;
      videoRef.current.muted = pref.isMuted;
    }

    const handlePrefChange = (e: any) => {
      if (e.detail) {
        setVolume(e.detail.volume);
        setIsMuted(e.detail.isMuted);
        if (videoRef.current) {
          videoRef.current.volume = e.detail.volume;
          videoRef.current.muted = e.detail.isMuted;
        }
      }
    };

    window.addEventListener("media-preference-change", handlePrefChange);
    return () => window.removeEventListener("media-preference-change", handlePrefChange);
  }, []);

  // Hide controls after inactivity
  const resetHideTimer = useCallback(() => {
    setShowControls(true);
    if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    if (isPlaying) {
      hideControlsTimer.current = setTimeout(() => {
        setShowControls(false);
        setShowSpeedMenu(false);
      }, 2500);
    }
  }, [isPlaying]);

  useEffect(() => {
    resetHideTimer();
    return () => {
      if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    };
  }, [isPlaying, resetHideTimer]);

  const togglePlay = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play();
      setIsPlaying(true);
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
    }
    resetHideTimer();
  };

  const handleTimeUpdate = () => {
    if (!videoRef.current) return;
    const curr = videoRef.current.currentTime;
    setCurrentTime(curr);
    try {
      localStorage.setItem(posStorageKey, curr.toString());
    } catch {}
  };

  const handleLoadedMetadata = () => {
    if (!videoRef.current) return;
    const dur = videoRef.current.duration || 0;
    setDuration(dur);
    if (!restoredPosRef.current) {
      restoredPosRef.current = true;
      try {
        const saved = localStorage.getItem(posStorageKey);
        if (saved) {
          const pos = parseFloat(saved);
          if (!isNaN(pos) && pos > 0 && (dur <= 0 || pos < dur - 1)) {
            videoRef.current.currentTime = pos;
          }
        }
      } catch {}
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const seekTo = parseFloat(e.target.value);
    setCurrentTime(seekTo);
    if (videoRef.current) {
      videoRef.current.currentTime = seekTo;
    }
  };

  const handleTimelineMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverPosPercent(percent * 100);
    setHoverTime(percent * duration);
    setIsHoveringTimeline(true);
  };

  const handleSkip = (seconds: number) => {
    if (!videoRef.current) return;
    videoRef.current.currentTime = Math.max(0, Math.min(duration, videoRef.current.currentTime + seconds));
    resetHideTimer();
  };

  const handleVolumeChange = (newVol: number) => {
    const clamped = Math.max(0, Math.min(1, newVol));
    const muted = clamped === 0;
    setVolume(clamped);
    setIsMuted(muted);
    if (videoRef.current) {
      videoRef.current.volume = clamped;
      videoRef.current.muted = muted;
    }
    saveMediaPreference(clamped, muted);
  };

  const toggleMute = () => {
    if (!videoRef.current) return;
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    videoRef.current.muted = nextMuted;
    if (!nextMuted && volume === 0) {
      setVolume(0.5);
      videoRef.current.volume = 0.5;
      saveMediaPreference(0.5, false);
    } else {
      saveMediaPreference(volume, nextMuted);
    }
  };

  const handleSpeedSelect = (rate: number) => {
    setPlaybackRate(rate);
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
    setShowSpeedMenu(false);
    resetHideTimer();
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      const fsEl = document.fullscreenElement || (document as any).webkitFullscreenElement;
      setIsFullscreen(Boolean(fsEl));
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    const fsEl = document.fullscreenElement || (document as any).webkitFullscreenElement;
    if (!fsEl && !isFullscreen) {
      if (containerRef.current.requestFullscreen) {
        containerRef.current.requestFullscreen().catch(() => setIsFullscreen(true));
      } else if ((containerRef.current as any).webkitRequestFullscreen) {
        (containerRef.current as any).webkitRequestFullscreen();
      } else {
        setIsFullscreen(true);
      }
    } else {
      if (fsEl && document.exitFullscreen) {
        document.exitFullscreen().catch(() => setIsFullscreen(false));
      } else if (fsEl && (document as any).webkitExitFullscreen) {
        (document as any).webkitExitFullscreen();
      } else {
        setIsFullscreen(false);
      }
    }
  }, [isFullscreen]);

  useEffect(() => {
    const handleCaptureEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isFullscreen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", handleCaptureEsc, true);
    return () => window.removeEventListener("keydown", handleCaptureEsc, true);
  }, [isFullscreen, toggleFullscreen]);

  const togglePictureInPicture = async () => {
    if (!videoRef.current) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await videoRef.current.requestPictureInPicture();
      }
    } catch {}
  };

  // Keyboard controls (refs avoid churning global window listeners on every 1s timer/timeUpdate tick)
  const keyActionsRef = useRef({ togglePlay, handleSkip, toggleMute, toggleFullscreen });
  useEffect(() => {
    keyActionsRef.current = { togglePlay, handleSkip, toggleMute, toggleFullscreen };
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (["input", "textarea", "select"].includes(tag)) return;
      if (!allowDownload && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        return;
      }
      if (e.code === "Space" || e.key === "k") {
        e.preventDefault();
        keyActionsRef.current.togglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        keyActionsRef.current.handleSkip(-5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        keyActionsRef.current.handleSkip(5);
      } else if (e.key === "m") {
        e.preventDefault();
        keyActionsRef.current.toggleMute();
      } else if (e.key === "f") {
        e.preventDefault();
        keyActionsRef.current.toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [allowDownload]);

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div
      ref={containerRef}
      onMouseMove={resetHideTimer}
      onMouseEnter={() => setShowControls(true)}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => {
        if (!allowDownload) e.preventDefault();
      }}
      className={`bg-black overflow-hidden flex items-center justify-center select-none group shadow-2xl ${
        isFullscreen
          ? "fixed inset-0 z-[99999] w-full h-[100dvh] rounded-none"
          : fitParent
          ? "relative w-full h-full flex-1 min-h-0 rounded-none"
          : "relative w-full h-[60dvh] md:h-[68dvh] min-h-[260px] rounded-2xl"
      }`}
    >
      {streamSrc ? (
        <video
          key={streamSrc}
          ref={videoRef}
          src={streamSrc}
          poster={poster}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onLoadedData={(e) => {
            if (onThumbCapturedRef.current && capturedThumbSrcRef.current !== src) {
              const dataUrl = captureThumbnailFromVideoElement(e.currentTarget);
              if (dataUrl) {
                capturedThumbSrcRef.current = src;
                onThumbCapturedRef.current(dataUrl);
              }
            }
          }}
          onEnded={() => setIsPlaying(false)}
          onError={() => {
            setVideoError("Unable to play video stream. The media format may be unsupported or the stream is currently unavailable.");
          }}
          onClick={togglePlay}
          onContextMenu={(e) => e.preventDefault()}
          controlsList="nodownload"
          disablePictureInPicture={!allowDownload}
          disableRemotePlayback={!allowDownload}
          className="w-full h-full object-contain cursor-pointer"
          playsInline
        />
      ) : !videoError ? (
        <div className="w-8 h-8 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
      ) : null}

      {/* Protective transparent overlay preventing direct video element right-click / drag when restricted */}
      {!allowDownload && !videoError && (
        <div
          className="absolute inset-0 z-10 cursor-pointer"
          onClick={togglePlay}
          onContextMenu={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
        />
      )}

      {/* Video Error Overlay */}
      {videoError && (
        <div className="absolute inset-0 bg-black/95 flex flex-col items-center justify-center p-6 text-center space-y-4 z-30">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-500">
            <AlertTriangle className="w-6 h-6 animate-pulse" />
          </div>
          <div className="space-y-1">
            <h4 className="text-sm font-semibold text-white">Video Playback Error</h4>
            <p className="text-xs text-slate-400 max-w-sm">{videoError}</p>
          </div>
          <button
            onClick={() => {
              setVideoError(null);
              if (!allowDownload) {
                setTicketRetry((c) => c + 1);
              } else if (videoRef.current) {
                videoRef.current.load();
              }
            }}
            className="px-4 py-2 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold shadow-lg shadow-red-600/30 transition-transform active:scale-95 cursor-pointer"
          >
            Retry Playback
          </button>
        </div>
      )}

      {/* Center Play Button Overlay on hover/pause */}
      {(!isPlaying || showControls) && !videoError && streamSrc && (
        <button
          onClick={togglePlay}
          className={`absolute z-20 p-5 rounded-full bg-black/60 hover:bg-black/80 text-white border border-white/20 backdrop-blur-md transition-all duration-300 hover:scale-110 active:scale-95 cursor-pointer ${
            isPlaying ? "opacity-0 hover:opacity-100" : "opacity-100 shadow-[0_0_40px_rgba(225,29,72,0.5)]"
          }`}
          title={isPlaying ? "Pause" : "Play"}
        >
          {isPlaying ? <Pause className="w-8 h-8 fill-white" /> : <Play className="w-8 h-8 fill-white ml-1" />}
        </button>
      )}

      {/* Bottom Controls Bar */}
      <div
        className={`absolute z-20 bottom-0 inset-x-0 bg-gradient-to-t from-black/95 via-black/70 to-transparent p-2.5 sm:p-5 transition-opacity duration-300 space-y-2 sm:space-y-2.5 ${
          showControls ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
      >
        {/* Timeline Scrubber */}
        <div
          className="relative w-full h-3 flex items-center cursor-pointer group/timeline"
          onMouseMove={handleTimelineMouseMove}
          onMouseLeave={() => setIsHoveringTimeline(false)}
        >
          {/* Hover time tooltip */}
          {isHoveringTimeline && (
            <div
              className="absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-md bg-black/90 text-white border border-white/10 text-[10px] font-mono pointer-events-none shadow-md"
              style={{ left: `${hoverPosPercent}%` }}
            >
              {formatTime(hoverTime)}
            </div>
          )}

          {/* Track background */}
          <div className="w-full h-1.5 rounded-full bg-white/20 group-hover/timeline:h-2 transition-all relative overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-red-600 to-rose-500 rounded-full relative"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          {/* Interactive Range Input */}
          <input
            type="range"
            min={0}
            max={duration || 100}
            step={0.1}
            value={currentTime}
            onChange={handleSeek}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>

        {/* Buttons Row */}
        <div className="flex items-center justify-between gap-2 text-white text-xs">
          {/* Left Controls: Play, Skip, Volume, Time */}
          <div className="flex items-center gap-1 sm:gap-3 min-w-0">
            <button
              onClick={togglePlay}
              className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer"
              title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            >
              {isPlaying ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white" />}
            </button>

            <button
              onClick={() => handleSkip(-10)}
              className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer"
              title="Rewind 10s"
            >
              <Rewind className="w-4 h-4" />
            </button>

            <button
              onClick={() => handleSkip(10)}
              className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer"
              title="Fast Forward 10s"
            >
              <FastForward className="w-4 h-4" />
            </button>

            {/* Volume Control */}
            <div className="flex items-center gap-1.5 group/vol">
              <button
                onClick={toggleMute}
                className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer"
                title={isMuted ? "Unmute" : "Mute"}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="w-4 h-4 text-red-400" />
                ) : volume < 0.5 ? (
                  <Volume1 className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                className="hidden sm:block w-16 h-1 rounded-full accent-red-500 cursor-pointer transition-all opacity-80 hover:opacity-100"
              />
            </div>

            {/* Timestamps */}
            <span className="font-mono text-[10px] sm:text-[11px] text-zinc-300 ml-0.5 sm:ml-1 whitespace-nowrap">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>

          {/* Right Controls: Speed, PiP, Fullscreen */}
          <div className="flex items-center gap-1 sm:gap-2 relative shrink-0">
            {/* Playback speed selector */}
            <div className="relative">
              <button
                onClick={() => setShowSpeedMenu(!showSpeedMenu)}
                className="px-2 py-1 rounded-lg hover:bg-white/15 text-[11px] font-mono font-semibold transition-colors cursor-pointer"
                title="Playback speed"
              >
                {playbackRate}x
              </button>

              {showSpeedMenu && (
                <div className="absolute bottom-8 right-0 bg-black/90 border border-white/15 backdrop-blur-md rounded-xl p-1 shadow-2xl flex flex-col gap-0.5 z-30">
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                    <button
                      key={rate}
                      onClick={() => handleSpeedSelect(rate)}
                      className={`px-3 py-1 rounded-lg text-[11px] font-mono text-left transition-colors cursor-pointer ${
                        playbackRate === rate ? "bg-red-600 text-white" : "hover:bg-white/10 text-zinc-300"
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            {allowDownload && (
              <button
                onClick={togglePictureInPicture}
                className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer hidden sm:inline-flex"
                title="Picture in Picture"
              >
                <PictureInPicture2 className="w-4 h-4" />
              </button>
            )}

            <button
              onClick={toggleFullscreen}
              className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer"
              title={isFullscreen ? "Exit Fullscreen (f)" : "Fullscreen (f)"}
            >
              {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
