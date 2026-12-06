import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxToText, docxXmlToText } from "../src/worker/extraction/docx";

const p = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`;
const r = (text: string, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const doc = (...paras: string[]) => `<?xml version="1.0"?><w:document><w:body>${paras.join("")}</w:body></w:document>`;

describe("docxXmlToText", () => {
  it("marks struck-through text and tracked deletions so they are never read as agreed terms", () => {
    const xml = doc(
      p(r("Term: "), r("five (5) years", "<w:strike/>"), r(" ten (10) years")),
      p(r("Renewal notice: "), `<w:del w:id="1"><w:r><w:delText>90 days</w:delText></w:r></w:del>`, r("180 days")),
      p(r("Not struck", '<w:strike w:val="false"/>')),
    );
    expect(docxXmlToText(xml)).toBe("Term: [STRUCK: five (5) years] ten (10) years\nRenewal notice: [DELETED: 90 days]180 days\nNot struck");
  });

  it("decodes entities, tabs and breaks", () => {
    expect(docxXmlToText(doc(p(`<w:r><w:t>A &amp; B&#8217;s</w:t><w:tab/><w:t>C</w:t><w:br/><w:t>D</w:t></w:r>`)))).toBe("A & B’s\tC\nD");
  });

  it("reads word/document.xml out of a .docx zip", () => {
    const bytes = zipSync({ "word/document.xml": strToU8(doc(p(r("Hello")))) });
    expect(docxToText(bytes)).toBe("Hello");
    expect(() => docxToText(zipSync({ "x.txt": strToU8("x") }))).toThrow(/not a Word/i);
  });
});
