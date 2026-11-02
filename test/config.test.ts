import { describe, expect, it } from "vitest";
import { loadConfig } from "../server/src/config";

describe("loadConfig", () => {
  it("loads defaults", () => {
    const config = loadConfig({});
    expect(config.port).toBe(4791);
    expect(config.host).toBe("127.0.0.1");
    expect(config.raspSshTarget).toBe("rasp");
    expect(config.adbTvTarget).toBe("192.168.1.104:5555");
    expect(config.publicBaseUrl).toBe("https://show.example.invalid");
    expect(config.youtubeDataApiKey).toBeNull();
  });

  it("loads YouTube Data API key", () => {
    const config = loadConfig({ YOUTUBE_DATA_API_KEY: "test-key" });
    expect(config.youtubeDataApiKey).toBe("test-key");
  });

  it.each(["127.0.0.1", "::1", "2001:db8::1"])("preserves IP host validation for %s after the Zod upgrade", (host) => {
    expect(loadConfig({ SHOW_MANAGER_HOST: host }).host).toBe(host);
  });

  it.each(["localhost", "127.0.0.999", "https://example.com"])("rejects a non-IP host %s", (host) => {
    expect(() => loadConfig({ SHOW_MANAGER_HOST: host })).toThrow(/Invalid config/);
  });

  it("rejects invalid port", () => {
    expect(() => loadConfig({ SHOW_MANAGER_PORT: "99999" })).toThrow(/Invalid config/);
  });

  it("rejects invalid public URL", () => {
    expect(() => loadConfig({ SHOW_MANAGER_PUBLIC_BASE_URL: "not-a-url" })).toThrow(/Invalid config/);
  });
});
