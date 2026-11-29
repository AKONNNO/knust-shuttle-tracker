// ODbL attribution chip, bottom-right of the 3D canvas.

export function SceneAttribution() {
  return (
    <div className="absolute bottom-2.5 right-2.5 z-10 pointer-events-none">
      <span className="rounded-md bg-card/70 backdrop-blur-sm px-2 py-1 text-[9px] font-medium text-muted-foreground">
        ©{" "}
        <a
          className="pointer-events-auto underline hover:text-foreground"
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noreferrer"
        >
          OpenStreetMap
        </a>{" "}
        contributors · Overpass API
      </span>
    </div>
  );
}
