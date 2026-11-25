"use client";

export interface MediaPreference {
  volume: number;
  isMuted: boolean;
}

const DEFAULT_PREFERENCE: MediaPreference = {
  volume: 1,
  isMuted: false,
};

let syncTimeout: NodeJS.Timeout | null = null;

export function getInitialMediaPreference(): MediaPreference {
  if (typeof window === "undefined") return DEFAULT_PREFERENCE;

  try {
    const savedVol = localStorage.getItem("custom_drive_volume");
    const savedMuted = localStorage.getItem("custom_drive_muted");

    let volume = 1;
    let isMuted = false;

    if (savedVol !== null) {
      const parsed = parseFloat(savedVol);
      if (!isNaN(parsed) && parsed >= 0 && parsed <= 1) {
        volume = parsed;
      }
    }

    if (savedMuted !== null) {
      isMuted = savedMuted === "true";
    }

    return { volume, isMuted };
  } catch {
    return DEFAULT_PREFERENCE;
  }
}

export function saveMediaPreference(volume: number, isMuted: boolean) {
  if (typeof window === "undefined") return;

  const clampedVol = Math.max(0, Math.min(1, volume));

  try {
    localStorage.setItem("custom_drive_volume", clampedVol.toString());
    localStorage.setItem("custom_drive_muted", isMuted ? "true" : "false");

    // Broadcast change to other mounted media players in the application
    window.dispatchEvent(
      new CustomEvent("media-preference-change", {
        detail: { volume: clampedVol, isMuted },
      })
    );
  } catch {}

  // Debounced persistence to user database preferences
  if (syncTimeout) clearTimeout(syncTimeout);
  syncTimeout = setTimeout(async () => {
    try {
      await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preferences: {
            volume: clampedVol,
            isMuted,
          },
        }),
      });
    } catch {}
  }, 500);
}

export function syncMediaPreferenceFromProfile(preferences?: {
  volume?: number;
  isMuted?: boolean;
  textWrap?: boolean;
}) {
  if (!preferences || typeof window === "undefined") return;

  try {
    if (typeof preferences.volume === "number" && !isNaN(preferences.volume)) {
      const clamped = Math.max(0, Math.min(1, preferences.volume));
      localStorage.setItem("custom_drive_volume", clamped.toString());
    }
    if (typeof preferences.isMuted === "boolean") {
      localStorage.setItem("custom_drive_muted", preferences.isMuted ? "true" : "false");
    }
    if (typeof preferences.textWrap === "boolean") {
      localStorage.setItem("custom_drive_text_wrap", preferences.textWrap ? "true" : "false");
    }
  } catch {}
}

export function getInitialTextWrapPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const saved = localStorage.getItem("custom_drive_text_wrap");
    if (saved === null) return true; // Default ON
    return saved === "true";
  } catch {
    return true;
  }
}

let textWrapSyncTimeout: NodeJS.Timeout | null = null;

export function saveTextWrapPreference(isWrapped: boolean, syncServer = true) {
  if (typeof window === "undefined") return;

  try {
    localStorage.setItem("custom_drive_text_wrap", isWrapped ? "true" : "false");
    window.dispatchEvent(
      new CustomEvent("text-wrap-preference-change", {
        detail: { isWrapped },
      })
    );
  } catch {}

  if (!syncServer) return;

  if (textWrapSyncTimeout) clearTimeout(textWrapSyncTimeout);
  textWrapSyncTimeout = setTimeout(async () => {
    try {
      await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preferences: {
            textWrap: isWrapped,
          },
        }),
      });
    } catch {}
  }, 400);
}

export function clearClientMediaSessionState(): void {
  if (syncTimeout) {
    clearTimeout(syncTimeout);
    syncTimeout = null;
  }
  if (textWrapSyncTimeout) {
    clearTimeout(textWrapSyncTimeout);
    textWrapSyncTimeout = null;
  }
  if (typeof window === "undefined") return;
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith("vid_pos_") || k.startsWith("pos_"))) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      localStorage.removeItem(k);
    }
  } catch {}
}
