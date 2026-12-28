// ============================================================================
// TikTokProvider
// ============================================================================

import { BaseProvider } from "./BaseProvider.js";
import type { ProviderInfo, MediaInfo, InfoOptions } from "../types/index.js";
import { ProviderCapability, VideoFormat, AudioFormat } from "../types/index.js";
import type { YtDlpAdapter } from "../adapters/YtDlpAdapter.js";

export class TikTokProvider extends BaseProvider {
  readonly info: ProviderInfo = {
    name: "tiktok",
    displayName: "TikTok",
    icon: "music_video",
    color: "#000000",
    capabilities: [
      ProviderCapability.Video,
      ProviderCapability.Audio,
      ProviderCapability.Thumbnail,
      ProviderCapability.Metadata,
    ],
    supportedVideoFormats: [VideoFormat.MP4, VideoFormat.WEBM],
    supportedAudioFormats: [AudioFormat.MP3, AudioFormat.AAC, AudioFormat.OPUS],
    domains: ["tiktok.com"],
  };

  constructor(private ytDlpAdapter: YtDlpAdapter) {
    super();
  }

  async getInfo(url: string, options?: InfoOptions): Promise<MediaInfo> {
    return this.ytDlpAdapter.extractInfo(url, options);
  }
}
