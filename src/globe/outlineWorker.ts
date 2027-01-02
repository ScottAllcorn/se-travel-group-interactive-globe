import type { DetailTile, LonLat } from "./geo";
import { cruiseRiverOverlay, detailOutlineLines, midRiverLines } from "./lineLayers";

type DetailRequest = {
  id: number;
  kind: "detail";
  tile: DetailTile;
  route: LonLat[];
};

type MidRiverRequest = {
  id: number;
  kind: "mid-rivers";
  rivers: LonLat[][];
  route: LonLat[];
};

self.onmessage = (event: MessageEvent<DetailRequest | MidRiverRequest>) => {
  const message = event.data;
  if (message.kind === "detail") {
    const plain = detailOutlineLines(message.tile, message.route, false);
    const noRiver = detailOutlineLines(message.tile, message.route, true);
    const rivers = cruiseRiverOverlay(message.tile.rivers, message.tile.riverExtensions, message.route);
    self.postMessage({ id: message.id, kind: "detail", plain, noRiver, rivers });
    return;
  }
  const lines = midRiverLines(message.rivers, message.route, null);
  self.postMessage({ id: message.id, kind: "mid-rivers", lines });
};
