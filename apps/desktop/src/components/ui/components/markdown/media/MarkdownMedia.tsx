"use client";
import "../../../utilities/focusModality";
import { useState, type ReactNode } from "react";
import { Dialog } from "../../dialog/Dialog";
import { Card } from "../../card/Card";
import { Button } from "../../button/Button";
import { Tooltip } from "../../tooltip/Tooltip";
import { cx } from "../../../utilities/classes";
import type { ElementProps } from "../../../utilities/types";
import { remoteMarkdownMediaUrl, safeMarkdownUrl } from "../parser/security";
import type { MarkdownHostImageProps } from "../types";
import s from "./MarkdownMedia.module.css";

export interface MarkdownImageProps extends ElementProps<"img"> {
  preview?: boolean;
}
export function MarkdownImage({
  src,
  alt = "",
  preview = false,
  className,
  ...props
}: MarkdownImageProps) {
  const url = safeMarkdownUrl(typeof src === "string" ? src : undefined, true);
  if (!url) return <span>{alt || "Image unavailable"}</span>;
  if (preview)
    return (
      <ImagePreview src={url} alt={alt} imageProps={{ ...props, className }} />
    );
  return (
    <img
      {...props}
      className={cx(s.image, className)}
      src={url}
      alt={alt}
      loading={props.loading ?? "lazy"}
      decoding={props.decoding ?? "async"}
    />
  );
}
export interface ImagePreviewProps extends ElementProps<"div"> {
  src: string;
  alt?: string;
  imageProps?: Omit<MarkdownImageProps, "src" | "alt" | "preview">;
}
export function ImagePreview({
  src,
  alt = "",
  imageProps,
  className,
  ...props
}: ImagePreviewProps) {
  const [open, setOpen] = useState(false);
  const url = safeMarkdownUrl(src, true);
  if (!url) return <span>{alt || "Image unavailable"}</span>;
  return (
    <div {...props} className={cx(s.imagePreview, className)}>
      <button
        type="button"
        className={s.imageButton}
        aria-label={"Preview image" + (alt ? ": " + alt : "")}
        onClick={() => setOpen(true)}
      >
        <MarkdownImage {...imageProps} src={url} alt={alt} />
      </button>
      <Dialog
        title={alt || "Image preview"}
        size="xl"
        open={open}
        onOpenChange={setOpen}
      >
        {open && <MarkdownImage {...imageProps} src={url} alt={alt} />}
      </Dialog>
    </div>
  );
}
export type FigureProps = ElementProps<"figure">;
export function Figure({ className, ...props }: FigureProps) {
  return <figure {...props} className={cx(s.figure, className)} />;
}
export type FigureCaptionProps = ElementProps<"figcaption">;
export function FigureCaption({ className, ...props }: FigureCaptionProps) {
  return <figcaption {...props} className={cx(s.caption, className)} />;
}
export interface MarkdownVideoProps extends ElementProps<"video", "src"> {
  src: string;
}
export function MarkdownVideo({
  src,
  poster,
  className,
  ...props
}: MarkdownVideoProps) {
  const url = safeMarkdownUrl(src, true);
  return url ? (
    <video
      {...props}
      src={url}
      poster={safeMarkdownUrl(poster, true)}
      className={cx(s.video, className)}
      controls
      preload="metadata"
    />
  ) : (
    <span>Video unavailable</span>
  );
}
export interface MarkdownAudioProps extends ElementProps<"audio", "src"> {
  src: string;
}
export function MarkdownAudio({
  src,
  className,
  ...props
}: MarkdownAudioProps) {
  const url = safeMarkdownUrl(src, true);
  return url ? (
    <audio
      {...props}
      src={url}
      className={cx(s.audio, className)}
      controls
      preload="metadata"
    />
  ) : (
    <span>Audio unavailable</span>
  );
}

type RemoteMediaKind = "image" | "audio" | "video";
interface RemoteMediaProps {
  src?: string;
  kind: RemoteMediaKind;
  label?: string;
  preview?: boolean;
  className?: string;
  title?: string;
  openOriginal?: ReactNode;
}
/** An untrusted URL is not loaded simply because an assistant printed it.
 * The visible hostname identifies the requested origin before user consent.
 * No poster or secondary resource is loaded as a consequence of this action. */
