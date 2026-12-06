// Plain-text extraction from .docx files (Word files are accepted only when no signed PDF exists).
// Struck-through runs and tracked deletions are kept but marked, so they are never read as agreed terms.

import { unzipSync, strFromU8 } from "fflate";

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function runText(runXml: string): string {
  let out = "";
  const token = /<w:(t|delText)(?:\s[^>]*)?>([\s\S]*?)<\/w:\1>|<w:tab\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g;
  let m: RegExpExecArray | null;
  while ((m = token.exec(runXml))) {
    if (m[0].startsWith("<w:tab")) out += "\t";
    else if (m[0].startsWith("<w:br") || m[0].startsWith("<w:cr")) out += "\n";
    else out += decodeEntities(m[2] ?? "");
  }
  return out;
}

export function docxXmlToText(xml: string): string {
  const body = xml.replace(/<w:del\b[^>]*>([\s\S]*?)<\/w:del>/g, (_, inner: string) => {
    const t = runText(inner);
    return t ? `<w:r><w:t>[DELETED: ${t}]</w:t></w:r>` : "";
  });
  const paragraphs: string[] = [];
  const para = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let p: RegExpExecArray | null;
  while ((p = para.exec(body))) {
    let text = "";
    const run = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g;
    let r: RegExpExecArray | null;
    while ((r = run.exec(p[1]))) {
      const props = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(r[1])?.[1] ?? "";
      const struck = /<w:(?:d)?strike(?:\s+w:val="(?:true|1|on)")?\s*\/>/.test(props);
      const t = runText(r[1]);
      text += struck && t.trim() ? `[STRUCK: ${t}]` : t;
    }
    paragraphs.push(text);
  }
  return paragraphs.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function docxToText(bytes: Uint8Array): string {
  const files = unzipSync(bytes, { filter: (f) => f.name === "word/document.xml" });
  const xml = files["word/document.xml"];
  if (!xml) throw new Error("Not a Word .docx file (word/document.xml missing).");
  return docxXmlToText(strFromU8(xml));
}
