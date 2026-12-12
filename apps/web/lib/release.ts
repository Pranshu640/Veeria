import { repo } from "./repo";
// The pre-launch build on GitHub Releases. Bump both when a new build is published.
export const tag = "v0.1.0-prelaunch";
export const version = "0.1.0";
export const releasePage = repo + "/releases/tag/" + tag;
export const asset = (name: string) =>
  repo + "/releases/download/" + tag + "/veeria-" + version + "-" + name;
