export interface BuildUpdaterManifestInput {
  version: string;
  tagName?: string;
  installerFileName: string;
  signatureText: string;
  notes?: string;
  repo?: string;
  pubDate?: string;
}

export interface UpdaterManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: {
    'windows-x86_64': {
      signature: string;
      url: string;
    };
  };
}

export function buildUpdaterManifest(input: BuildUpdaterManifestInput): UpdaterManifest;
