/**
 * Small GPS-accuracy pill for a live bus. Shows how tightly the raw GPS fix
 * sits on its map-matched route position: green ≈ tight fix, amber ≈ drifting,
 * red ≈ far off-route or unmatched. `null` means the fix could not be matched.
 */
export function GpsAccuracyBadge({ accuracyM }: { accuracyM: number | null }) {
  const tone =
    accuracyM == null
      ? "bg-red-500/10 text-red-600"
      : accuracyM < 15
        ? "bg-emerald-500/10 text-emerald-600"
        : accuracyM < 50
          ? "bg-amber-500/10 text-amber-600"
          : "bg-red-500/10 text-red-600";

  const title =
    accuracyM == null
      ? "GPS signal weak — position not matched to the route"
      : `GPS accuracy: the live fix is ~${Math.round(accuracyM)} m from the route line`;

  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0 ${tone}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {accuracyM == null ? "GPS weak" : `±${Math.round(accuracyM)} m`}
    </span>
  );
}
