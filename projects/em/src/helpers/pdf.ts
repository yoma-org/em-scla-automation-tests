// src/helpers/pdf.ts — the text of a PDF the app serves, to check what it shows (not only which file it is).
import { PDFParse } from 'pdf-parse';

/** Text of every page, with runs of spaces and tabs folded into one space (lines are kept). */
export async function pdfText(data: Buffer): Promise<string> {
  const parser = new PDFParse({ data });
  try {
    return (await parser.getText()).text.replace(/[ \t]+/g, ' ');
  } finally {
    await parser.destroy();
  }
}
