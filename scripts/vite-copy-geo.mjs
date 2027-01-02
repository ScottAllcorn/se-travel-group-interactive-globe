import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

function writeGeoVersions() {
  const result = spawnSync(process.execPath, ["scripts/write-geo-versions.mjs"], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("Could not write geometry version hashes.");
}

export function viteStaticCopy() {
  return {
    name: "copy-geojson",
    buildStart() {
      writeGeoVersions();
    },
    async closeBundle() {
      const destDir = path.resolve("dist/geo");
      await mkdir(destDir, { recursive: true });
      await copyFile(
        path.resolve("data/countries-110m.geojson"),
        path.join(destDir, "countries-110m.geojson"),
      );
      await copyFile(
        path.resolve("data/rivers-110m.json"),
        path.join(destDir, "rivers-110m.json"),
      );
      await copyFile(
        path.resolve("data/countries-50m.geojson"),
        path.join(destDir, "countries-50m.geojson"),
      );
      await copyFile(
        path.resolve("data/rivers-50m.json"),
        path.join(destDir, "rivers-50m.json"),
      );
      await copyFile(
        path.resolve("data/central-europe-10m.json"),
        path.join(destDir, "central-europe-10m.json"),
      );
      await copyFile(
        path.resolve("data/countries-10m.json"),
        path.join(destDir, "countries-10m.json"),
      );
      await copyFile(
        path.resolve("data/detail-tiles.json"),
        path.join(destDir, "detail-tiles.json"),
      );
      await copyFile(
        path.resolve("data/country-label-overrides.json"),
        path.join(destDir, "country-label-overrides.json"),
      );
      await copyFile(
        path.resolve("data/outlines-110m-noriver.json"),
        path.join(destDir, "outlines-110m-noriver.json"),
      );
      await copyFile(
        path.resolve("data/outlines-50m-noriver.json"),
        path.join(destDir, "outlines-50m-noriver.json"),
      );
      await copyFile(
        path.resolve("data/country-poles.json"),
        path.join(destDir, "country-poles.json"),
      );
    },
  };
}
