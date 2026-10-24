import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { replacePhotoframeImage } from "@/lib/api";
import { MAX_PHOTOFRAME_UPLOAD_BYTES } from "../../../shared/show-schema";

export function PhotoframeImageForm() {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; message: string } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;
    if (file.size > MAX_PHOTOFRAME_UPLOAD_BYTES) {
      setStatus({ error: true, message: "Choose an image up to 10 MiB." });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      await replacePhotoframeImage(file);
      setFile(null);
      if (input.current) input.current.value = "";
      setStatus({ error: false, message: "Image replaced. The frame will update shortly." });
    } catch (error) {
      setStatus({ error: true, message: (error instanceof Error ? error.message : "Upload failed.") + " Check the frame before trying again." });
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit}>
      <Card className="gap-0 py-0 sm:grid sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-start">
        <CardHeader className="px-4 pt-4 sm:py-4 sm:pr-0">
          <CardTitle><FieldLabel htmlFor="photoframe-image">Photoframe image</FieldLabel></CardTitle>
        </CardHeader>
        <CardContent className="p-4">
          <FieldGroup className="gap-3">
            <Field data-invalid={status?.error ? true : undefined}>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input id="photoframe-image" ref={input} type="file" accept="image/png,image/jpeg"
                  disabled={busy} aria-invalid={status?.error ? true : undefined} aria-describedby="photoframe-image-help"
                  onChange={(event) => { setFile(event.target.files?.[0] ?? null); setStatus(null); }} />
                <Button type="submit" disabled={busy || !file}>{busy ? "Replacing…" : "Replace image"}</Button>
              </div>
              <FieldDescription id="photoframe-image-help">PNG or JPEG, up to 10 MiB. Replaces the current image; old uploads are not saved.</FieldDescription>
              {status?.error ? <FieldError>{status.message}</FieldError> : status ? <FieldDescription role="status">{status.message}</FieldDescription> : null}
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
    </form>
  );
}
