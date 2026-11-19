"use client";

import { useState } from "react";
import { Download, FolderOpen, Loader2 } from "lucide-react";
import { api, assetUrl } from "@/lib/api";
import type { ExportFile } from "@/lib/types";

type Writable = { write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> };
type FileHandle = { createWritable(): Promise<Writable> };
type DirectoryHandle = { getFileHandle(name: string, options: { create: boolean }): Promise<FileHandle> };
type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileHandle>;
  showDirectoryPicker?: () => Promise<DirectoryHandle>;
};

async function copyDownload(url: string, writable: Writable, onProgress: (done: number, total: number) => void) {
  const response = await fetch(assetUrl(url));
  if (!response.ok || !response.body) throw new Error("Download failed. Please try again.");
  const total = Number(response.headers.get("content-length") || 0);
  const reader = response.body.getReader();
  let done = 0;
  try {
    while (true) {
      const { value, done: ended } = await reader.read();
      if (ended) break;
      if (value) {
        await writable.write(value);
        done += value.length;
        onProgress(done, total);
      }
    }
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

export function SaveToComputer({ projectId, files, deleteAfterDownload }: {
  projectId: string;
  files: ExportFile[];
  deleteAfterDownload: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");

  const saveFolder = async () => {
    const picker = window as PickerWindow;
    if (!picker.showDirectoryPicker) {
      setMessage("Your browser does not support choosing a folder here. Use Download files below; your browser settings choose the save folder.");
      return;
    }
    setBusy(true); setProgress(0); setMessage("");
    try {
      const directory = await picker.showDirectoryPicker();
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const handle = await directory.getFileHandle(file.filename, { create: true });
        await copyDownload(api.downloadUrl(projectId, file.kind), await handle.createWritable(), (done, total) => {
          setProgress(total ? Math.round((index * 100 + done / total * 100) / files.length) : 0);
        });
      }
      setProgress(100);
      if (deleteAfterDownload) await api.cleanupProject(projectId);
      setMessage("Saved to the folder you selected." + (deleteAfterDownload ? " Temporary project files were cleaned up." : ""));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setMessage(error instanceof Error ? `${error.message} Temporary files are still available; you can retry.` : "Save failed. Temporary files are still available.");
    } finally { setBusy(false); }
  };

  const saveVideo = async () => {
    const video = files.find((file) => file.kind === "video");
    const picker = window as PickerWindow;
    if (!video || !picker.showSaveFilePicker) return saveFolder();
    setBusy(true); setProgress(0); setMessage("");
    try {
      const handle = await picker.showSaveFilePicker({ suggestedName: video.filename });
      await copyDownload(api.downloadUrl(projectId, video.kind), await handle.createWritable(), (done, total) => setProgress(total ? Math.round(done / total * 100) : 0));
      if (deleteAfterDownload) await api.cleanupProject(projectId);
      setProgress(100);
      setMessage("Video saved to your selected location." + (deleteAfterDownload ? " Temporary project files were cleaned up." : ""));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setMessage(error instanceof Error ? `${error.message} Temporary files are still available; you can retry.` : "Save failed. Temporary files are still available.");
    } finally { setBusy(false); }
  };

  return <div className="mt-4 rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.04] p-4">
    <div className="font-khmer text-[13px] text-white/75">Save finished files to your computer</div>
    <p className="mt-1 font-khmer text-[12px] text-white/40">Choose a folder or choose a location for the MP4. Processing files stay temporary.</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button disabled={busy} onClick={saveVideo} className="btn btn-primary btn-sm">{busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Save video as…</button>
      <button disabled={busy} onClick={saveFolder} className="btn btn-ghost btn-sm"><FolderOpen size={14} /> Save all files to folder…</button>
      {files.map((file) => <a key={file.filename} href={api.downloadUrl(projectId, file.kind)} download={file.filename} className="btn btn-ghost btn-sm">Download {file.filename}</a>)}
    </div>
    {busy && <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${progress}%` }} /></div>}
    {message && <p className="mt-3 font-khmer text-[12px] text-white/60">{message}</p>}
  </div>;
}
