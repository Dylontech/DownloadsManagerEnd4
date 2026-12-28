// ============================================================================
// TwitchProvider
// ============================================================================

import { BaseProvider } from "./BaseProvider.js";
import type { ProviderInfo, MediaInfo, InfoOptions } from "../types/index.js";
import { ProviderCapability, VideoFormat, AudioFormat } from "../types/index.js";
import type { YtDlpAdapter } from "../adapters/YtDlpAdapter.js";

export class TwitchProvider extends BaseProvider {
  readonly info: ProviderInfo = {
    name: "twitch",
    displayName: "Twitch",
    icon: "live_tv",
    color: "#9146FF",
    capabilities: [
      ProviderCapability.Video,
      ProviderCapability.Audio,
      ProviderCapability.Thumbnail,
      ProviderCapability.Metadata,
    ],
    supportedVideoFormats: [VideoFormat.MP4, VideoFormat.MKV],
    supportedAudioFormats: [AudioFormat.MP3, AudioFormat.AAC, AudioFormat.OPUS],
    domains: ["twitch.tv"],
  };

  constructor(private ytDlpAdapter: YtDlpAdapter) {
    super();
  }

  async getInfo(url: string, options?: InfoOptions): Promise<MediaInfo> {
    return this.ytDlpAdapter.extractInfo(url, options);
  }
}