export function RemoteMarkdownMedia({ src, ...props }: RemoteMediaProps) {
  const url = remoteMarkdownMediaUrl(src);
  if (!url) return <span title="Unsupported media URL">{props.label || props.kind} (media unavailable)</span>;
  return <RemoteMedia key={url + ":" + props.kind} url={url} {...props} />;
}
function RemoteMedia({ url, kind, label, preview, className, title, openOriginal }: Omit<RemoteMediaProps, "src"> & { url: string }) {
  const [phase, setPhase] = useState<"idle" | "loaded" | "error">("idle");
  const host = new URL(url).host;
  const contentLabel = label || (kind === "image" ? "Image" : kind === "audio" ? "Audio" : "Video");
  const onError = () => setPhase("error");
  const externalProps = { crossOrigin: "anonymous" as const, onError };
  return <span className={cx(s.remoteMedia, className)} title={title}>
    {phase === "loaded" ? (
      kind === "image" ? (
        <MarkdownImage src={url} alt={contentLabel} preview={preview} loading="eager" referrerPolicy="no-referrer" {...externalProps} />
      ) : kind === "audio" ? (
        <MarkdownAudio src={url} aria-label={contentLabel} {...externalProps} />
      ) : (
        <MarkdownVideo src={url} aria-label={contentLabel} {...externalProps} />
      )
    ) : <>
      <span>{contentLabel}{phase === "error" ? " (could not load media)" : ""}</span>
      <Button variant="outline" size="sm" onClick={() => setPhase("loaded")}>
        {phase === "error" ? "Retry" : `Load ${kind}`} from {host}
      </Button>
      {openOriginal}
    </>}
  </span>;
}
export function RemoteMarkdownImage({ alt, src, preview, className, title, openOriginal }: MarkdownHostImageProps & { openOriginal?: ReactNode }) {
  return <RemoteMarkdownMedia src={src} kind="image" label={alt} preview={preview} title={title} className={className} openOriginal={openOriginal} />;
}
export interface FileAttachmentProps
  extends Omit<ElementProps<"div">, "title"> {
  href: string;
  filename: string;
  description?: string;
  /** Host-supplied safe save control replaces the generic browser link. */
  action?: ReactNode;
}
export function FileAttachment({
  href,
  filename,
  description,
  action,
  className,
  ...props
}: FileAttachmentProps) {
  const url = safeMarkdownUrl(href, true);
  return (
    <Card {...props} className={cx(s.attachment, className)}>
      <span className={s.fileIcon} aria-hidden="true">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="var(--ss-stroke-width, 1.5px)"
        >
          <path d="M7 3h7l5 5v13H5V3zM14 3v6h5M8 13h8M8 17h8" />
        </svg>
      </span>
      <span className={s.fileText}>
        <strong>{filename}</strong>
        {description && <small>{description}</small>}
      </span>
      {action !== undefined ? action : url && (
        <Tooltip content="Download file" className={s.downloadWrap}>
          <a
            className={s.download}
            href={url}
            download
            aria-label={"Download " + filename}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="var(--ss-stroke-width, 1.5px)"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3v12m-5-5 5 5 5-5M5 16v4h14v-4" />
            </svg>
          </a>
        </Tooltip>
      )}
    </Card>
  );
}
export interface LinkPreviewProps extends Omit<ElementProps<"div">, "title"> {
  href: string;
  title: string;
  description?: string;
  image?: string;
  link?: ReactNode;
  thumbnail?: ReactNode;
}
export function LinkPreview({
  href,
  title,
  description,
  image,
  link,
  thumbnail,
  className,
  ...props
}: LinkPreviewProps) {
  const url = safeMarkdownUrl(href);
  return (
    <Card {...props} className={cx(s.attachment, className)}>
      {thumbnail !== undefined ? thumbnail : image && <MarkdownImage src={image} alt="" />}
      <div className={s.fileText}>
        {link !== undefined ? link : url ? (
          <a className={s.action} href={url}>
            {title}
          </a>
        ) : (
          <strong>{title}</strong>
        )}
        {description && <small>{description}</small>}
        {url && <small>{url}</small>}
        {link !== undefined && (description || thumbnail) && <small>Preview supplied by the message</small>}
      </div>
    </Card>
  );
}
