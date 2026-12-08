// P10 — browser notification + short beep when a job finishes or needs
// attention. Everything is guarded: if the Notification API or WebAudio is
// unavailable, or permission is denied, these functions silently do
// nothing and never throw, so the page can never crash on them.
// Permission is only requested after a user interaction (the bell button
// on the processing page), never on page load.
export type NotifyEvent = "done" | "attention";

export function notifySupported(): boolean {
  try {
    return typeof window !== "undefined" && "Notification" in window;
  } catch {
    return false;
  }
}

export function notifyPermission(): NotificationPermission | "unsupported" {
  if (!notifySupported()) return "unsupported";
  try {
    return Notification.permission;
  } catch {
    return "unsupported";
  }
}

/** Call only from a user gesture (bell button). Returns the new permission. */
export async function requestNotifyPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!notifySupported()) return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return notifyPermission();
  }
}

export function showJobNotification(event: NotifyEvent, title: string, body: string): void {
  try {
    if (!notifySupported() || Notification.permission !== "granted") return;
    const notification = new Notification(title, { body, tag: `camdub-job-${event}` });
    // Auto-close after 10s so it does not linger.
    window.setTimeout(() => {
      try {
        notification.close();
      } catch {
        /* ignore */
      }
    }, 10000);
  } catch {
    /* Notification construction can throw on some browsers — never crash. */
  }
}

/** Short two-tone beep via WebAudio. No audio file, no autoplay: only
 *  called from the job-status transition handler (after the user has
 *  interacted with the page at least once — the bell toggle or any click
 *  that enables sound). Guarded so a blocked AudioContext never throws. */
export function playBeep(): void {
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const playTone = (freq: number, startAt: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.12, startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + 0.3);
    };
    const now = ctx.currentTime + 0.02;
    playTone(880, now);
    playTone(1174.66, now + 0.32);
    window.setTimeout(() => {
      try {
        void ctx.close();
      } catch {
        /* ignore */
      }
    }, 1200);
  } catch {
    /* Audio blocked/unavailable — never crash the page. */
  }
}

/** Notify + beep for a job event. Call only when permission is already
 *  granted (or after the user enabled notifications); both inner calls
 *  are no-ops otherwise. */
export function notifyJobEvent(event: NotifyEvent, title: string, body: string): void {
  showJobNotification(event, title, body);
  playBeep();
}
