export function AuroraBackground() {
  return (
    <div className="aurora" aria-hidden="true">
      <div
        className="aurora-blob animate-float"
        style={{
          top: "-12%",
          left: "-8%",
          width: 560,
          height: 560,
          background:
            "radial-gradient(circle at 35% 35%, rgba(52,211,153,0.55), rgba(16,185,129,0.12) 55%, transparent 72%)",
        }}
      />
      <div
        className="aurora-blob animate-pulseGlow"
        style={{
          top: "-18%",
          right: "-6%",
          width: 620,
          height: 620,
          background:
            "radial-gradient(circle at 55% 45%, rgba(34,211,238,0.45), rgba(59,130,246,0.1) 55%, transparent 72%)",
          animationDelay: "-2s",
        }}
      />
      <div
        className="aurora-blob animate-float"
        style={{
          bottom: "-22%",
          left: "28%",
          width: 680,
          height: 520,
          background:
            "radial-gradient(circle at 50% 50%, rgba(167,139,250,0.3), rgba(251,191,36,0.08) 55%, transparent 75%)",
          animationDelay: "-4s",
        }}
      />
      <div className="absolute inset-0 grid-bg opacity-60" />
      <div className="aurora-noise" />
    </div>
  );
}
