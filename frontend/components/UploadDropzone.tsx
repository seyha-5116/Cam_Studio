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

export function validateUploadFile(file: File): string | null {
  if (file.size > MAX_UPLOAD_BYTES) {
    return "ឯកសារធំពេក។ ទំហំអតិបរមា 4GB។";
  }
  if (!isSupportedUploadFile(file)) {
    return "ប្រភេទឯកសារមិនគាំទ្រ។ សូមជ្រើស MP4, MOV, MKV, MP3, M4A ឬ FLV។";
  }
  return null;
}

export function UploadDropzone({
  file,
  onFile,
}: {
  file: File | null;
  onFile: (file: File | null) => void;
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

  const pick = (next: File | null) => {
    if (!next) {
      setError(null);
      return onFile(null);
    }
    const problem = validateUploadFile(next);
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
      pick(null);
      return;
    }
    if (files.length > 1) {
      const problem = "អាចប្រើបានតែមួយឯកសារក្នុងមួយដង។ សូមជ្រើស ឬទម្លាក់ឯកសារតែមួយ។";
      setError(problem);
      toast("error", problem, "ឯកសារមិនត្រឹមត្រូវ");
      return;
    }
    pick(files[0]);
  };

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
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                <div className="h-full w-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400" />
              </div>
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
                pick(null);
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
          អតិបរមា 4GB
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
