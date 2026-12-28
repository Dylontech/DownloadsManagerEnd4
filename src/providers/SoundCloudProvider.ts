// ============================================================================
// SoundCloudProvider
// ============================================================================

import { BaseProvider } from "./BaseProvider.js";
import type { ProviderInfo, MediaInfo, InfoOptions } from "../types/index.js";
import { ProviderCapability, AudioFormat } from "../types/index.js";
import type { YtDlpAdapter } from "../adapters/YtDlpAdapter.js";

export class SoundCloudProvider extends BaseProvider {
  readonly info: ProviderInfo = {
    name: "soundcloud",
    displayName: "SoundCloud",
    icon: "audiotrack",
    color: "#FF7700",
    capabilities: [
      ProviderCapability.Audio,
      ProviderCapability.Playlist,
      ProviderCapability.Thumbnail,
      ProviderCapability.Metadata,
    ],
    supportedVideoFormats: [],
    supportedAudioFormats: [
      AudioFormat.MP3,
      AudioFormat.FLAC,
      AudioFormat.AAC,
      AudioFormat.OPUS,
      AudioFormat.OGG,
      AudioFormat.WAV,
    ],
    domains: ["soundcloud.com"],
  };

  constructor(private ytDlpAdapter: YtDlpAdapter) {
    super();
  }

  async getInfo(url: string, options?: InfoOptions): Promise<MediaInfo> {
    return this.ytDlpAdapter.extractInfo(url, options);
  }
}
