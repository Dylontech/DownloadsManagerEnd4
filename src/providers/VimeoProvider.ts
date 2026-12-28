// ============================================================================
// VimeoProvider
// ============================================================================

import { BaseProvider } from "./BaseProvider.js";
import type { ProviderInfo, MediaInfo, InfoOptions } from "../types/index.js";
import { ProviderCapability, VideoFormat, AudioFormat } from "../types/index.js";
import type { YtDlpAdapter } from "../adapters/YtDlpAdapter.js";

export class VimeoProvider extends BaseProvider {
  readonly info: ProviderInfo = {
    name: "vimeo",
    displayName: "Vimeo",
    icon: "videocam",
    color: "#1AB7EA",
    capabilities: [
      ProviderCapability.Video,
      ProviderCapability.Audio,
      ProviderCapability.Thumbnail,
      ProviderCapability.Metadata,
    ],
    supportedVideoFormats: [VideoFormat.MP4, VideoFormat.WEBM, VideoFormat.MKV],
    supportedAudioFormats: [AudioFormat.MP3, AudioFormat.AAC, AudioFormat.FLAC, AudioFormat.OGG],
    domains: ["vimeo.com"],
  };

  constructor(private ytDlpAdapter: YtDlpAdapter) {
    super();
  }

  async getInfo(url: string, options?: InfoOptions): Promise<MediaInfo> {
    return this.ytDlpAdapter.extractInfo(url, options);
  }
}
