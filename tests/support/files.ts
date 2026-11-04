import { Document, HeadingLevel, Packer, Paragraph } from "docx";
import { PDFDocument, StandardFonts } from "pdf-lib";

/** Real PDF with one text page per entry (and optional blank pages). */
export async function makePdf(pages: (string | null)[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = pdf.addPage([595, 842]);
    if (text) {
      let y = 800;
      for (const line of text.split("\n")) {
        page.drawText(line, { x: 40, y, size: 11, font });
        y -= 16;
      }
    }
  }
  return Buffer.from(await pdf.save());
}

/** Real DOCX with headings and paragraphs. */
export async function makeDocx(sections: { heading: string; paragraphs: string[] }[]): Promise<Buffer> {
  const doc = new Document({
    sections: [
      {
        children: sections.flatMap((s) => [
          new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_1 }),
          ...s.paragraphs.map((p) => new Paragraph({ text: p })),
        ]),
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}
