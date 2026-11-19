"use client";

import { useEffect, useState } from "react";
import { ArrowUp, Folder, HardDrive, Loader2, Plus, X } from "lucide-react";
import { api } from "@/lib/api";
import type { StorageBrowseResult } from "@/lib/types";

export function StorageFolderPicker({ initialPath, onChoose, onClose }: {
  initialPath: string;
  onChoose: (path: string) => void;
  onClose: () => void;
}) {
  const [listing, setListing] = useState<StorageBrowseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const openPath = async (path?: string, allowRootFallback = false) => {
    setLoading(true); setError(""); setNotice("");
    try { setListing(await api.browseStorage(path)); }
    catch (err) {
      setError(err instanceof Error ? err.message : "Could not open this folder.");
      if (path && allowRootFallback) {
        try { setListing(await api.browseStorage()); } catch { /* Keep the original folder error visible. */ }
      }
    }
    finally { setLoading(false); }
  };

  useEffect(() => { void openPath(initialPath || undefined, Boolean(initialPath)); }, [initialPath]);

  const createTempFolder = async () => {
    if (!listing?.current) return;
    setCreating(true); setError("");
    try {
      const created = await api.createStorageFolder(listing.current);
      await openPath(created.path);
      if (created.used_fallback) setNotice(created.message);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not create the folder."); }
    finally { setCreating(false); }
  };

  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="storage-picker-title">
    <div className="panel w-full max-w-xl overflow-hidden border-white/15 shadow-2xl">
      <div className="flex items-start justify-between border-b border-white/[0.07] p-4 sm:p-5">
        <div>
        <h2 id="storage-picker-title" className="font-khmer text-[16px] font-semibold text-white/90">ជ្រើសថាស និងថតសម្រាប់ដំណើរការបណ្ដោះអាសន្ន</h2>
          <p className="mt-1 font-khmer text-[12px] text-white/40">ឯកសារដំណើរការនឹងប្រើថតនេះ ហើយអ្នកអាចជ្រើសថាសដែលមានទំហំទំនេរច្រើន។</p>
        </div>
        <button onClick={onClose} aria-label="Close folder picker" className="grid h-8 w-8 place-items-center rounded-lg text-white/45 hover:bg-white/10 hover:text-white"><X size={16} /></button>
      </div>
      <div className="p-4 sm:p-5">
        {listing?.current && <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2">
          <HardDrive size={14} className="shrink-0 text-cyan-300" />
          <div className="min-w-0 flex-1 break-all text-[12px] text-white/70">{listing.current}</div>
          {listing.free_bytes != null && <span className="shrink-0 text-[11px] text-white/35">{(listing.free_bytes / 1024 ** 3).toFixed(1)} GB free</span>}
        </div>}
        {listing?.current && <button disabled={loading} onClick={() => void openPath()} className="mt-3 flex items-center gap-2 rounded-lg px-3 py-2 text-left font-khmer text-[12px] text-cyan-200/75 hover:bg-cyan-400/[0.06]"><HardDrive size={14} /> មើលថាសទាំងអស់</button>}
        {listing?.parent && <button disabled={loading} onClick={() => void openPath(listing.parent!)} className="mt-3 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left font-khmer text-[12px] text-white/55 hover:bg-white/[0.06]"><ArrowUp size={14} /> ថតខាងលើ</button>}
        <div className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-white/[0.07] bg-black/20 p-1">
          {loading ? <div className="flex items-center justify-center gap-2 p-8 font-khmer text-[12px] text-white/45"><Loader2 size={15} className="animate-spin" /> កំពុងផ្ទុកថត…</div>
            : listing?.folders.length ? listing.folders.map((folder) => <button key={folder.path} onClick={() => void openPath(folder.path)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[12px] text-white/65 hover:bg-cyan-400/[0.08] hover:text-white"><Folder size={14} className="shrink-0 text-amber-200/70" /><span className="min-w-0 flex-1 truncate">{folder.name}</span>{folder.free_bytes != null && <span className="text-[10px] text-white/30">{(folder.free_bytes / 1024 ** 3).toFixed(1)} GB free</span>}</button>)
            : <div className="p-6 text-center font-khmer text-[12px] text-white/35">គ្មានថតរងទេ។ អ្នកអាចជ្រើសថតនេះបាន។</div>}
        </div>
        {error && <p role="alert" className="mt-3 rounded-lg border border-rose-400/20 bg-rose-400/[0.05] px-3 py-2 text-[12px] text-rose-200/85">{error}</p>}
        {notice && <p role="status" className="mt-3 rounded-lg border border-emerald-400/20 bg-emerald-400/[0.05] px-3 py-2 text-[12px] text-emerald-100/80">{notice}</p>}
        <div className="mt-4 flex flex-wrap justify-between gap-2">
          {listing?.current ? <button disabled={creating || loading} onClick={createTempFolder} className="btn btn-ghost btn-sm font-khmer">{creating ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} បង្កើតថត KhmerDubTemp នៅទីនេះ</button> : <span className="self-center font-khmer text-[11px] text-white/35">ជ្រើសថាសដើម្បីមើលថត។</span>}
          <div className="ml-auto flex gap-2">
            <button onClick={onClose} className="btn btn-ghost btn-sm font-khmer">បោះបង់</button>
            <button disabled={!listing?.current || loading} onClick={() => listing?.current && onChoose(listing.current)} className="btn btn-primary btn-sm font-khmer">ប្រើថតនេះ</button>
          </div>
        </div>
      </div>
    </div>
  </div>;
}
