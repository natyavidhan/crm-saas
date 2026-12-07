"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { DownloadIcon, FileIcon, PaperclipIcon, TrashIcon, UploadIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteAttachmentAction } from "@/server/actions/timeline.actions";
import type { TimelineTarget } from "@/components/crm/timeline";
import { RelativeTime } from "@/components/shared/relative-time";

export interface AttachmentItem {
  id: string;
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  createdAt: string;
  uploadedBy: string | null;
}

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function Attachments({ items, target, path, canWrite }: { items: AttachmentItem[]; target: TimelineTarget; path: string; canWrite: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const { run, pending } = useServerAction();

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.set("file", file);
        for (const [k, v] of Object.entries(target)) fd.set(k, v);
        const res = await fetch("/api/files", { method: "POST", body: fd });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) toast.error(`${file.name}: ${body.error ?? "Upload failed"}`);
        else toast.success(`Uploaded ${file.name}`);
      }
      router.refresh();
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="grid gap-3">
      {canWrite ? (
        <div
          className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void upload(e.dataTransfer.files);
          }}
        >
          <UploadIcon className="size-5" />
          <p>Drop files here or</p>
          <Button type="button" size="sm" variant="outline" disabled={uploading} onClick={() => input.current?.click()}>
            {uploading ? <Spinner /> : <PaperclipIcon />}
            Choose files
          </Button>
          <input ref={input} type="file" multiple className="sr-only" onChange={(e) => void upload(e.target.files)} aria-label="Upload files" />
          <p className="text-xs">PDF, images, Office documents, CSV, TXT or ZIP</p>
        </div>
      ) : null}
      {items.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">No files yet.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {items.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2">
              <FileIcon className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{a.fileName}</p>
                <p className="text-xs text-muted-foreground">
                  {size(a.sizeBytes)} · {a.uploadedBy ?? "Unknown"} · <RelativeTime date={a.createdAt} />
                </p>
              </div>
              <Button asChild variant="ghost" size="icon-sm" aria-label={`Download ${a.fileName}`}>
                <a href={`/api/files/${a.id}`}>
                  <DownloadIcon />
                </a>
              </Button>
              {canWrite ? (
                <ConfirmButton
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${a.fileName}`}
                  disabled={pending}
                  title={`Delete ${a.fileName}?`}
                  description="The file is removed permanently."
                  confirmLabel="Delete"
                  destructive
                  onConfirm={() => run(() => deleteAttachmentAction(a.id, path), { onSuccess: () => router.refresh() })}
                >
                  <TrashIcon />
                </ConfirmButton>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
