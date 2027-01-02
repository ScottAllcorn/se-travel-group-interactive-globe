import type { CountryAtlas } from "./countries";
import { countriesAlongTrip } from "./countries";
import type { DetailTile, LonLat } from "./geo";
import { bordersAwayFromRivers, cruiseRiverOverlay, detailOutlineLines, midRiverLines } from "./lineLayers";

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

type TrimRequest = {
  id: number;
  kind: "trim";
  borders: LonLat[][];
  rivers: LonLat[][];
};

type LabelRequest = {
  id: number;
  kind: "labels";
  atlas: CountryAtlas;
  route: LonLat[];
  stops: LonLat[];
};

self.onmessage = (event: MessageEvent<DetailRequest | MidRiverRequest | TrimRequest | LabelRequest>) => {
  const message = event.data;
  if (message.kind === "detail") {
    const plain = detailOutlineLines(message.tile, message.route, false);
    const noRiver = detailOutlineLines(message.tile, message.route, true);
    const rivers = cruiseRiverOverlay(message.tile.rivers, message.tile.riverExtensions, message.route);
    self.postMessage({ id: message.id, kind: "detail", plain, noRiver, rivers });
    return;
  }
  if (message.kind === "trim") {
    const lines = bordersAwayFromRivers(message.borders, message.rivers);
    self.postMessage({ id: message.id, kind: "trim", lines });
    return;
  }
  if (message.kind === "labels") {
    const anchors = countriesAlongTrip(
      message.atlas,
      message.route,
      message.stops,
    );
    self.postMessage({ id: message.id, kind: "labels", anchors });
    return;
  }
  const lines = midRiverLines(message.rivers, message.route, null);
  self.postMessage({ id: message.id, kind: "mid-rivers", lines });
};
