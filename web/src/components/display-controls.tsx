import { useEffect, useRef, useState } from "react";
import type { DisplayAction, DisplaysStatus } from "../../../shared/show-schema";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { controlDisplays, fetchDisplaysStatus } from "@/lib/api";

export function DisplayControls() {
  const [status, setStatus] = useState<DisplaysStatus | null>(null);
  const [busy, setBusy] = useState<DisplayAction | "status" | null>("status");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    void fetchDisplaysStatus(abort.signal).then((next) => {
      if (!abort.signal.aborted) setStatus(next);
    }).catch((failure: unknown) => {
      if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : "Display status unavailable.");
    }).finally(() => { if (!abort.signal.aborted) setBusy(null); });
    return () => abort.abort();
  }, []);

  async function handle(action: DisplayAction | "status") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setError(null);
    setStatus(null);
    try {
      setStatus(await (action === "status" ? fetchDisplaysStatus() : controlDisplays(action)));
    } catch (failure) {
      setError(`${failure instanceof Error ? failure.message : "Display request failed."} Outcomes unknown; no automatic retry.`);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  const issues = status ? [status.error, status.pi.error, status.frame.error].filter((message): message is string => Boolean(message)) : [];
  const mismatch = status && (status.pi.observed !== status.pi.desired || status.frame.observed !== status.frame.desired
    || status.pi.observed === "unknown" || status.frame.observed === "unknown");

  return <Card>
    <CardHeader>
      <CardTitle>Displays</CardTitle>
      <CardDescription>Pi playback keeps running. Resume restores the Pi backlight; the frame follows 07:00–23:00 Europe/Helsinki.</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-3" aria-live="polite" aria-busy={busy !== null}>
      {busy ? <p>{busy === "status" ? "Reading display status…" : busy === "off" ? "Turning displays off…" : "Resuming displays…"}</p> : null}
      {error ? <Alert variant="destructive"><AlertTitle>Display request failed</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {status ? <>
        <p>Intent: {status.desired}. Frame schedule: {status.frameSchedule}.</p>
        <p>Pi backlight — desired: {status.pi.desired}; observed: {status.pi.observed}
          {status.pi.brightness !== null ? ` (brightness ${status.pi.brightness}, actual ${status.pi.actualBrightness ?? "unknown"})` : ""}.</p>
        <p>P200 frame — desired: {status.frame.desired}; observed: {status.frame.observed}.</p>
        <p>Checked: {new Date(status.checkedAt).toLocaleString()}. Status is a one-time observation.</p>
        {issues.length || mismatch || status.frameSchedule === "held" ? <Alert variant={issues.length || mismatch ? "destructive" : "default"}>
          <AlertTitle>{issues.length || mismatch ? "Partial or unverified display state" : "Manual display hold"}</AlertTitle>
          <AlertDescription>
            {[...new Set(issues)].map((message) => <p key={message}>{message}</p>)}
            {status.frameSchedule === "held" ? <p>The timer will not wake the frame. Use Resume displays explicitly to release the hold.</p> : null}
            {mismatch ? <p>Not all desired states are verified. No automatic retry.</p> : null}
          </AlertDescription>
        </Alert> : null}
      </> : null}
    </CardContent>
    <CardFooter className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void handle("off")}>Displays off</Button>
      <Button type="button" disabled={busy !== null} onClick={() => void handle("resume")}>Resume displays</Button>
      <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => void handle("status")}>Check status</Button>
    </CardFooter>
  </Card>;
}
