import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

export function artifactPath(filename) {
  const preferred = process.env.GLOBE_ARTIFACT_DIR;
  const dir = preferred || (existsSync("/opt/cursor/artifacts") ? "/opt/cursor/artifacts" : path.resolve("artifacts"));
  mkdirSync(dir, { recursive: true });
  return path.join(dir, filename);
}
