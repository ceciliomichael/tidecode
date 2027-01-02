import type { MarkdownHeading } from "../types";
export interface MarkdownNode {
  type: string;
  value?: string;
  name?: string;
  depth?: number;
  lang?: string | null;
  meta?: string | null;
  attributes?: Record<string, string | null> | null;
  children?: MarkdownNode[];
  position?: {
    start: { line: number; column: number; offset?: number };
    end: { line: number; column: number; offset?: number };
  };
  data?: Record<string, unknown>;
  checked?: boolean | null;
  spread?: boolean;
  url?: string;
  alt?: string | null;
}
export function walkMarkdown(
  node: MarkdownNode,
  visit: (node: MarkdownNode) => void,
) {
  visit(node);
  node.children?.forEach((child) => walkMarkdown(child, visit));
}
export function nodeText(node: MarkdownNode): string {
  return node.value ?? node.alt ?? node.children?.map(nodeText).join("") ?? "";
}
export function slug(value: string) {
  return (
    value
      .normalize("NFKC")
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s+/g, "-") || "section"
  );
}

/** Accept authored fragments as literal text or a UTF-8 percent-encoded URL.
 * Invalid encodings and control characters never become a navigation target. */
export function decodeMarkdownFragment(value: string): string | undefined {
  try {
    const decoded = decodeURIComponent(value);
    if (/[\u0000-\u001f\u007f]/.test(decoded)) return undefined;
    return decoded;
  } catch {
    return undefined;
  }
}
export function collectHeadings(
  root: MarkdownNode,
  prefix: string,
): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  const used = new Set<string>();
  walkMarkdown(root, (node) => {
    if (node.type !== "heading") return;
    const text = nodeText(node);
    const base = prefix + slug(text);
    let id = base;
    for (let count = 2; used.has(id); count++) id = base + "-" + count;
    used.add(id);
    node.data = {
      ...node.data,
      hProperties: {
        ...(node.data?.hProperties as object | undefined),
        id,
        "data-md-heading": id.slice(prefix.length),
      },
    };
    headings.push({ id, text, depth: node.depth ?? 1 });
  });
  // Reference links resolve their URL from a definition in remark-rehype.
  // Rewrite the definitions as well as ordinary inline link nodes.
  const byId = new Map(headings.map((heading) => [heading.id, heading]));
  walkMarkdown(root, (node) => {
    if ((node.type === "link" || node.type === "definition") && node.url?.startsWith("#")) {
      const target = decodeMarkdownFragment(node.url.slice(1));
      if (!target) return;
      const heading = byId.get(prefix + target) ?? byId.get(prefix + slug(target));
      if (heading) node.url = "#" + encodeURIComponent(heading.id);
    }
  });
  return headings;
}
