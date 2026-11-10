import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LibraryState, MediaAsset } from "../shared/show-schema";
import { MediaLibrary } from "../web/src/components/media-library";

function media(id: string, width: number, height: number): MediaAsset {
  return {
    id, kind: "image", originalFilename: `${id}.png`, extension: ".png", mimeType: "image/png",
    uploadedAt: "2026-01-01T00:00:00.000Z", sourcePath: `/synthetic/${id}.png`,
    thumbnailPath: `/synthetic/${id}-thumb.jpg`, thumbnailUrl: `/media/${id}/thumb.jpg`,
    durationSeconds: null, width, height,
  };
}

function render(library: LibraryState) {
  return renderToStaticMarkup(createElement(MediaLibrary, { library, onAdd: vi.fn() }));
}

describe("Media library previews", () => {
  it("uses uncropped thumbnails and preserves names, dimensions and add controls", () => {
    const items = [media("portrait", 941, 1672), media("landscape", 1920, 1080)];
    const html = render({ items });
    for (const item of items) {
      expect(html).toContain(`src="${item.thumbnailUrl}"`);
      expect(html).toContain(`alt="${item.originalFilename}"`);
      expect(html).toContain(`title="${item.originalFilename}"`);
      expect(html).toContain(`${item.width}×${item.height}`);
    }
    expect(html.match(/object-contain/g)).toHaveLength(2);
    expect(html).not.toContain("object-cover");
    expect(html.match(/>Add to playlist<\/button>/g)).toHaveLength(2);
  });

  it("keeps the empty library message", () => {
    expect(render({ items: [] })).toContain("No media yet");
  });
});
