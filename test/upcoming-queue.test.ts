import { createElement, type ComponentProps, type MouseEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { YoutubeQueueItem, YoutubeQueueState } from "../shared/show-schema";
import { queueTitle, UpcomingQueue } from "../web/src/components/upcoming-queue";
import type { Button } from "../web/src/components/ui/button";

const { buttons } = vi.hoisted(() => ({ buttons: [] as ComponentProps<typeof Button>[] }));
vi.mock("@/components/ui/button", async (importOriginal) => {
  const original = await importOriginal<typeof import("../web/src/components/ui/button")>();
  return {
    ...original,
    Button: (props: ComponentProps<typeof Button>) => {
      buttons.push(props);
      return createElement(original.Button, props);
    },
  };
});

function item(id: string): YoutubeQueueItem {
  return {
    id, mediaItemId: "shared-source", videoId: "GF3wagWwHjM", url: "https://www.youtube.com/watch?v=GF3wagWwHjM",
    title: "Same title", displayTitle: null, artist: "Artist", album: "Album", channel: null, subtitle: "Artist",
    addedAt: "2026-01-01T00:00:00.000Z", startedAt: null, completedAt: null,
  };
}

function render(items: YoutubeQueueItem[], currentItemId: string | null = null, busy = false) {
  const onRemove = vi.fn();
  const onMove = vi.fn();
  const queue: YoutubeQueueState = { items, currentItemId, updatedAt: "2026-01-01T00:00:00.000Z" };
  const html = renderToStaticMarkup(createElement(UpcomingQueue, { queue, busy, onRemove, onMove }));
  return { html, onRemove, onMove };
}

beforeEach(() => { buttons.length = 0; });

describe("Upcoming queue controls", () => {
  it("shows display titles once, then source titles and video IDs without channel prefixes", () => {
    const cleaned = { ...item("clean"), title: "Label - Artist - Song (OFFICIAL VIDEO)", channel: "Label", artist: null, displayTitle: "Artist - Song" };
    expect(queueTitle(cleaned)).toBe("Artist - Song");
    expect(render([cleaned]).html).not.toContain("Label");
    expect(queueTitle({ ...cleaned, displayTitle: null })).toBe(cleaned.title);
    expect(queueTitle({ ...cleaned, displayTitle: null, title: null })).toBe(cleaned.videoId);
  });
  it("uses real structured artist fallback without duplication or record-label/channel prefixes", () => {
    expect(queueTitle({ ...item("song"), title: "Song", channel: "Nuclear Blast Records" })).toBe("Artist - Song");
    expect(queueTitle({ ...item("song"), title: "Artist - Song" })).toBe("Artist - Song");
    expect(queueTitle({ ...item("video"), artist: null, title: "The Chosen Legacy", channel: "Nuclear Blast Records" })).toBe("The Chosen Legacy");
  });
  it("renders accessible entry-specific actions, disables boundaries, and excludes Now Playing", () => {
    const { html, onMove, onRemove } = render([item("playing"), item("first"), item("middle"), item("last")], "playing");
    expect(buttons).toHaveLength(9);
    expect(buttons.map((button) => button.disabled)).toEqual([true, false, false, false, false, false, false, true, false]);
    expect(buttons.every((button) => button.type === "button")).toBe(true);
    const labels = buttons.map((button) => button["aria-label"] ?? "");
    expect(new Set(labels).size).toBe(9);
    labels.forEach((label, index) => {
      expect(label).toContain("Artist - Same title");
      expect(label).toContain(String(Math.floor(index / 3) + 1));
      expect(label).toMatch([/up/i, /down/i, /remove/i][index % 3]!);
    });
    expect(html).toContain("Album");
    expect(html).toContain('title="Artist - Same title"');
    const event = {} as MouseEvent<HTMLButtonElement>;
    buttons[3]?.onClick?.(event);
    buttons[4]?.onClick?.(event);
    buttons[5]?.onClick?.(event);
    expect(onMove.mock.calls).toEqual([["middle", "up"], ["middle", "down"]]);
    expect(onRemove.mock.calls).toEqual([["middle"]]);
  });

  it("preserves long titles and optional album metadata", () => {
    const longTitle = "UnbrokenTitle".repeat(30);
    const { html } = render([{ ...item("long"), title: longTitle }, { ...item("short"), title: "Short", album: null }]);
    expect(html).toContain(`title="Artist - ${longTitle}"`);
    expect(html.match(/title="Album"/g)).toHaveLength(1);
  });

  it("disables both moves for a single upcoming entry but allows removal", () => {
    const { html } = render([item("only")]);
    expect(buttons.map((button) => button.disabled)).toEqual([true, true, false]);
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });

  it("disables all edits while a mutation is pending", () => {
    render([item("one"), item("two")], null, true);
    expect(buttons).toHaveLength(6);
    expect(buttons.every((button) => button.disabled)).toBe(true);
  });

  it("renders no actions for an empty queue or only Now Playing", () => {
    render([]);
    render([item("playing")], "playing");
    expect(buttons).toHaveLength(0);
  });
});
