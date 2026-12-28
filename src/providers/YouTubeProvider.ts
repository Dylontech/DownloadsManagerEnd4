// ============================================================================
// YouTubeProvider
// ============================================================================

import { BaseProvider } from "./BaseProvider.js";
import type { ProviderInfo, MediaInfo, InfoOptions } from "../types/index.js";
import { ProviderCapability, VideoFormat, AudioFormat } from "../types/index.js";
import type { YtDlpAdapter } from "../adapters/YtDlpAdapter.js";

export class YouTubeProvider extends BaseProvider {
  readonly info: ProviderInfo = {
    name: "youtube",
    displayName: "YouTube",
    icon: "play_circle",
    color: "#FF0000",
    capabilities: [
      ProviderCapability.Video,
      ProviderCapability.Audio,
      ProviderCapability.Playlist,
      ProviderCapability.Channel,
      ProviderCapability.Subtitles,
      ProviderCapability.Thumbnail,
      ProviderCapability.Metadata,
    ],
    supportedVideoFormats: [VideoFormat.MP4, VideoFormat.WEBM, VideoFormat.MKV],
    supportedAudioFormats: [AudioFormat.MP3, AudioFormat.AAC, AudioFormat.OPUS, AudioFormat.FLAC, AudioFormat.WAV, AudioFormat.OGG],
    domains: ["youtube.com", "youtu.be"],
  };

  constructor(private ytDlpAdapter: YtDlpAdapter) {
    super();
  }

  async getInfo(url: string, options?: InfoOptions): Promise<MediaInfo> {
    return this.ytDlpAdapter.extractInfo(url, options);
  }
}
