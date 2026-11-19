export default function Loading() {
  return (
    <div className="grid min-h-[55vh] place-items-center">
      <div className="flex flex-col items-center gap-4">
        <div className="relative h-12 w-12">
          <div className="absolute inset-0 rounded-full border-2 border-emerald-400/20" />
          <div className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-emerald-400" />
        </div>
        <p className="font-khmer text-[12px] text-white/40">កំពុងផ្ទុក…</p>
      </div>
    </div>
  );
}
