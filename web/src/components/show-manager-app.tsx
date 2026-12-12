import { useEffect, useRef, useState } from "react";
import type { DraftShow } from "../../../shared/show-schema";
import { MediaLibrary } from "@/components/media-library";
import { DisplayControls } from "@/components/display-controls";
import { PippalotAddForm } from "@/components/pippalot-add-form";
import { PhotoframeImageForm } from "@/components/photoframe-image-form";
import { PlaylistEditor } from "@/components/playlist-editor";
import { ShowSettingsForm } from "@/components/show-settings-form";
import { StatusCard } from "@/components/status-card";
import { UploadPanel } from "@/components/upload-panel";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { applyShow, clearYoutubeQueue, createShowStatusUpdates, fetchLibrary, fetchQrDisplay, fetchShow, saveShow, setQrDisplay, splitShowStatus, startPippalot, startYoutubeRadio, toggleTvPower, type ApplyShowResult, type ShowManagerSnapshot, uploadFile } from "@/lib/api";
import { createPlaylistItemId } from "@/lib/playlist-item-id";

type MobileSection = "controls" | "playlist" | "library";

type ShowManagerAppProps = {
  initialSnapshot: ShowManagerSnapshot;
};

export function ShowManagerApp({ initialSnapshot }: ShowManagerAppProps) {
  const [library, setLibrary] = useState(initialSnapshot.library);
  const [draft, setDraft] = useState<DraftShow>(initialSnapshot.show.draft);
  const [status, setStatus] = useState(() => splitShowStatus(initialSnapshot.status));
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyOutcome, setApplyOutcome] = useState<ApplyShowResult["outcome"] | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusReadFailed, setStatusReadFailed] = useState(false);
  const [statusUpdates] = useState(() => createShowStatusUpdates(status, setStatus, setStatusReadFailed));
  const [qrDisplay, updateQrDisplay] = useState(initialSnapshot.qrDisplay);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [radioBusy, setRadioBusy] = useState(false);
  const [pippalotBusy, setPippalotBusy] = useState(false);
  const [queueBusy, setQueueBusy] = useState(false);
  const [tvBusy, setTvBusy] = useState(false);
  const [partyMessage, setPartyMessage] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [mobileSection, setMobileSection] = useState<MobileSection>("playlist");
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  async function refreshAll() {
    const [nextLibrary, nextShow, nextQrDisplay] = await Promise.all([
      fetchLibrary(), fetchShow(), fetchQrDisplay(), statusUpdates.read(),
    ]);
    setLibrary(nextLibrary);
    setDraft(nextShow.draft);
    updateQrDisplay(nextQrDisplay);
  }

  function queueSave(nextDraft: DraftShow) {
    setDraft(nextDraft);
    setSaveState("saving");
    setSaveError(null);
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      void persistDraft(nextDraft);
    }, 250);
  }

  async function persistDraft(nextDraft: DraftShow) {
    try {
      const saved = await saveShow(nextDraft);
      await statusUpdates.read();
      setDraft(saved.draft);
      setSaveState("idle");
    } catch (error) {
      setSaveState("error");
      setSaveError(error instanceof Error ? error.message : "Save failed.");
    }
  }

  async function handleUpload(file: File) {
    await uploadFile(file);
    await refreshAll();
  }

  function handleAdd(mediaId: string) {
    queueSave({
      ...draft,
      playlist: [
        ...draft.playlist,
        { id: createPlaylistItemId(), sourceMediaId: mediaId },
      ],
    });
  }

  function handleMove(index: number, delta: number) {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= draft.playlist.length) {
      return;
    }
    const nextPlaylist = [...draft.playlist];
    const [moved] = nextPlaylist.splice(index, 1);
    if (!moved) {
      return;
    }
    nextPlaylist.splice(targetIndex, 0, moved);
    queueSave({ ...draft, playlist: nextPlaylist });
  }

  function handleRemove(index: number) {
    queueSave({
      ...draft,
      playlist: draft.playlist.filter((_, candidateIndex) => candidateIndex !== index),
    });
  }

  async function handleApply() {
    setApplyBusy(true);
    setApplyOutcome(null);
    try {
      const result = await applyShow();
      setApplyOutcome(result.outcome);
      statusUpdates.completeApply(result);
    } finally {
      setApplyBusy(false);
    }
  }

  async function handleCheckPiStatus() {
    setStatusBusy(true);
    try {
      await statusUpdates.read();
    } catch {
      // The shared status reader reports current read failures.
    } finally {
      setStatusBusy(false);
    }
  }

  async function handleToggleQrDisplay() {
    setQrBusy(true);
    setQrError(null);
    try {
      const nextQrDisplay = await setQrDisplay(!qrDisplay.active);
      updateQrDisplay(nextQrDisplay);
      await statusUpdates.read();
    } catch (error) {
      setQrError(error instanceof Error ? error.message : "QR update failed.");
    } finally {
      setQrBusy(false);
    }
  }

  async function handleRadio() {
    setRadioBusy(true);
    setPartyMessage(null);
    try {
      const result = await startYoutubeRadio();
      setPartyMessage(`Radio queued ${result.queued} videos.`);
    } catch (error) {
      setPartyMessage(error instanceof Error ? error.message : "Radio failed.");
    } finally {
      setRadioBusy(false);
    }
  }

  async function handlePippalot() {
    setPippalotBusy(true);
    setPartyMessage(null);
    try {
      const result = await startPippalot();
      setPartyMessage(`Pippalot queued ${result.queued} videos.`);
    } catch (error) {
      setPartyMessage(error instanceof Error ? error.message : "Pippalot failed.");
    } finally {
      setPippalotBusy(false);
    }
  }

  async function handleClearQueue() {
    setQueueBusy(true);
    setPartyMessage(null);
    try {
      await clearYoutubeQueue();
      setPartyMessage("Party list cleared.");
    } catch (error) {
      setPartyMessage(error instanceof Error ? error.message : "Clear failed.");
    } finally {
      setQueueBusy(false);
    }
  }

  async function handleTvPower() {
    setTvBusy(true);
    setPartyMessage(null);
    try {
      await toggleTvPower();
      setPartyMessage("TV power toggled.");
    } catch (error) {
      setPartyMessage(error instanceof Error ? error.message : "TV power command failed.");
    } finally {
      setTvBusy(false);
    }
  }

  function updateMobileSection(value: string) {
    if (value) {
      setMobileSection(value as MobileSection);
    }
  }

  const stats = [
    { label: "Playlist items", value: draft.playlist.length },
    { label: "Library items", value: library.items.length },
    { label: "Image duration", value: `${draft.settings.imageDurationSeconds}s` },
    { label: "Video loops", value: `${draft.settings.videoLoopCount}×` },
  ];

  return (
    <main className="mx-auto flex min-h-screen max-w-7xl flex-col gap-4 px-3 py-4 sm:gap-6 sm:px-4 sm:py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-3xl font-semibold tracking-tight">Show Manager</h1>
          <p className="text-sm text-muted-foreground">Raspberry Pi display playlist.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => void handleRadio()} disabled={radioBusy}>
            Radio
          </Button>
          <Button type="button" variant="secondary" onClick={() => void handlePippalot()} disabled={pippalotBusy}>
            Pippalot
          </Button>
          <Button asChild variant="outline">
            <a href="/pippalot">Edit Pippalot</a>
          </Button>
          <Button type="button" variant="outline" onClick={() => void handleClearQueue()} disabled={queueBusy}>
            Clear party list
          </Button>
          <Button type="button" variant="outline" onClick={() => void handleTvPower()} disabled={tvBusy}>
            TV on/off
          </Button>
          <Button asChild variant="outline">
            <a href="/playlist-manager">Playlist Manager</a>
          </Button>
        </div>
      </div>

      <DisplayControls />
      <PippalotAddForm />
      <PhotoframeImageForm />

      {partyMessage ? <Card><CardContent className="p-3 text-sm text-muted-foreground">{partyMessage}</CardContent></Card> : null}

      <StatusCard
        status={status} statusBusy={statusBusy} statusReadFailed={statusReadFailed} onCheckPiStatus={handleCheckPiStatus}
        applyBusy={applyBusy} applyOutcome={applyOutcome} onApply={handleApply}
        saveState={saveState} saveError={saveError}
        qrDisplay={qrDisplay} qrBusy={qrBusy} qrError={qrError} onToggleQrDisplay={handleToggleQrDisplay}
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label}>
            <CardContent className="flex flex-col gap-1 p-3">
              <div className="text-xs text-muted-foreground">{stat.label}</div>
              <div className="text-2xl font-semibold">{stat.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="sticky top-0 z-10 -mx-3 border-y bg-background/95 px-3 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 lg:hidden">
        <ToggleGroup className="grid w-full grid-cols-3" type="single" value={mobileSection} onValueChange={updateMobileSection} variant="outline">
          <ToggleGroupItem value="controls">Controls</ToggleGroupItem>
          <ToggleGroupItem value="playlist">Playlist</ToggleGroupItem>
          <ToggleGroupItem value="library">Library</ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div className="hidden gap-6 xl:grid xl:grid-cols-[20rem_1fr]">
        <div className="flex flex-col gap-6">
          <UploadPanel onUpload={handleUpload} />
          <ShowSettingsForm settings={draft.settings} onChange={(settings) => queueSave({ ...draft, settings })} />
        </div>
        <div className="flex flex-col gap-6">
          <PlaylistEditor draft={draft} library={library} onMove={handleMove} onRemove={handleRemove} />
          <MediaLibrary library={library} onAdd={handleAdd} />
        </div>
      </div>

      <div className="flex flex-col gap-4 xl:hidden">
        {mobileSection === "controls" ? (
          <div className="flex flex-col gap-4">
            <UploadPanel onUpload={handleUpload} />
            <ShowSettingsForm settings={draft.settings} onChange={(settings) => queueSave({ ...draft, settings })} />
          </div>
        ) : null}
        {mobileSection === "playlist" ? <PlaylistEditor draft={draft} library={library} onMove={handleMove} onRemove={handleRemove} /> : null}
        {mobileSection === "library" ? <MediaLibrary library={library} onAdd={handleAdd} /> : null}
      </div>
    </main>
  );
}
