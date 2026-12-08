"use client";

import { useRef, useState } from "react";
import { FileVideo2, HardDrive, UploadCloud, X } from "lucide-react";
import { cn, formatBytes } from "@/lib/utils";
import { useToast } from "@/components/ToastProvider";

export const MAX_UPLOAD_BYTES = 4096 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ["mp4", "mov", "mkv", "mp3", "m4a", "flv"];

export function isSupportedUploadFile(file: File): boolean {
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  return (
    ALLOWED_EXTENSIONS.includes(ext) ||
    file.type.startsWith("video/") ||
    file.type.startsWith("audio/")
  );
}

// F24: size cap honouring settings.max_source_mb (0 = unlimited).
// `maxMb` defaults to the 4 GB cap when omitted; pass the settings value
// from the caller (e.g. settings.max_source_mb) to apply the user's limit.
export function maxUploadBytes(maxMb?: number): number {
  if (maxMb === 0) return Number.POSITIVE_INFINITY;
  if (typeof maxMb === "number" && Number.isFinite(maxMb) && maxMb > 0) {
    return maxMb * 1024 * 1024;
  }
  return MAX_UPLOAD_BYTES;
}

export function validateUploadFile(file: File, maxMb?: number): string | null {
  if (file.size > maxUploadBytes(maxMb)) {
    const limitLabel =
      maxMb === 0 ? "គ្មានកំណត់។" : maxMb === undefined ? "អតិបរមា 4GB។" : `អតិបរមា ${maxMb}MB។`;
    return `ឯកសារធំពេក។ ទំហំ${limitLabel}`;
  }
  if (!isSupportedUploadFile(file)) {
    return "ប្រភេទឯកសារមិនគាំទ្រ។ សូមជ្រើស MP4, MOV, MKV, MP3, M4A ឬ FLV។";
  }
  return null;
}

