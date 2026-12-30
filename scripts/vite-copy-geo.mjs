import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

export function viteStaticCopy() {
  return {
    name: "copy-geojson",
    async closeBundle() {
      const destDir = path.resolve("dist/geo");
      await mkdir(destDir, { recursive: true });
      await copyFile(
        path.resolve("data/countries-50m.geojson"),
        path.join(destDir, "countries-50m.geojson"),
      );
      await copyFile(
        path.resolve("data/danube-region-10m.json"),
        path.join(destDir, "danube-region-10m.json"),
      );
      await copyFile(
        path.resolve("data/countries-10m.json"),
        path.join(destDir, "countries-10m.json"),
      );
    },
  };
}
