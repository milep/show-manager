import { useEffect, useRef, useState } from "react";
import type { PippalotItemsResponse } from "../../../shared/show-schema";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { fetchPippalotItems, removePippalotVideo } from "@/lib/api";

type SavedVideo = PippalotItemsResponse["items"][number];
type ListState =
  | { kind: "loading" }
  | { kind: "ready"; items: SavedVideo[] }
  | { kind: "error"; title: string; detail: string };

export function PippalotEditor() {
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<SavedVideo | null>(null);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const deadline = window.setTimeout(() => controller.abort(new Error("Loading saved videos timed out.")), 10_000);
    void fetchPippalotItems(controller.signal).then(({ items }) => {
      if (active) setList({ kind: "ready", items });
    }).catch((error: unknown) => {
      if (active) {
        setList({ kind: "error", title: "Could not load saved videos.", detail: error instanceof Error ? error.message : "Request failed." });
      }
    }).finally(() => window.clearTimeout(deadline));
    return () => {
      active = false;
      window.clearTimeout(deadline);
      controller.abort();
    };
  }, [reload]);

  async function confirmRemoval() {
    if (!selected || list.kind !== "ready" || pending.current) return;
    pending.current = true;
    setRemoving(true);
    setNotice("");
    try {
      await removePippalotVideo(selected.videoId);
      setList({ kind: "ready", items: list.items.filter((item) => item.videoId !== selected.videoId) });
      setNotice(`Removed ${selected.title} from Pippalot.`);
    } catch (error) {
      setList({
        kind: "error",
        title: "Could not confirm removal.",
        detail: `${error instanceof Error ? error.message : "Request failed."} Reload the list to check whether the video is still saved.`,
      });
    } finally {
      setSelected(null);
      setRemoving(false);
      pending.current = false;
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 px-3 py-4 sm:px-4 sm:py-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold" ref={heading} tabIndex={-1}>Edit Pippalot</h1>
        <Button asChild variant="outline"><a href="/">Back to Show Manager</a></Button>
      </header>
      <Card>
        <CardHeader>
          <CardTitle>Saved videos</CardTitle>
          <CardDescription>Changes apply to future Pippalot loads. The active queue stays the same.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="text-sm text-muted-foreground" role="status">{notice}</div>
          {list.kind === "loading" ? <p role="status" className="text-sm text-muted-foreground">Loading saved videos…</p> : null}
          {list.kind === "error" ? (
            <div className="flex flex-col items-start gap-3">
              <Alert variant="destructive">
                <AlertTitle>{list.title}</AlertTitle>
                <AlertDescription>{list.detail}</AlertDescription>
              </Alert>
              <Button variant="outline" onClick={() => {
                setList({ kind: "loading" });
                setReload((count) => count + 1);
              }}>Reload saved videos</Button>
            </div>
          ) : null}
          {list.kind === "ready" && (list.items.length ? (
            <ul className="divide-y">
              {list.items.map((item) => (
                <li key={item.videoId} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0 wrap-anywhere">
                    <div className="font-medium">{item.title}</div>
                    <div className="text-sm text-muted-foreground">{item.videoId}</div>
                  </div>
                  <Button variant="outline" size="sm" disabled={removing} aria-label={`Remove ${item.title} (${item.videoId})`} onClick={(event) => {
                    trigger.current = event.currentTarget;
                    setSelected(item);
                  }}>Remove</Button>
                </li>
              ))}
            </ul>
          ) : <Empty><EmptyHeader><EmptyTitle>No saved videos</EmptyTitle></EmptyHeader></Empty>)}
        </CardContent>
      </Card>
      <Dialog open={selected !== null} onOpenChange={(open) => {
        if (!open && !pending.current) setSelected(null);
      }}>
        <DialogContent
          showCloseButton={false}
          onEscapeKeyDown={(event) => { if (pending.current) event.preventDefault(); }}
          onPointerDownOutside={(event) => { if (pending.current) event.preventDefault(); }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (trigger.current?.isConnected) trigger.current.focus();
            else heading.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Remove from Pippalot permanently?</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {selected?.title} ({selected?.videoId}) will not return through Add or a source import. The active queue stays the same.
            </DialogDescription>
          </DialogHeader>
          {removing ? <p role="status" className="text-sm text-muted-foreground">Removing video…</p> : null}
          <DialogFooter>
            <Button variant="outline" disabled={removing} onClick={() => setSelected(null)}>Cancel</Button>
            <Button variant="destructive" disabled={removing} onClick={() => void confirmRemoval()}>
              Remove permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