// F23: magic-byte check — a `.txt` renamed to `.mp4` must not pass.
// Reads only the first 16 bytes. Returns an error string when the content
// does not match any known video/audio signature, or null when it matches.
// The server-side signature check remains the authority; this only gives
// the user an early, clear error before upload.
export async function validateUploadFileSignature(file: File): Promise<string | null> {
  if (file.size === 0) {
    return "ឯកសារនេះទទេ។ សូមជ្រើសឯកសារវីដេអូ ឬអូឌីយ៉ូពិត។";
  }
  let head: Uint8Array;
  try {
    const buffer = await file.slice(0, 16).arrayBuffer();
    head = new Uint8Array(buffer);
  } catch {
    // If the bytes cannot be read, do not block the pick — the server
    // will validate the content on upload.
    return null;
  }
  const ascii = (start: number, length: number) =>
    String.fromCharCode(...head.slice(start, start + length));
  const isMp4Family = head.length >= 8 && ascii(4, 4) === "ftyp";
  const isWebmMkv =
    head.length >= 4 &&
    head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  const isAvi =
    head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "AVI ";
  const isMp3 =
    (head.length >= 3 && ascii(0, 3) === "ID3") ||
    (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  const isFlv = head.length >= 3 && ascii(0, 3) === "FLV";
  if (isMp4Family || isWebmMkv || isAvi || isMp3 || isFlv) return null;
  return "ឯកសារនេះមិនមែនជាវីដេអូ ឬអូឌីយ៉ូពិតទេ (ទោះបី extension ត្រឹមត្រូវក៏ដោយ)។ សូមជ្រើសឯកសារ MP4, MOV, MKV, MP3, M4A ឬ FLV ពិត។";
}

export function UploadDropzone({
  file,
  onFile,
  // F24: optional per-settings cap in MB (0 = unlimited). When omitted
  // the 4 GB default applies. Callers should pass settings.max_source_mb.
  maxMb,
}: {
  file: File | null;
  onFile: (file: File | null) => void;
  maxMb?: number;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { toast } = useToast();

  const openPicker = () => {
    if (!inputRef.current) return;
    // Let users reselect the same file after changing their choice.
    inputRef.current.value = "";
    inputRef.current.click();
  };

  const pick = async (next: File | null) => {
    if (!next) {
      setError(null);
      return onFile(null);
    }
    const problem = validateUploadFile(next, maxMb) ?? (await validateUploadFileSignature(next));
    if (problem) {
      setError(problem);
      toast("error", problem, "ឯកសារមិនត្រឹមត្រូវ");
      return;
    }
    setError(null);
    onFile(next);
  };

  const pickFiles = (files: FileList | null) => {
    if (!files || files.length === 0) {
      void pick(null);
      return;
    }
    if (files.length > 1) {
      const problem = "អាចប្រើបានតែមួយឯកសារក្នុងមួយដង។ សូមជ្រើស ឬទម្លាក់ឯកសារតែមួយ។";
      setError(problem);
      toast("error", problem, "ឯកសារមិនត្រឹមត្រូវ");
      return;
    }
    void pick(files[0]);
  };

  const maxLabel =
    maxMb === 0 ? "គ្មានកំណត់ទំហំ" : `អតិបរមា ${maxMb ?? 4096}MB`;

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        accept=".mp4,video/*,audio/*,.mkv,.flv,.mov,.m4a"
        className="hidden"
        onChange={(event) => pickFiles(event.target.files)}
      />
      <div
        role="group"
        aria-label="Choose a video from your computer"
        tabIndex={file ? undefined : 0}
        onClick={() => !file && openPicker()}
        onKeyDown={(event) => {
          if ((event.key === "Enter" || event.key === " ") && !file) {
            event.preventDefault();
            openPicker();
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          pickFiles(event.dataTransfer.files);
        }}
        className={cn(
          "relative flex min-h-[228px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-3xl border border-dashed px-6 py-10 text-center transition-all duration-300",
          dragging
            ? "border-emerald-400/70 bg-emerald-400/[0.08] shadow-[0_0_60px_-20px_rgba(52,211,153,0.6)]"
            : file
              ? "border-emerald-400/30 bg-white/[0.03]"
              : "border-white/15 bg-white/[0.02] hover:border-emerald-400/40 hover:bg-white/[0.035]"
        )}
      >
        <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />
        {file ? (
          <div className="relative flex w-full max-w-md items-center gap-4 rounded-2xl border border-white/10 bg-[#0a0e13]/80 p-4 text-left">
            <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-emerald-400/25 to-cyan-400/10 text-emerald-300">
              <FileVideo2 size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-khmer text-[13px] font-medium text-white/90">
                {file.name}
              </div>
              <div className="mt-0.5 text-[11px] text-white/35">{formatBytes(file.size)} • រួចរាល់</div>
              {/* F25: the permanently-full progress bar was removed — there
                  is no upload in progress at this point, so a full bar
                  was misleading. Real upload progress (when an upload
                  runs) should be rendered here with a real percent. */}
            </div>
            <button
              onClick={(event) => {
                event.stopPropagation();
                openPicker();
              }}
              className="btn btn-ghost btn-icon btn-sm shrink-0"
              aria-label="Choose a different video from any drive"
              title="Choose a different video from any drive"
            >
              <HardDrive size={14} />
            </button>
            <button
              onClick={(event) => {
                event.stopPropagation();
                void pick(null);
                if (inputRef.current) inputRef.current.value = "";
              }}
              className="btn btn-ghost btn-icon btn-sm shrink-0"
              aria-label="ដោះឯកសារ"
            >
              <X size={14} />
            </button>
          </div>
        ) : (
          <div className="relative flex flex-col items-center">
            <div
              className={cn(
                "relative grid h-16 w-16 place-items-center rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.08] to-white/[0.02] text-emerald-300 transition-transform duration-300",
                dragging && "scale-110"
              )}
            >
              <UploadCloud size={26} />
              <span className="absolute inset-0 rounded-2xl bg-emerald-400/10 blur-xl" />
            </div>
            <div className="mt-5 font-khmer text-[16px] font-medium text-white/90">
              ទម្លាក់វីដេអូនៅទីនេះ
            </div>
            <p className="mt-1.5 max-w-xs font-khmer text-[12px] leading-relaxed text-white/40">
              គាំទ្រ MP4, MOV, MKV, MP3 — ឬចុចដើម្បីជ្រើសឯកសារ
            </p>
            <button
              onClick={(event) => {
                event.stopPropagation();
                openPicker();
              }}
              className="btn btn-ghost btn-sm mt-4"
            >
              <HardDrive size={14} />
              <span>Choose MP4 from any drive</span>
            </button>
            <p className="mt-2 max-w-sm text-[11px] leading-relaxed text-white/40">
              Choose an MP4 from any drive. The system file picker lets you browse your computer.
            </p>
          </div>
        )}
        <span className="absolute bottom-3 right-4 text-[9px] uppercase tracking-[0.18em] text-white/20">
          {maxLabel}
        </span>
      </div>
      {error && (
        <p role="alert" className="mt-2 font-khmer text-[12px] leading-relaxed text-rose-200/85">
          {error}
        </p>
      )}
    </div>
  );
}
