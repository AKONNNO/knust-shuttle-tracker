// Serves the brand icon as a real PNG at any requested size, e.g.
// /api/icon/512, /api/icon/192, /api/icon/180. Used by the PWA manifest,
// the iOS apple-touch-icon and push-notification icons.
import { defineHandler } from "nitro";
import { getRouterParam, createError } from "nitro/h3";
import { renderIconPng } from "../../../utils/icon";

const MIN_SIZE = 16;
const MAX_SIZE = 512;

export default defineHandler(async (event) => {
  const raw = getRouterParam(event, "size");
  const size = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(size) || size < MIN_SIZE || size > MAX_SIZE) {
    throw createError({
      statusCode: 400,
      statusMessage: `size must be an integer between ${MIN_SIZE} and ${MAX_SIZE}`,
    });
  }

  const png = renderIconPng(size);
  return new Response(png, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(png.byteLength),
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
});
