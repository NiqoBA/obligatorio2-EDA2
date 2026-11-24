import { describe, expect, it } from "vitest";
import { detectFormat, getParser, splitHtmlByHeadings } from "@/modules/documents/parsers";
import { makeDocx, makePdf } from "../support/files";

describe("detectFormat (validación por contenido, no por extensión)", () => {
  it("detecta PDF, DOCX y TXT reales", async () => {
    expect(detectFormat(await makePdf(["Hola"]), "a.pdf")).toBe("pdf");
    expect(detectFormat(await makeDocx([{ heading: "H", paragraphs: ["p"] }]), "a.docx")).toBe("docx");
    expect(detectFormat(Buffer.from("texto plano con acentos: ñandú"), "notas.txt")).toBe("txt");
  });

  it("rechaza extensiones que no coinciden con el contenido", async () => {
    expect(() => detectFormat(Buffer.from("texto"), "falso.pdf")).toThrow(/no coincide/);
    const pdf = await makePdf(["x"]);
    expect(() => detectFormat(pdf, "doc.txt")).toThrow(/no coincide/);
  });

  it("acepta PNG/JPG; rechaza ZIP crudo y vacíos", () => {
    expect(detectFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]), "img.png")).toBe("png");
    expect(detectFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1]), "foto.jpg")).toBe("jpg");
    expect(() => detectFormat(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "x.zip")).toThrow(/Formato no admitido/);
    expect(() => detectFormat(Buffer.alloc(0), "vacio.txt")).toThrow(/vacío/);
  });
});

describe("parsers", () => {
  it("PDF: conserva el número de página y reporta páginas sin texto", async () => {
    const parsed = await getParser("pdf").parse(await makePdf(["Primera pagina de prueba", null, "Tercera pagina"]));
    expect(parsed.pageCount).toBe(3);
    expect(parsed.segments.map((s) => s.page)).toEqual([1, 3]);
    expect(parsed.segments[0]!.text).toContain("Primera pagina");
    expect(parsed.warnings.join(" ")).toMatch(/1 página/);
  });

  it("PDF corrupto produce un error de validación explícito", async () => {
    await expect(getParser("pdf").parse(Buffer.from("%PDF-1.7 basura sin estructura"))).rejects.toThrow(/No se pudo leer el PDF/);
  });

  it("DOCX: divide por encabezados conservando la sección", async () => {
    const parsed = await getParser("docx").parse(
      await makeDocx([
        { heading: "Introducción", paragraphs: ["Párrafo uno.", "Párrafo dos."] },
        { heading: "Logística", paragraphs: ["Envío de muestras."] },
      ]),
    );
    expect(parsed.segments.map((s) => s.section)).toEqual(["Introducción", "Logística"]);
    expect(parsed.segments[1]!.text).toContain("Envío de muestras.");
  });

  it("TXT: rechaza texto que no es UTF-8", async () => {
    await expect(getParser("txt").parse(Buffer.from([0xc3, 0x28, 0x41]))).rejects.toThrow(/UTF-8/);
  });

  it("splitHtmlByHeadings decodifica entidades", () => {
    const segs = splitHtmlByHeadings("<h2>A &amp; B</h2><p>x &lt; y</p>");
    expect(segs[0]).toEqual({ section: "A & B", text: "A & B\nx < y" });
  });
});
