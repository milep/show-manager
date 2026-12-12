import type { QrDisplayStatus } from "../../../shared/show-schema";
import type { ApplyShowResult, ShowStatus } from "@/lib/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface StatusCardProps {
  status: ShowStatus;
  statusBusy: boolean;
  statusReadFailed: boolean;
  onCheckPiStatus: () => void;
  applyBusy: boolean;
  applyOutcome: ApplyShowResult["outcome"] | null;
  saveState: "idle" | "saving" | "error";
  saveError: string | null;
  qrDisplay: QrDisplayStatus | null;
  qrBusy: boolean;
  qrError: string | null;
  onApply: () => void;
  onToggleQrDisplay: () => void;
}

function describeApply(outcome: ApplyShowResult["outcome"]): string {
  switch (outcome.kind) {
    case "applied":
      return `The Pi was running release ${outcome.releaseId} when verified. The apply record is saved.`;
    case "failed-before-activation":
      return `Apply failed during ${outcome.step}. The activation step did not run.`;
    case "unverified":
      return `Could not verify that release ${outcome.releaseId} started. Check Pi status before you try again. A check shows only the current state.`;
    case "response-unverified":
      return "No valid apply result reached the browser. The Pi may have changed. Check Pi status before you try again.";
    case "local-record-failed":
      return `The Pi was running release ${outcome.releaseId} when verified. Could not ${outcome.step === "record" ? "save the local apply record" : "write the apply history"}. Do not apply again just to fix this.`;
    case "busy":
      return "Another apply was in progress. Check Pi status before you try again.";
  }
}

export function StatusCard({
  status, statusBusy, statusReadFailed, onCheckPiStatus, applyBusy, applyOutcome, onApply,
  saveState, saveError, qrDisplay, qrBusy, qrError, onToggleQrDisplay,
}: StatusCardProps) {
  const { local, remote } = status;
  const remoteState = remote?.state ?? "unknown";
  const applying = applyBusy || local?.applyInProgress;

  return (
    <Card>
      <CardHeader className="grid-cols-1 sm:grid-cols-[1fr_auto]">
        <div className="flex flex-col gap-1">
          <CardTitle>Show Manager</CardTitle>
          <CardDescription>Single draft. Trusted tailnet. Public QR sessions.</CardDescription>
        </div>
        <CardAction className="col-auto row-auto w-full justify-self-auto sm:w-auto sm:justify-self-end">
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <Button className="w-full sm:w-auto" variant={qrDisplay?.active ? "secondary" : "outline"} onClick={onToggleQrDisplay} disabled={qrBusy}>
              {qrBusy ? "Updating QR" : qrDisplay?.active ? "Hide login QR" : "Show login QR"}
            </Button>
            <Button className="w-full sm:w-auto" variant="outline" onClick={onCheckPiStatus} disabled={applyBusy || statusBusy}>
              {statusBusy ? "Checking Pi" : "Check Pi status"}
            </Button>
            <Button className="w-full sm:w-auto" onClick={onApply} disabled={!local || applying || statusBusy}>
              {applying ? "Applying" : "Apply to raspberrypi"}
            </Button>
          </div>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2">
          <Badge variant={saveState === "error" ? "destructive" : saveState === "saving" ? "secondary" : "default"}>
            {saveState === "saving" ? "Saving" : saveState === "error" ? "Save failed" : "Saved"}
          </Badge>
          <Badge variant={local?.isDirty ? "secondary" : "outline"}>
            {local ? `${statusReadFailed ? "Last known: " : ""}${local.isDirty ? "Unapplied" : "Applied"}` : "Local status unavailable"}
          </Badge>
          <Badge variant={remoteState === "running" ? "default" : remoteState === "error" ? "destructive" : "outline"}>
            {remote && statusReadFailed ? "Last observed: " : ""}Remote {remoteState}
          </Badge>
          {applying ? <Badge variant="secondary">Apply running</Badge> : null}
          {qrDisplay?.active ? <Badge variant="secondary">QR login shown</Badge> : null}
        </div>
        <div className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
          <div>Draft hash: {local?.draftHash ?? "-"}</div>
          <div>Last applied hash: {local?.lastApplied?.draftHash ?? "-"}</div>
          <div>Last verified apply: {local?.lastApplied?.appliedAt ?? "-"}</div>
          <div>Pi active link: {remote?.activeReleaseId ?? "-"}</div>
          <div>Verified running release: {remote?.verifiedReleaseId ?? "-"}</div>
          <div>Pi checked: {remote?.sampledAt ?? remote?.checkedAt ?? "-"}</div>
          <div>Pi PID: {remote?.pid ?? "-"}</div>
        </div>
        {applyOutcome ? (
          <Alert variant={applyOutcome.kind === "applied" ? "default" : "destructive"}>
            <AlertTitle>Apply result</AlertTitle>
            <AlertDescription>{describeApply(applyOutcome)}</AlertDescription>
          </Alert>
        ) : null}
        {statusReadFailed ? (
          <Alert variant="destructive">
            <AlertTitle>Status check failed</AlertTitle>
            <AlertDescription>Could not refresh Pi status. Any values shown are from the previous check.</AlertDescription>
          </Alert>
        ) : null}
        {qrDisplay?.active && qrDisplay.publicUrl ? (
          <Alert>
            <AlertTitle>Guest login QR is visible</AlertTitle>
            <AlertDescription className="break-all">{qrDisplay.publicUrl}</AlertDescription>
          </Alert>
        ) : null}
        {qrError ? (
          <Alert variant="destructive">
            <AlertTitle>QR error</AlertTitle>
            <AlertDescription>{qrError}</AlertDescription>
          </Alert>
        ) : null}
        {saveError ? (
          <Alert variant="destructive">
            <AlertTitle>Save failed</AlertTitle>
            <AlertDescription>{saveError}</AlertDescription>
          </Alert>
        ) : null}
        {local?.lastApplied?.stderr ? (
          <Alert>
            <AlertTitle>Last verified apply diagnostics</AlertTitle>
            <AlertDescription>{local.lastApplied.stderr}</AlertDescription>
          </Alert>
        ) : null}
        <div className="text-xs text-muted-foreground lg:hidden">Use the section switcher below for controls, playlist, or library.</div>
      </CardContent>
    </Card>
  );
}
