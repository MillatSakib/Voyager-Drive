"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  Play,
  Pause,
  RotateCcw,
  Volume2,
  Volume1,
  VolumeX,
  Repeat,
  Music,
  FastForward,
  Rewind,
  AlertTriangle,
} from "lucide-react";
import { getInitialMediaPreference, saveMediaPreference } from "@/lib/mediaPreference";
import { useProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";

interface AudioPlayerProps {
  src: string;
  filename: string;
  sizeFormatted?: string;
  coverUrl?: string;
  allowDownload?: boolean;
  streamTicketUrl?: string;
}

function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return "00:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const AudioPlayer: React.FC<AudioPlayerProps> = ({
  src,
  filename,
  sizeFormatted,
  coverUrl,
  allowDownload = true,
  streamTicketUrl,
}) => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationFrameRef = useRef<number | null>(null);

  const initialPref = getInitialMediaPreference();
  const { resolvedSrc: streamSrc, error: ticketError } = useProtectedStreamUrl({
    src,
    allowDownload,
    streamTicketUrl,
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(initialPref.volume);
  const [isMuted, setIsMuted] = useState(initialPref.isMuted);
  const [isLooping, setIsLooping] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [audioError, setAudioError] = useState<string | null>(null);

  useEffect(() => {
    setAudioError(ticketError);
  }, [ticketError]);

  // Restore saved volume preference & sync across players
  useEffect(() => {
    const pref = getInitialMediaPreference();
    setVolume(pref.volume);
    setIsMuted(pref.isMuted);
    if (audioRef.current) {
      audioRef.current.volume = pref.volume;
      audioRef.current.muted = pref.isMuted;
    }

    const handlePrefChange = (e: any) => {
      if (e.detail) {
        setVolume(e.detail.volume);
        setIsMuted(e.detail.isMuted);
        if (audioRef.current) {
          audioRef.current.volume = e.detail.volume;
          audioRef.current.muted = e.detail.isMuted;
        }
      }
    };

    window.addEventListener("media-preference-change", handlePrefChange);
    return () => window.removeEventListener("media-preference-change", handlePrefChange);
  }, []);

  // Sound Wave Visualizer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let phase = 0;
    const barCount = 42;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const width = canvas.width;
      const height = canvas.height;
      const barWidth = width / barCount - 3;

      if (isPlaying) {
        phase += 0.08;
      }

      for (let i = 0; i < barCount; i++) {
        const x = i * (barWidth + 3);
        // Harmonic waveform calculation
        let barHeight = 8;
        if (isPlaying) {
          const sin1 = Math.sin(phase + i * 0.28);
          const cos1 = Math.cos(phase * 0.7 + i * 0.15);
          const wave = Math.abs(sin1 * 0.6 + cos1 * 0.4);
          barHeight = Math.max(10, wave * (height * 0.85));
        } else {
          // Subtle resting state wave
          const wave = Math.abs(Math.sin(i * 0.18));
          barHeight = 10 + wave * 14;
        }

        const y = (height - barHeight) / 2;

        // Gradient from crimson to rose
        const grad = ctx.createLinearGradient(0, y, 0, y + barHeight);
        grad.addColorStop(0, "#f43f5e");
        grad.addColorStop(0.5, "#e11d48");
        grad.addColorStop(1, "#9f1239");

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 4);
        ctx.fill();

        // Glow
        if (isPlaying && i % 4 === 0) {
          ctx.shadowColor = "#f43f5e";
          ctx.shadowBlur = 8;
        } else {
          ctx.shadowBlur = 0;
        }
      }

      animationFrameRef.current = requestAnimationFrame(render);
    };

    render();

    return () => {
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    };
  }, [isPlaying]);

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (audioRef.current.paused) {
      audioRef.current
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    } else {
      audioRef.current.pause();
      setIsPlaying(false);
    }
  };

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      setCurrentTime(audioRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      setDuration(audioRef.current.duration || 0);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    setCurrentTime(time);
    if (audioRef.current) {
      audioRef.current.currentTime = time;
    }
  };

  const handleSkip = (seconds: number) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = Math.max(0, Math.min(duration, audioRef.current.currentTime + seconds));
  };

  const toggleMute = () => {
    if (!audioRef.current) return;
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    audioRef.current.muted = nextMuted;
    if (!nextMuted && volume === 0) {
      setVolume(0.5);
      audioRef.current.volume = 0.5;
      saveMediaPreference(0.5, false);
    } else {
      saveMediaPreference(volume, nextMuted);
    }
  };

  const handleVolumeChange = (newVol: number) => {
    const clamped = Math.max(0, Math.min(1, newVol));
    const muted = clamped === 0;
    setVolume(clamped);
    setIsMuted(muted);
    if (audioRef.current) {
      audioRef.current.volume = clamped;
      audioRef.current.muted = muted;
    }
    saveMediaPreference(clamped, muted);
  };

  const toggleLoop = () => {
    const next = !isLooping;
    setIsLooping(next);
    if (audioRef.current) {
      audioRef.current.loop = next;
    }
  };

  const toggleSpeed = () => {
    const rates = [1, 1.25, 1.5, 2, 0.75];
    const nextIdx = (rates.indexOf(playbackRate) + 1) % rates.length;
    const nextRate = rates[nextIdx];
    setPlaybackRate(nextRate);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
  };

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      className="w-full max-w-2xl mx-auto py-10 px-6 sm:px-10 flex flex-col items-center select-none"
    >
      {streamSrc && (
        <audio
          key={streamSrc}
          ref={audioRef}
          src={streamSrc}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onError={() => {
            setIsPlaying(false);
            setAudioError("Unable to play audio stream. Format may be unsupported or unavailable.");
          }}
          onContextMenu={(e) => e.preventDefault()}
          controlsList="nodownload"
          autoPlay
        />
      )}

      {audioError && (
        <div className="mb-4 px-4 py-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{audioError}</span>
        </div>
      )}

      {/* Visualizer / Cover Art Container */}
      <div className="w-full flex flex-col items-center justify-center mb-8">
        {coverUrl ? (
          <div className="relative w-48 h-48 sm:w-56 sm:h-56 rounded-3xl overflow-hidden shadow-2xl border border-white/10 ring-4 ring-red-500/20 group">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={coverUrl} alt={filename} className="w-full h-full object-cover" />
            <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                onClick={togglePlay}
                className="p-4 rounded-full bg-red-600 text-white shadow-xl hover:scale-110 active:scale-95 transition-transform"
              >
                {isPlaying ? <Pause className="w-6 h-6" /> : <Play className="w-6 h-6 ml-0.5" />}
              </button>
            </div>
          </div>
        ) : (
          <div className="w-full max-w-lg h-36 rounded-3xl bg-slate-900/90 dark:bg-black/90 border border-slate-200/20 dark:border-white/10 p-4 shadow-2xl flex flex-col items-center justify-center relative overflow-hidden backdrop-blur-xl">
            {/* Ambient Red Glow in background */}
            <div className="absolute inset-0 bg-gradient-to-r from-red-600/10 via-rose-500/15 to-red-600/10 pointer-events-none" />

            <canvas
              ref={canvasRef}
              width={480}
              height={100}
              className="w-full h-full relative z-10"
            />
          </div>
        )}
      </div>

      {/* Track Info */}
      <div className="text-center space-y-1 mb-6 max-w-md truncate">
        <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate" title={filename}>
          {filename}
        </h3>
        <p className="text-xs text-slate-500 dark:text-zinc-400 font-medium">
          Audio File {sizeFormatted ? `• ${sizeFormatted}` : ""}
        </p>
      </div>

      {/* Scrubber Timeline */}
      <div className="w-full max-w-lg space-y-2 mb-6">
        <div className="relative w-full h-2 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden cursor-pointer">
          <div
            className="h-full bg-gradient-to-r from-red-600 to-rose-500 rounded-full transition-all duration-100"
            style={{ width: `${progressPercent}%` }}
          />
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

        <div className="flex items-center justify-between text-xs font-mono text-slate-500 dark:text-zinc-400">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="w-full max-w-lg flex items-center justify-between gap-4">
        <button
          onClick={toggleLoop}
          className={`p-2.5 rounded-xl border transition-all cursor-pointer ${
            isLooping
              ? "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30"
              : "text-slate-400 hover:text-slate-700 dark:hover:text-white border-transparent hover:bg-slate-100 dark:hover:bg-white/5"
          }`}
          title="Loop Track"
        >
          <Repeat className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3">
          <button
            onClick={() => handleSkip(-10)}
            className="p-2.5 rounded-xl text-slate-600 dark:text-zinc-300 hover:text-red-500 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-white/5 transition-all active:scale-90 cursor-pointer"
            title="Rewind 10s"
          >
            <Rewind className="w-5 h-5" />
          </button>

          <button
            onClick={togglePlay}
            className="p-4 rounded-2xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white shadow-xl shadow-red-600/30 hover:scale-105 active:scale-95 transition-all cursor-pointer"
            title={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? <Pause className="w-6 h-6 fill-white" /> : <Play className="w-6 h-6 fill-white ml-0.5" />}
          </button>

          <button
            onClick={() => handleSkip(10)}
            className="p-2.5 rounded-xl text-slate-600 dark:text-zinc-300 hover:text-red-500 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-white/5 transition-all active:scale-90 cursor-pointer"
            title="Forward 10s"
          >
            <FastForward className="w-5 h-5" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          {/* Volume */}
          <div className="flex items-center gap-1.5">
            <button
              onClick={toggleMute}
              className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white transition-colors cursor-pointer"
              title={isMuted ? "Unmute" : "Mute"}
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="w-4 h-4 text-red-500" />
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
              className="w-16 h-1 rounded-full accent-red-500 cursor-pointer hidden sm:block"
            />
          </div>

          {/* Speed Toggle */}
          <button
            onClick={toggleSpeed}
            className="px-2.5 py-1 rounded-lg text-xs font-mono font-semibold text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
            title="Playback Speed"
          >
            {playbackRate}x
          </button>
        </div>
      </div>
    </div>
  );
};
