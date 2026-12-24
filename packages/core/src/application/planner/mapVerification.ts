import type { VerificationKey } from "../../ports/plannerPort.js";

export interface RepoScripts {
  install?: string;
  build?: string;
  test?: string;
}

export function mapVerification(key: VerificationKey, scripts: RepoScripts = {}): string {
  switch (key) {
    case "install":
      return scripts.install ?? "none";
    case "build":
      return scripts.build ?? "none";
    case "test":
      return scripts.test ?? "none";
    case "none":
      return "none";
    default: {
      const _exhaustive: never = key;
      return _exhaustive;
    }
  }
}

export function detectRepoScripts(packageJson: unknown): RepoScripts {
  if (!packageJson || typeof packageJson !== "object") {
    return {};
  }
  const scripts = (packageJson as { scripts?: Record<string, string> }).scripts ?? {};
  const out: RepoScripts = {
    install: "npm install",
  };
  if (scripts.build) {
    out.build = "npm run build";
  }
  if (scripts.test) {
    out.test = "npm test";
  }
  return out;
}
