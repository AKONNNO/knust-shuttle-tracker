// Glass info panel shown when a building is clicked in the 3D view. Shows the
// resolved OSM tags + a link to the real footprint on openstreetmap.org.

import { Building2, ExternalLink, Image as ImageIcon, X } from "lucide-react";
import type { BuildingMeta } from "@/lib/osm/buildingsGeometry";
import type { BuildingType } from "@/lib/osm/buildingPalette";

const BUCKET_LABELS: Record<BuildingType, string> = {
  university: "University",
  education: "Education",
  residential: "Residential",
  commercial: "Commercial",
  religious: "Religious",
  industrial: "Industrial",
  institutional: "Institutional",
  default: "Building",
};

interface BuildingInfoPanelProps {
  meta: BuildingMeta | null;
  onClose: () => void;
}

export function BuildingInfoPanel({ meta, onClose }: BuildingInfoPanelProps) {
  if (!meta) return null;

  const { tags } = meta;
  const name = tags.name || "Unnamed building";
  const osmLinks = [
    `https://www.openstreetmap.org/${meta.osmType}/${meta.osmId}`,
    `https://www.openstreetmap.org/edit?${meta.osmType}=${meta.osmId}`,
  ];

  return (
    <div className="absolute bottom-2.5 left-2.5 z-10 max-w-[240px]">
      <div className="glass rounded-2xl p-3.5 shadow-[0_10px_40px_-18px_rgba(0,0,0,0.5)]">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-bold leading-tight">{name}</p>
            <p className="text-[11px] font-medium text-muted-foreground">
              {BUCKET_LABELS[meta.bucket] ?? "Building"}
            </p>
          </div>
          <button
            onClick={onClose}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Close building info"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
          <dt className="inline-flex items-center gap-1 text-muted-foreground">
            <ImageIcon className="h-3 w-3" /> Height
          </dt>
          <dd className="text-right font-semibold">
            {meta.height ? `${Math.round(meta.height)} m` : "—"}
          </dd>
          <dt className="text-muted-foreground">Levels</dt>
          <dd className="text-right font-semibold">
            {tags["building:levels"] ? `${tags["building:levels"]}` : "—"}
          </dd>
          <dt className="text-muted-foreground">OSM</dt>
          <dd className="text-right font-semibold text-muted-foreground">
            #{meta.osmId}
          </dd>
        </dl>

        <div className="mt-3 flex flex-col gap-1.5">
          {osmLinks.map((href) => (
            <a
              key={href}
              href={href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
            >
              <ExternalLink className="h-3 w-3" />
              {href.includes("/edit?") ? "Edit in OSM" : "Open in OSM"}
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
