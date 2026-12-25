import { repo } from "./repo";
// The current build on GitHub Releases. Bump both when a new build is published.
export const tag = "v0.2.0";
export const version = "0.2.0";
export const releasePage = repo + "/releases/tag/" + tag;
export const asset = (name: string) =>
  repo + "/releases/download/" + tag + "/veeria-" + version + "-" + name;
