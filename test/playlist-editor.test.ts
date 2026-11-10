import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LibraryState } from "../shared/show-schema";
import { PlaylistEditor } from "../web/src/components/playlist-editor";
import { makeDraft } from "./test-helpers";

const filename = `${"Very_long_unbroken_filename_".repeat(12)}.png`;
const library: LibraryState = { items: [{
  id: "image-1", kind: "image", originalFilename: filename, extension: ".png", mimeType: "image/png",
  uploadedAt: "2026-01-01T00:00:00.000Z", sourcePath: "/synthetic/image.png",
  thumbnailPath: "/synthetic/thumb.png", thumbnailUrl: "/media/image-1/thumb.png",
  durationSeconds: null, width: 800, height: 600,
}] };

function render(items: LibraryState) {
  return renderToStaticMarkup(createElement(PlaylistEditor, {
    draft: makeDraft({ playlist: [{ id: "entry-1", sourceMediaId: "image-1" }] }),
    library: items, onMove: vi.fn(), onRemove: vi.fn(),
  }));
}

describe("Display playlist filenames", () => {
  it("keeps the full filename available on hover in desktop and mobile views", () => {
    const html = render(library);
    expect(html.split(`title="${filename}"`)).toHaveLength(3);
    expect(html).toContain(`>${filename}</div>`);
    expect(html.match(/>Remove<\/button>/g)).toHaveLength(2);
  });

  it("retains the source ID when a library entry is missing", () => {
    const html = render({ items: [] });
    expect(html.match(/title="image-1"/g)).toHaveLength(2);
    expect(html).toContain("missing");
  });
});
