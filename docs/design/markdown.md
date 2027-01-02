# Markdown in chat and documents

TideCode renders ordinary CommonMark and GitHub Flavored Markdown, including
headings, emphasis, lists, read-only task lists, block quotes, callouts, tables,
footnotes, code and math. Chat uses a streaming-friendly renderer: unfinished
link destinations, table delimiters and diagram/code fences stay provisional
until they settle. The archived chat text and provider request are unchanged.

## Follow a link

In chat, local paths belong to the conversation's registered project:

- `[Open source](src/main.ts)` opens the source in Editor View or the file side panel in Chat View.
- `[Download release](build/app/outputs/flutter-apk/app-release.apk)` opens native Save As. Archives, APKs, PDFs and other binary files are saved, never run.
- `@workspace/build/result.zip` is also accepted when used as a link target.
- Absolute local paths (including `file:///C:/...`) are accepted only when they resolve within that conversation's project.
- Percent-encode spaces and literal special URL characters in paths (`my%20file.pdf`).

The file is checked on click; missing files, directories, unsupported protocols,
unbound conversations, traversal and links outside the project report why they
cannot open. Export copies the bytes in the native process, not through the
editor text preview or renderer, so large artifacts do not require a large
renderer allocation. The user chooses the destination in the native dialog
and confirms replacement if needed. Cancelling leaves destination files
untouched. Arbitrary shell/file execution is intentionally unavailable.

Markdown document previews use document-relative paths, retaining the existing
project-root `/path` syntax. Text and images open their proper editor surfaces,
artifact links open Save As. Ordinary credential-free HTTP(S) URLs open in the
system browser on click; unsupported schemes and unmapped virtual paths such
as `sandbox:/mnt/data` are not available.

## Sections and rich content

Inline section links, reference-style links, percent-encoded Unicode headings,
duplicate headings and GFM footnote backlinks navigate within their own rendered
Markdown block. A link into closed details or inactive tabs reveals the
containing panels before focusing the heading. Missing sections report that
they are unavailable; no link navigates the Electron renderer itself.

The chat renderer also supports math, code metadata (filename, line numbering,
word wrap and highlighted lines), file-tree fences, and a native diagram/chart
subset in `mermaid` or `diagram` fences. It does not execute source code or
arbitrary Mermaid interaction directives. Invalid diagrams retain copyable
source instead of discarding the definition.

Supported chat directives include inline badges, keyboard shortcuts,
highlight/underline/subscript/superscript/abbreviations, tabs, details and
accordion, steps and timeline, cards, figures, definitions, API/property
tables, table of contents, images, audio/video, link cards and attachments.
Malformed groups preserve their authored content rather than silently filtering
it out. A component preview requires an explicitly registered component;
ordinary chat provides none and preserves descriptive text/source instead of
showing an unavailable preview control. Workspace Markdown documents keep the
standard Markdown profile without proprietary directives.

## Media and safe display

Project images are read through the guarded workspace bridge and loaded within a
bounded viewport memory budget. Remote images, audio, video and link-card
thumbnails in chat do not contact a website automatically. Choose the
host-labelled load control to request one resource. Inline cross-origin
previews use anonymous requests; when embedding is unavailable, use the explicit
browser link instead. Local audio/video directives save the file, rather than
passing arbitrary local paths to a browser media player. Workspace document
previews continue to block remote images.

Raw HTML, arbitrary URI schemes, executable diagram interactions and
model-authored component code are not executed. Task list checkboxes are
read-only; preview descriptions and link-card titles are assistant-authored
content, not independently fetched website metadata.
